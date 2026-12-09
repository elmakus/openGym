// @vitest-environment happy-dom

/* QA, v1.3.9 (t9): Settings → kg to lb → "Convert the numbers" on one device while another,
   still in kg, logs a weigh-in. The conversion was not pushed, and the merge knew nothing of
   units: the server ended in kg with the numbers back in kg — and the kept loads still in lb under
   the kg label (55 kg became 121.5 kg). Now the conversion goes to the server at once, and a merge
   brings a copy in the other unit over before anything is compared (lib/sync-merge.js). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api.js', () => ({ api: vi.fn(), setRemoteAuth: vi.fn() }))
vi.mock('./useUI.js', () => ({ useUI: { getState: () => ({ toast: vi.fn() }) } }))

import { api } from '../lib/api.js'
import { DEF, useStore } from './useStore.js'
import { convertBodyWeight, convertStateUnit, convertWeight } from '../lib/units.js'

const clone = v => JSON.parse(JSON.stringify(v))
const TODAY = '2026-09-27'
const workout = (id, w) => ({ id, d: '2026-09-20', start: 1, end: 2, entries: [{ id: '0025', sets: [{ w, r: 5, done: true }] }] })
const puts = () => api.mock.calls.filter(([, o]) => o?.method === 'PUT').map(([, o]) => JSON.parse(o.body))
const conflict = (state, rev) => Object.assign(new Error('conflict'), { status: 409, data: { state, rev } })
const signedIn = (S, rev) => {
  localStorage.setItem('gym_sync', JSON.stringify({ rev, ts: S._ts }))
  useStore.setState({ S, user: { id: 'u1' }, ready: true, sync: { offline: false, pending: false, lastSynced: 0 } })
}
// The profile both devices started from: rev 1, in kg.
const KG = { ...clone(DEF), _ts: 100, unit: 'kg', workouts: [workout('w1', 60)], bodyweight: [{ d: '2026-09-20', w: 80, t: 50 }], exWeights: { '0025': { w: 55, d: '2026-09-20' } } }

beforeEach(() => { localStorage.clear(); api.mockReset() })
afterEach(() => { localStorage.clear(); useStore.setState({ S: clone(DEF), user: null, ready: false }) })

describe('converting the unit while another device logs in the old one', () => {
  it.each([true, false])('blocks a local unit change during a live session (convert: %s)', async convert => {
    const active = { id: 'run', d: TODAY, start: 5, entries: [{ id: '0025', sets: [{ w: 100, r: 5 }] }] }
    const S = { ...clone(KG), active }
    signedIn(S, 1)
    await useStore.getState().setUnit('lb', { convert })
    expect(useStore.getState().S).toEqual(S)
    expect(api).not.toHaveBeenCalled()
  })

  it('the converting device pushes at once, and a kg copy that landed first is converted before the merge', async () => {
    signedIn(clone(KG), 1)
    // the other device's weigh-in, in kg, reached the server first (rev 2)
    const serverKg = { ...clone(KG), _ts: 300, bodyweight: [...KG.bodyweight, { d: TODAY, w: 81, t: 300 }], _rev: 2 }
    api.mockRejectedValueOnce(conflict(serverKg, 2))
    api.mockResolvedValueOnce({ ok: true, rev: 3 })

    await useStore.getState().setUnit('lb')

    const [first, second] = puts()
    expect(first.baseRev).toBe(1)          // an ordinary conditional push, straight away
    expect(first.state.unit).toBe('lb')
    expect(second.baseRev).toBe(2)
    const S = second.state
    expect(S.unit).toBe('lb')
    expect(S.bodyweight.find(b => b.d === TODAY).w).toBe(convertBodyWeight(81, 'kg', 'lb'))
    expect(S.bodyweight.find(b => b.d === '2026-09-20').w).toBe(convertBodyWeight(80, 'kg', 'lb'))
    expect(S.workouts[0].entries[0].sets[0].w).toBe(convertWeight(60, 'kg', 'lb'))
    expect(S.exWeights['0025'].w).toBe(convertWeight(55, 'kg', 'lb'))
    expect(useStore.getState().S.unit).toBe('lb')
  })

  it('the device still in kg merges the converted profile into lb, its own weigh-in converted with it', async () => {
    signedIn(clone(KG), 1)
    // the other device converted and pushed (rev 2); this one logs a weigh-in in kg on rev 1
    const serverLb = { ...convertStateUnit(clone(KG), 'lb'), _ts: 200, unitSet: { at: 200, convert: true }, _rev: 2 }
    useStore.getState().update(s => { s.bodyweight.push({ d: TODAY, w: 81, t: Date.now() }) })
    api.mockRejectedValueOnce(conflict(serverLb, 2))
    api.mockResolvedValueOnce({ ok: true, rev: 3 })
    await useStore.getState().pushState()

    const S = puts().at(-1).state
    expect(puts().at(-1).baseRev).toBe(2)
    expect(S.unit).toBe('lb')                                                // the later choice holds
    expect(S.bodyweight.find(b => b.d === TODAY).w).toBe(convertBodyWeight(81, 'kg', 'lb'))
    expect(S.workouts[0].entries[0].sets[0].w).toBe(convertWeight(60, 'kg', 'lb'))
    // never the lb number under a kg label, nor the kg number under an lb one
    expect(S.exWeights['0025'].w).toBe(convertWeight(55, 'kg', 'lb'))
    expect(useStore.getState().S.unit).toBe('lb')
  })

  it('a running workout on the device still in kg comes over in lb with the merge', async () => {
    const base = { ...clone(KG), exUnit: { '0017': { unit: 'lb', _ts: 100 } } }
    const active = { id: 'run', d: TODAY, start: 5, entries: [{ id: '0025', sets: [{ w: 100, r: 5 }] }],
      adpBw: { value: 80, unit: 'kg' }, adpDeferred: [{ id: '0017', adpUnit: 'kg',
        planned: { policy: 'adp', weight: 20.4117, inc: 2.5 }, sets: [{ sid: 'later', done: false }] }] }
    signedIn({ ...base, active }, 1)
    const serverLb = { ...convertStateUnit(base, 'lb'), _ts: 200, unitSet: { at: 200, convert: true }, _rev: 2 }
    useStore.getState().update(s => { s.restSec = 75 })
    api.mockRejectedValueOnce(conflict(serverLb, 2))
    api.mockResolvedValueOnce({ ok: true, rev: 3 })
    await useStore.getState().pushState()
    const carried = useStore.getState().S.active
    expect(carried.entries[0].sets[0].w).toBe(convertWeight(100, 'kg', 'lb'))
    expect(carried.adpBw).toEqual({ value: 176.4, unit: 'lb' })
    expect(carried.adpDeferred[0]).toMatchObject({ adpUnit: 'lb', planned: { weight: 45, inc: 5 } })
  })

  it('"Keep the numbers, change the label" relabels the other copy instead of converting it', async () => {
    signedIn(clone(KG), 1)
    const serverLb = { ...clone(KG), unit: 'lb', _ts: 200, unitSet: { at: 200, convert: false }, _rev: 2 }
    useStore.getState().update(s => { s.bodyweight.push({ d: TODAY, w: 180, t: Date.now() }) })
    api.mockRejectedValueOnce(conflict(serverLb, 2))
    api.mockResolvedValueOnce({ ok: true, rev: 3 })
    await useStore.getState().pushState()
    const S = puts().at(-1).state
    expect(S.unit).toBe('lb')
    expect(S.bodyweight.find(b => b.d === TODAY).w).toBe(180)
    expect(S.exWeights['0025'].w).toBe(55)
  })

  // Review of 771184c9: the history was relabelled, but the running session was converted.
  it('a label-only switch elsewhere relabels the running session too, on a pull and on a merge', async () => {
    const active = { id: 'run', d: TODAY, start: 5, entries: [{ id: '0025', sets: [{ w: 100, r: 5, done: true }] }] }
    const serverLb = { ...clone(KG), unit: 'lb', _ts: 200, unitSet: { at: 150, convert: false }, _rev: 2 }
    // a pull with nothing changed here: the server's copy is adopted
    signedIn({ ...clone(KG), active }, 1)
    api.mockResolvedValueOnce({ state: clone(serverLb), rev: 2 })
    await useStore.getState().pullState()
    expect(useStore.getState().S.unit).toBe('lb')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(100)
    // a merge with a change of this device's own
    signedIn({ ...clone(KG), active }, 1)
    useStore.getState().update(s => { s.restSec = 75 })
    api.mockRejectedValueOnce(conflict(clone(serverLb), 2))
    api.mockResolvedValueOnce({ ok: true, rev: 3 })
    await useStore.getState().pushState()
    expect(useStore.getState().S.unit).toBe('lb')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(100)
  })
})


describe('ADP live recommendation during inventory sync', () => {
  it.each(['pull', 'conflict', 'profile'])('settles a newer rack through the real %s sync path', async path => {
    const active = { id: 'run', d: TODAY, start: 5, entries: [{
      id: '0289', target: { reps: 12, repsMin: 8, inc: 2.5 }, planned: {
        policy: 'adp', reps: 12, repsMin: 8,
      }, sets: [
        { sid: 'a', w: 50, r: 14, rir: 2, done: true, at: 10, adpAnchor: true },
        { sid: 'b', w: 55, r: 12, done: false, adpWeight: { before: 50, after: 55 } },
        { sid: 'c', w: 52.5, r: 12, done: false, weightOrigin: 'manual' },
      ],
    }] }
    const rack = { kg: { weights: [50, 55, 60], _ts: 100 } }
    const local = { ...clone(KG), active, dumbbells: rack }
    if (path === 'profile') {
      local.equipProfiles = [{ id: 'home', name: 'Home', equipment: ['dumbbell'], dumbbells: clone(rack) }]
      local.activeEquipId = local.invGym = 'home'
    }
    const remote = { ...clone(local), active: null, _ts: 300, _rev: 2 }
    if (path === 'profile') remote.equipProfiles[0].dumbbells = { kg: { weights: [50, 60], _ts: 300 } }
    else remote.dumbbells = { kg: { weights: [50, 60], _ts: 300 } }
    signedIn(local, 1)
    if (path === 'conflict') {
      useStore.getState().update(s => { s.restSec = 75 })
      api.mockRejectedValueOnce(conflict(remote, 2))
      api.mockResolvedValueOnce({ ok: true, rev: 3 })
      await useStore.getState().pushState()
    } else {
      api.mockResolvedValueOnce({ state: remote, rev: 2 })
      await useStore.getState().pullState()
    }
    const S = useStore.getState().S
    expect(S.dumbbells.kg.weights).toEqual([50, 60])
    expect(S.active.entries[0].sets.map(r => r.w)).toEqual([50, 60, 52.5])
    expect(S.active.entries[0].sets[0]).toMatchObject({ r: 14, rir: 2, done: true, at: 10 })
    expect(active.entries[0].sets[1].w).toBe(55)
  })
})


it('ADP conflict with a simultaneous unit and rack change re-derives the unfinished load', async () => {
  const active = { id: 'run', d: TODAY, start: 5, entries: [{
    id: '0289', target: { reps: 12, repsMin: 8, inc: 2.5 }, planned: {
      policy: 'adp', reps: 12, repsMin: 8,
    }, sets: [
      { sid: 'a', w: 50, r: 14, rir: 2, done: true, at: 10, adpAnchor: true },
      { sid: 'b', w: 55, r: 12, done: false, adpWeight: { before: 50, after: 55 } },
      { sid: 'c', w: 52.5, r: 12, done: false, weightOrigin: 'manual' },
    ],
  }] }
  const local = { ...clone(KG), active, dumbbells: { kg: { weights: [50, 55, 60], _ts: 100 } } }
  const remote = { ...convertStateUnit(clone(local), 'lb'), active: null, _ts: 300,
    _rev: 2, unitSet: { at: 300, convert: true },
    dumbbells: { ...local.dumbbells, lb: { weights: [110, 120, 130], _ts: 300 } } }
  signedIn(local, 1)
  useStore.getState().update(s => { s.restSec = 75 })
  api.mockRejectedValueOnce(conflict(remote, 2))
  api.mockResolvedValueOnce({ ok: true, rev: 3 })
  await useStore.getState().pushState()
  const S = useStore.getState().S
  expect(S.unit).toBe('lb')
  expect(S.active.entries[0].sets.map(r => r.w)).toEqual([
    convertWeight(50, 'kg', 'lb'), 120, convertWeight(52.5, 'kg', 'lb'),
  ])
})

it.each([
  [false, 80, 60, 50, 2.5],
  [true, 176.4, 132.5, 110, 5],
])('adopts legacy tagged ADP evidence when the remote unit switch has convert=%s', async (convert, bw, load, plan, inc) => {
  const { recordedAdpBw } = await import('../lib/bw-load.js')
  const local = clone(KG)
  local.workouts[0].adpBw = { value: 80, unit: 'kg' }
  local.workouts[0].adpDeferred = [{ id: '0025', adpUnit: 'kg',
    planned: { policy: 'adp', weight: 50, inc: 2.5 }, sets: [{ sid: 'later', done: false }] }]
  const legacy = { ...workout('untagged', 60), adpBw: 80 }
  local.workouts.push(legacy)
  signedIn(local, 1)
  const remote = { ...clone(local), unit: 'lb', _ts: 200, unitSet: { at: 150, convert }, _rev: 2 }
  remote.workouts[0].entries[0].sets[0].w = load
  api.mockResolvedValueOnce({ state: remote, rev: 2 })
  await useStore.getState().pullState()
  const S = useStore.getState().S
  expect(S.unit).toBe('lb')
  expect(S.workouts[0].entries[0].sets[0].w).toBe(load)
  expect(recordedAdpBw(S.workouts[0], S.unit)).toBe(bw)
  expect(S.workouts[0].adpBw).toEqual({ value: bw, unit: 'lb' })
  expect(S.workouts[0].adpDeferred[0]).toMatchObject({ adpUnit: 'lb', planned: { weight: plan, inc } })
  expect(S.workouts[1]).toEqual(legacy)
  // A subsequent read of already-normalized evidence must not convert it twice.
  api.mockResolvedValueOnce({ state: { ...clone(S), _ts: 300, _rev: 3 }, rev: 3 })
  await useStore.getState().pullState()
  expect(useStore.getState().S.workouts).toEqual(S.workouts)
  expect(remote.workouts[0].adpBw).toEqual({ value: 80, unit: 'kg' })
})
