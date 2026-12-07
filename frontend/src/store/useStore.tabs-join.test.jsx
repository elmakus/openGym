// @vitest-environment happy-dom

/* Two tabs of one browser share the saved copy. Each used to write its whole in-memory copy over
   it, so a change one tab saved and had not pushed (offline, the server down, a guest) was lost
   the moment the other tab saved anything; a second tab's pull wrote `active: null` over the
   workout running in the first; and a sign-out in one tab decided from its own stale copy and
   wiped what the other tab owed. (QA 2026-10-06, also in v1.3.9.) Each "tab" is a fresh import of
   the store sharing one localStorage, as in the other tab tests. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ api: null }))
vi.mock('../lib/api.js', () => ({ api: (...a) => h.api(...a), setRemoteAuth: () => {} }))
vi.mock('./useUI.js', () => ({ useUI: { getState: () => ({ toast: () => {}, stopRest: () => {}, abandonWork: () => {} }) } }))

// The store's heavy imports (the 1 MB exercise table, the sync and mobile libraries) are
// transformed here, while the file is collected. Cold, that took seconds and was billed to the
// first test, past its timeout under a parallel run. The store itself is not imported here, so
// no extra tab listens on the window; vi.resetModules() in openTab keeps the transforms.
await Promise.all([
  import('../lib/exercises.js'), import('../lib/mobile.js'), import('../lib/sync-merge.js'), import('../lib/media-store.js'),
  import('../lib/remote.js'), import('../lib/health-sync.js'), import('../lib/i18n.js'),
])

const clone = v => JSON.parse(JSON.stringify(v))
const w = (id, d = '2026-09-01') => ({ id, d, start: 1, end: 2, entries: [] })
const ids = st => (st?.workouts || []).map(x => x.id).sort()
const httpError = (status, data) => Object.assign(new Error(data?.error || 'HTTP ' + status), { status, data })
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms))
const saved = () => JSON.parse(localStorage.getItem('gym_state_v1'))

let tabs = []
let DEF
// Tabs of earlier tests still listen on the same window; each test is another account, so they
// take no part (a tab joins only copies of the account it last saw).
let OWNER = 'u0'
async function openTab(user = { id: OWNER }) {
  vi.resetModules()
  const m = await import('./useStore.js')
  DEF = m.DEF
  tabs.push(m.useStore)
  m.useStore.setState({ user, ready: true })
  return m.useStore
}
// The browser telling the other tabs that this one saved (it never tells the tab that wrote).
const announce = () => window.dispatchEvent(new StorageEvent('storage', { key: 'gym_state_wid', newValue: localStorage.getItem('gym_state_wid') }))

function server(doc) {
  const s = { doc: doc ? clone(doc) : null, log: [], offline: false }
  h.api = async (path, opts = {}) => {
    if (s.offline) throw new TypeError('Failed to fetch')
    const method = opts.method || 'GET'
    const body = opts.body ? JSON.parse(opts.body) : undefined
    s.log.push({ method, path, body })
    if (method === 'GET' && path === '/api/data/rev') return { rev: s.doc?._rev || 0 }
    if (method === 'GET' && path === '/api/data') return { state: s.doc ? clone(s.doc) : null, rev: s.doc?._rev || 0 }
    if (method === 'PUT' && path === '/api/data') {
      const curRev = s.doc?._rev || 0
      if (body.baseRev != null && body.baseRev !== curRev) throw httpError(409, { error: 'conflict', rev: curRev, state: clone(s.doc) })
      delete body.state.active
      body.state._rev = curRev + 1
      s.doc = body.state
      return { ok: true, rev: body.state._rev }
    }
    if (method === 'POST' && path.startsWith('/api/logout')) return { ok: true }
    throw new Error('unexpected ' + method + ' ' + path)
  }
  return s
}
const savedCopy = (doc, rev) => {
  const S = clone(doc); delete S._rev
  localStorage.setItem('gym_state_v1', JSON.stringify(S))
  localStorage.setItem('gym_sync', JSON.stringify({ rev, ts: S._ts }))
}

beforeEach(async () => {
  localStorage.clear()
  OWNER = 'u' + (Number(OWNER.slice(1)) + 1)
  localStorage.setItem('gym_owner', OWNER)
  tabs = []
  DEF = (await import('./useStore.js')).DEF
})
afterEach(() => { for (const t of tabs) t.setState({ user: null, ready: false }); localStorage.clear() })

describe('two tabs of one browser keep each other\'s changes', () => {
  it.each(['boot', 'setting change'])('admitting an older planned workout on %s keeps the first tab’s row IDs and tick', async action => {
    localStorage.removeItem('gym_owner')
    const sets = [{ sid: 'kept', w: 40, r: 8, done: false }, { w: 45, r: 6, done: false }]
    const history = [{ ...w('past'), entries: [{ id: '0294', sets: [{ w: 37.5, r: 0, rir: 0, done: true, at: 60 }] }] }]
    savedCopy({ ...clone(DEF), workouts: history, active: { id: 'run', routineId: 'r', entries: [{ id: '0294', sets }] } }, 1)
    h.api = async () => ({ signed_in: false })
    const first = await openTab(null), second = await openTab(null)
    await first.getState().boot()
    const issued = first.getState().S.active.entries[0].sets
    expect(issued[0].sid).toBe('kept')
    expect(issued[1].sid).toEqual(expect.any(String))
    expect(issued[1].sid).not.toBe('kept')
    first.getState().update(s => Object.assign(s.active.entries[0].sets[1], { done: true, w: 47.5, r: 7, at: 510 }), false)
    if (action === 'boot') await second.getState().boot()
    else second.getState().update(s => { if (s.active) s.restSec = 45 }, false)
    const expected = [sets[0], { sid: issued[1].sid, done: true, w: 47.5, r: 7, at: 510 }]
    expect(second.getState().S.active.entries[0].sets).toEqual(expected)
    expect(saved().active.entries[0].sets).toEqual(expected)
    expect(saved().workouts).toEqual(history)
  })

  it('keeps a relock ahead of the storage event, both at receipt and when a stale tab logs work', async () => {
    const active = { id: 'push', routineIds: ['r'], structureUnlocked: true, cur: 0,
      entries: [{ id: '0025', sets: [{ sid: 's1', w: 40, r: 8, done: false }] }] }
    savedCopy({ ...clone(DEF), active }, 1)
    const owner = await openTab(null)
    const receiver = await openTab(null)
    const logger = await openTab(null)
    const { applyLiveEvents, bindLiveActions } = await import('../lib/live-activity.js')
    const addSet = vi.fn()
    const unbind = bindLiveActions({ addSet })
    try {
      owner.getState().update(s => { s.active.structureUnlocked = false }, false)
      expect(receiver.getState().S.active.structureUnlocked).toBe(true)
      const add = { id: 'stale-add', wid: 'push', type: 'addSet', exId: '0025', entryIdx: 0 }
      expect(applyLiveEvents([add], receiver.getState)).toEqual([add.id])
      expect(addSet).not.toHaveBeenCalled()
      expect(logger.getState().S.active.structureUnlocked).toBe(true)
      logger.getState().update(s => { Object.assign(s.active.entries[0].sets[0], { done: true, r: 7 }) }, false)
      expect(saved().active).toMatchObject({ structureUnlocked: false,
        entries: [{ sets: [{ sid: 's1', done: true, r: 7 }] }] })
    } finally { unbind() }
  })

  it('offline: a workout finished in a tab that is then closed survives the other tab\'s next change, and reaches the server', async () => {
    const srv = server({ ...clone(DEF), _ts: 100, workouts: [w('w1')], _rev: 1 })
    savedCopy(srv.doc, 1)
    const A = await openTab()
    const B = await openTab()
    srv.offline = true
    B.getState().update(s => { s.workouts.push(w('w2', '2026-09-02')); s.bodyweight = [{ d: '2026-09-02', w: 77.7, t: Date.now() }] })
    await B.getState().pushState()                 // fails: offline
    B.setState({ user: null, ready: false })        // the tab is closed (no event reaches A in time)
    A.getState().update(s => { s.restSec = 45 })
    expect(ids(saved())).toEqual(['w1', 'w2'])
    expect(saved().bodyweight.map(e => e.w)).toEqual([77.7])
    expect(saved().restSec).toBe(45)
    srv.offline = false
    await A.getState().pushState()
    expect(ids(srv.doc)).toEqual(['w1', 'w2'])
    expect(srv.doc.bodyweight.map(e => e.w)).toEqual([77.7])
  })

  it('guests: what one tab logged survives the other tab\'s setting change', async () => {
    localStorage.removeItem('gym_owner')
    localStorage.setItem('gym_state_v1', JSON.stringify({ ...clone(DEF), _ts: 100, workouts: [w('g1')] }))
    const A = await openTab(null)
    const B = await openTab(null)
    A.getState().update(s => { s.workouts.push(w('g2', '2026-09-03')) })
    B.getState().update(s => { s.restSec = 120 })
    expect(ids(saved())).toEqual(['g1', 'g2'])
    expect(saved().restSec).toBe(120)
  })

  it('a second tab\'s pull keeps the workout running in the first', async () => {
    const srv = server({ ...clone(DEF), _ts: 100, workouts: [w('w1')], _rev: 1 })
    savedCopy(srv.doc, 1)
    const A = await openTab()
    const B = await openTab()
    A.getState().update(s => { s.active = { id: 'run1', start: Date.now(), entries: [{ id: 'bench', sets: [{ w: 60, r: 5, done: true }, { w: 60, r: 5, done: true }] }] } })
    // another device writes; B (no change of its own) pulls and adopts the server's copy
    srv.doc = { ...clone(srv.doc), workouts: [w('w1'), w('wX', '2026-09-04')], _rev: 2, _ts: 300 }
    await B.getState().pullState()
    expect(saved().active?.id).toBe('run1')
    expect(saved().active.entries[0].sets).toHaveLength(2)
    expect(ids(saved())).toEqual(['w1', 'wX'])
  })

  it('the other tab takes a saved change into memory as soon as the browser says so', async () => {
    const srv = server({ ...clone(DEF), _ts: 100, workouts: [w('w1')], _rev: 1 })
    savedCopy(srv.doc, 1)
    const A = await openTab()
    const B = await openTab()
    B.getState().update(s => { s.workouts.push(w('w2', '2026-09-02')) }, false)
    announce()
    expect(ids(A.getState().S)).toEqual(['w1', 'w2'])
  })

  it('sign-out in one tab counts, and keeps, what the other tab finished offline', async () => {
    const srv = server({ ...clone(DEF), _ts: 100, workouts: [w('w1')], _rev: 1 })
    savedCopy(srv.doc, 1)
    const A = await openTab()
    const B = await openTab()
    srv.offline = true
    B.getState().update(s => { s.workouts.push(w('w2', '2026-09-02')) })
    await B.getState().pushState()
    srv.offline = false   // only tab B's push failed; A is online when it signs out
    const r = await A.getState().signOut()
    // A's last push carried B's workout before the wipe (or, had it failed, the sign-out would say it is owed)
    expect(r.owed).toBe(false)
    expect(ids(srv.doc)).toEqual(['w1', 'w2'])
  })
  // QA retest 2026-10-06: the tab that signed in (or signed up) still compared against the owner it
  // had loaded with, so it took no part in the join until it had saved once itself, and that save
  // wrote its copy over a weigh-in and a running workout another tab had logged.
  it('a tab that just signed in sees the other tab\'s saves and keeps them, running workout included', async () => {
    localStorage.removeItem('gym_owner')
    localStorage.setItem('gym_state_v1', JSON.stringify({ ...clone(DEF), _ts: 100, workouts: [w('g1')] }))
    const srv = server(null)
    const A = await openTab(null)
    A.getState().setUser({ id: OWNER, name: 'Tess' })   // signs up here; nothing saved since
    const B = await openTab()                              // opened afterwards, on the account
    srv.offline = true
    B.getState().update(s => {
      s.bodyweight = [{ d: '2026-09-05', w: 66.6, t: Date.now() }]
      s.active = { id: 'run2', start: Date.now(), entries: [{ id: 'bench', sets: [{ w: 60, r: 5, done: true }] }] }
    })
    announce()
    expect(A.getState().S.bodyweight.map(e => e.w)).toEqual([66.6])
    expect(A.getState().S.active?.id).toBe('run2')
    A.getState().update(s => { s.restSec = 135 })
    expect(saved().bodyweight.map(e => e.w)).toEqual([66.6])
    expect(saved().active?.id).toBe('run2')
    expect(saved().restSec).toBe(135)
  })

  it('a tab that just signed in joins a closed tab\'s save on its next change', async () => {
    localStorage.removeItem('gym_owner')
    localStorage.setItem('gym_state_v1', JSON.stringify({ ...clone(DEF), _ts: 100, workouts: [w('g1')] }))
    const srv = server(null)
    const A = await openTab(null)
    A.getState().setUser({ id: OWNER, name: 'Tess' })
    const B = await openTab()
    srv.offline = true
    B.getState().update(s => { s.workouts.push(w('w2', '2026-09-02')); s.bodyweight = [{ d: '2026-09-05', w: 66.6, t: Date.now() }] })
    B.setState({ user: null, ready: false })   // closed before the browser told A
    A.getState().update(s => { s.restSec = 135 })
    expect(ids(saved())).toEqual(['g1', 'w2'])
    expect(saved().bodyweight.map(e => e.w)).toEqual([66.6])
  })

  it('a tab that signed out joins what another signed-out tab saves next', async () => {
    const srv = server({ ...clone(DEF), _ts: 100, workouts: [w('w1')], _rev: 1 })
    savedCopy(srv.doc, 1)
    const A = await openTab()
    await A.getState().signOut()
    const B = await openTab(null)   // a guest tab opened after the sign-out
    B.getState().update(s => { s.workouts.push(w('g9', '2026-09-09')) })
    A.getState().update(s => { s.restSec = 50 })
    expect(ids(saved())).toEqual(['g9'])
    expect(saved().restSec).toBe(50)
  })
  it('a sign-in asks about what another guest tab saved too, and then joins only the account\'s saves', async () => {
    localStorage.removeItem('gym_owner')
    localStorage.setItem('gym_state_v1', JSON.stringify({ ...clone(DEF), _ts: 100, workouts: [w('g1')] }))
    server(null)
    const A = await openTab(null)
    const B = await openTab(null)
    B.getState().update(s => { s.workouts.push(w('g2', '2026-09-02')) })   // A not told yet
    A.getState().setUser({ id: OWNER, name: 'Tess' }, { adopt: true })
    expect(JSON.parse(localStorage.getItem('gym_adopt')).pre.workouts.sort()).toEqual(['g1', 'g2'])
  })
})

it.each(['older', 'current', 'stale-recommendation'])('ADP settles a %s tab’s saved rack before displaying inherited recommendations', async version => {
  const active = { id: 'run', d: '2026-12-04', start: 5, entries: [{
    id: '0289', target: { reps: 12, repsMin: 8, inc: 2.5 }, planned: {
      policy: 'adp', reps: 12, repsMin: 8,
    }, sets: [
      { sid: 'a', w: 50, r: 14, rir: 2, done: true, at: 10, adpAnchor: true },
      { sid: 'b', w: 55, r: 12, done: false, adpWeight: { before: 50, after: 55 } },
      { sid: 'c', w: 52.5, r: 12, done: false, weightOrigin: 'manual' },
    ],
  }] }
  const initial = { ...clone(DEF), unit: 'kg', active, _ts: 100, _rev: 1,
    dumbbells: { kg: { weights: [50, 55, 60], _ts: 100 } } }
  server(initial)
  savedCopy(initial, 1)
  const A = await openTab()
  let wid
  if (version === 'older') {
    // An older cached app tab retains the unknown ADP row metadata but does not derive
    // a new recommendation when its native inventory editor removes 55 kg.
    const oldTab = { ...clone(initial), _ts: 300,
      dumbbells: { kg: { weights: [50, 60], _ts: 300 } } }
    savedCopy(oldTab, 1)
    localStorage.setItem('gym_state_wid', 'older-tab-rack')
  } else if (version === 'current') {
    const B = await openTab()
    B.getState().update(s => { s.dumbbells.kg = { weights: [50, 60], _ts: 300 } }, false)
    wid = localStorage.getItem('gym_state_wid')
  } else {
    // The new tab already has the changed rack; an older writer saves the same inventory
    // with the former derived row. Keep the correct recommendation on disk too.
    A.getState().update(s => { s.dumbbells.kg = { weights: [50, 60], _ts: 300 } }, false)
    const stale = clone(A.getState().S)
    stale.active.entries[0].sets[1] = clone(active.entries[0].sets[1])
    savedCopy(stale, 1)
    localStorage.setItem('gym_state_wid', 'older-tab-stale-row')
  }
  const previous = A.getState().S
  const oldWeights = previous.active.entries[0].sets.map(row => row.w)
  announce()
  const S = A.getState().S
  expect(S.dumbbells.kg.weights).toEqual([50, 60])
  expect(S.active.entries[0].sets.map(row => row.w)).toEqual([50, 60, 52.5])
  expect(S.active.entries[0].sets[0]).toMatchObject({ done: true, at: 10, r: 14, rir: 2 })
  expect(saved().active.entries[0].sets.map(row => row.w)).toEqual([50, 60, 52.5])
  expect(previous.active.entries[0].sets.map(row => row.w)).toEqual(oldWeights)
  if (wid) expect(localStorage.getItem('gym_state_wid')).toBe(wid)
})
