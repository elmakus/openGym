// @vitest-environment happy-dom
// The Apple Watch link, the page's side: the snapshot the watch runs a session from, and the
// watch's events applied once each through the workout screen's own actions, drained from the
// native queue and acknowledged only when done.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildSnapshot, buildReady, applyEvents, bindWatchActions, bindWatchAppActions, drainWatchEvents, _setWatchPluginForTest, _resetWatchSync, SNAPSHOT_VERSION, watchExtras } from './watch-sync.js'
import { readWatchPrefs } from './watch-settings.js'
import { garminSnapshot } from './garmin-snapshot.js'
import { buildLiveActivity, liveActionEvent } from './live-activity.js'
import { buildLogger } from './widget-logger.js'
import { glanceView } from './live-glance.js'
import { buildCombinedEntries } from './session-merge.js'
import { hidesSuggestedReps, withEnteredReps } from './workout-controls.js'

const state = (over = {}) => ({
  unit: 'kg', restSec: 90, workouts: [], routines: [],
  active: {
    id: 'w-1', name: 'Push day', cur: 1, d: '2026-10-13',
    entries: [
      { id: '0025', target: { sets: 2, reps: 8, weight: 60 }, sets: [{ w: 60, r: 8, done: true }, { w: 60, r: 8, done: false }] },
      { id: '0001', target: { sets: 1, reps: 10, restSec: 120 }, sets: [{ w: 20, r: 10, done: false, phase: 'warmup' }] },
    ],
  },
  ...over,
})

beforeEach(() => { localStorage.clear(); _resetWatchSync() })
afterEach(() => _resetWatchSync())

describe('the snapshot', () => {
  it('carries exact ADP zero intent for a stable open row, not a default or unrelated zero', () => {
    const rows = [
      { sid: 'a', w: 0, r: 8, adpZero: true, done: false },
      { sid: 'b', w: 0, r: 8, done: false },
      { sid: 'c', w: 0, r: 8, adpZero: true, done: true },
      { w: 0, r: 8, adpZero: true, done: false },
      { sid: 'd', w: 0.00001, r: 8, adpZero: true, done: false },
    ]
    const entry = { id: '0841', planned: { policy: 'adp' }, sets: rows }
    const st = state({ exUnits: { '0841': { unit: 'lb' } }, active: { id: 'w', entries: [entry] } })
    const e = buildSnapshot(st).active.entries[0]
    expect(e.adp).toBe(true)
    expect(e.sets[0]).toMatchObject({ sid: 'a', w: 0, zeroIntent: true })
    for (const row of e.sets.slice(1)) expect(row).not.toHaveProperty('zeroIntent')
    const ordinary = buildSnapshot({ ...st, active: { ...st.active, entries: [{ ...entry, planned: { policy: 'double' } }] } }).active.entries[0]
    expect(ordinary).not.toHaveProperty('adp')
    expect(ordinary.sets[0]).not.toHaveProperty('zeroIntent')
  })

  it('keeps captured zero intent separate for the two sides of the same ADP row', () => {
    const side = { w: 0, r: 4, done: false }
    const entry = { id: '0841', target: { side: true }, planned: { policy: 'adp' }, sets: [
      { sid: 'p', w: 0, r: 8, done: false, sides: { L: { ...side, adpZero: true }, R: side } },
    ] }
    const row = buildSnapshot(state({ active: { id: 'w', entries: [entry] } })).active.entries[0].sets[0]
    expect(row).not.toHaveProperty('zeroIntent')
    expect(row.sides.L).toMatchObject({ w: 0, zeroIntent: true })
    expect(row.sides.R).not.toHaveProperty('zeroIntent')
  })

  it.each([
    [{ hideSuggestedReps: true, hideSuggestedRepsWatches: false, hideSuggestedRepsWidgets: false }, true],
    [{ hideSuggestedReps: false, hideSuggestedRepsWatches: true, hideSuggestedRepsWidgets: true }, false],
    [{ hideSuggestedRepsWatches: true, hideSuggestedRepsWidgets: true }, false],
  ])('uses the phone choice on every surface (%j)', (wc, hide) => {
    const S = state({ wc })
    S.active.cur = 0
    const e = S.active.entries[0]
    const suggested = e.sets[1]
    const watchRow = () => buildSnapshot(S).active.entries[0].sets[1]
    expect(hidesSuggestedReps(S, e, suggested)).toBe(hide)
    expect(watchRow().r).toBe(8)
    expect(watchRow().hideR).toBe(hide || undefined)
    expect(buildLiveActivity(S).state.cur.blankR).toEqual(hide ? ['set'] : undefined)
    expect(buildLogger(S).sets[0]).toMatchObject({ r: { v: 8 } })
    expect(buildLogger(S).sets[0].blankR).toEqual(hide ? ['set'] : undefined)
    expect(suggested).toEqual({ w: 60, r: 8, done: false })

    // Explicitly typing the same number matters even when the workout screen preference is off.
    e.sets[1] = withEnteredReps(suggested)
    expect(hidesSuggestedReps(S, e, e.sets[1])).toBe(false)
    expect(watchRow()).not.toHaveProperty('hideR')
    expect(buildLiveActivity(S).state.cur).toMatchObject({ target: expect.stringContaining('8') })
    expect(buildLogger(S).sets[0]).not.toHaveProperty('blankR')
  })

  it('sends a separate forecast only for eligible hidden active rows', () => {
    const S = state({ wc: { hideSuggestedReps: true } })
    S.active.cur = 0
    S.active.start = Date.UTC(2026, 9, 13, 12)
    S.active.entries[0].sets[1].sid = 'forecast-row'
    S.workouts = [1, 2].map(days => ({
      id: 'past-' + days, start: S.active.start - days * 86400000, d: '2026-10-11',
      entries: [{ ...S.active.entries[0], sets: [{ w: 60, r: 15, done: true }, { w: 60, r: 12, done: true }] }],
    }))
    const snap = buildSnapshot(S)
    expect(snap.active.entries[0].sets[1]).toMatchObject({ w: 60, r: 8, hideR: true, forecastR: 14 })
    expect(snap.active.entries[0].sets[0]).not.toHaveProperty('forecastR')
    expect(snap.active.entries[1].sets[0]).not.toHaveProperty('forecastR')
    expect(garminSnapshot(snap).active.entries[0].sets[1].forecastR).toBe(14)
    expect(garminSnapshot(snap, { max: 1 }).active.entries[0].sets[1]).not.toHaveProperty('forecastR')
    S.wc.hideSuggestedReps = false
    expect(buildSnapshot(S).active.entries[0].sets[1]).not.toHaveProperty('forecastR')
    expect(S.active.entries[0].sets[1].r).toBe(8)
  })

  it('sends per-side forecasts only on hidden sides and falls back when none is provable', () => {
    const S = state({ wc: { hideSuggestedReps: true } })
    S.active.cur = 0
    S.active.start = Date.UTC(2026, 9, 13, 12)
    const side = (l, r, done = true) => ({ w: 60, r: l + r, done, sides: { L: { w: 60, r: l, done }, R: { w: 60, r: r, done } } })
    const current = { id: '0861', target: { mode: 'reps', sets: 1 }, sets: [{ ...side(8, 8, false), sid: 'side-row' }] }
    S.active.entries = [current]
    S.workouts = [[1, 10, 14], [2, 12, 16]].map(([days, l, r]) => ({
      id: 'past-' + days, start: S.active.start - days * 86400000, d: '2026-10-11',
      entries: [{ ...current, sets: [side(l, r)] }],
    }))
    const snap = buildSnapshot(S)
    expect(snap.active.entries[0].sets[0].sides).toMatchObject({
      L: { w: 60, r: 8, hideR: true, forecastR: 13 },
      R: { w: 60, r: 8, hideR: true, forecastR: 17 },
    })
    expect(snap.active.entries[0].sets[0]).not.toHaveProperty('forecastR')
    const garmin = garminSnapshot(snap)
    expect(garmin.active.entries[0].sets[0].sides).toMatchObject({ L: { forecastR: 13 }, R: { forecastR: 17 } })
    expect(garminSnapshot(snap, { max: 1 }).active.entries[0].sets[0].sides).toEqual({
      L: { w: 60, r: 8, hideR: true }, R: { w: 60, r: 8, hideR: true },
    })
    const bare = buildSnapshot({ ...S, workouts: [] }).active.entries[0].sets[0].sides
    expect(bare.L).not.toHaveProperty('forecastR')
    expect(bare.R).not.toHaveProperty('forecastR')
    expect(S.active.entries[0].sets[0].r).toBe(16)
  })

  it('keeps numbers and optional side metadata in the Garmin window; warmups and cluster totals stay visible', () => {
    const S = state({ wc: { hideSuggestedReps: true } })
    S.active.cur = 0
    S.active.entries[0].sets[1] = {
      w: 60, r: 13, done: false,
      sides: { L: { w: 60, r: 5, done: true }, R: { w: 60, r: 8, done: false } },
    }
    S.active.entries[0].sets.push({ w: 60, r: 12, type: 'restpause', cluster: true, done: false })
    const snap = garminSnapshot(buildSnapshot(S))
    const [, partial, cluster] = snap.active.entries[0].sets
    expect(partial.sides).toEqual({ L: { w: 60, r: 5, done: true }, R: { w: 60, r: 8, done: false, hideR: true } })
    expect(cluster).toMatchObject({ r: 12 })
    expect(cluster).not.toHaveProperty('hideR')
    expect(snap.active.entries[1].sets[0]).not.toHaveProperty('hideR')
  })
  it('carries what the watch needs to run the session, and nothing else', () => {
    const snap = buildSnapshot(state(), { timer: { endsAt: 1760000000000 } })
    expect(snap.v).toBe(SNAPSHOT_VERSION)
    expect(snap.active).toMatchObject({ id: 'w-1', name: 'Push day', unit: 'kg', cur: 1, restSec: 90, rest: { endsAt: 1760000000000 } })
    expect(snap.active.entries).toHaveLength(2)
    const [a, b] = snap.active.entries
    expect(a).toMatchObject({ id: '0025', mode: 'reps', restSec: null, last: null })
    // Title-cased like the phone shows it, not the stored lower-case name.
    expect(a.name).toBe('Barbell Bench Press')
    expect(a.sets).toEqual([{ w: 60, r: 8, sec: null, done: true, warmup: false }, { w: 60, r: 8, sec: null, done: false, warmup: false }])
    expect(b.restSec).toBe(120)
    expect(b.sets[0].warmup).toBe(true)
    // plain data only: no media, no image or animation paths
    expect(JSON.stringify(snap)).not.toMatch(/\.(gif|webp|png|jpg|mp4)|media|img/i)
  })

  it('says there is no workout when none runs, and no rest when it is paused or over', () => {
    expect(buildSnapshot({ unit: 'kg' })).toEqual({ v: SNAPSHOT_VERSION, unit: 'kg', restSec: 0, active: null, ready: null })
    expect(buildSnapshot(state(), { timer: { endsAt: 5, paused: true } }).active.rest).toBeNull()
    expect(buildSnapshot(state(), { timer: { endsAt: 5, ready: true } }).active.rest).toBeNull()
    // #1149: a paused rest says so, so the watch keeps its countdown; a skipped one (no timer) does not
    expect(buildSnapshot(state(), { timer: { endsAt: 5, paused: true } }).active.restPaused).toBe(true)
    expect(buildSnapshot(state(), { timer: null }).active).not.toHaveProperty('restPaused')
    expect(buildSnapshot(state(), { timer: { endsAt: 5, ready: true } }).active).not.toHaveProperty('restPaused')
    expect(buildSnapshot(state({ unit: 'lb' })).active.unit).toBe('lb')
  })

  it('names the last time of an exercise when the history has one', () => {
    const S = state({ workouts: [{ id: 'old', d: '2026-10-01', entries: [{ id: '0025', target: { sets: 2, reps: 8 }, sets: [{ w: 55, r: 8, done: true }, { w: 55, r: 7, done: true }] }] }] })
    expect(buildSnapshot(S).active.entries[0].last).toMatch(/55/)
  })

  it('shows compatible last time rather than the newest incompatible session', () => {
    const planned = { sets: 2, reps: 8, policy: 'adp', first: true }
    const saved = (d, w, first) => ({ d, entries: [{ id: '0025', planned: { ...planned, first },
      target: { sets: 2, reps: 8 }, sets: [{ w, r: 8, done: true }] }] })
    const S = state({ lastFrom: 'compatible', workouts: [saved('2026-10-01', 55, true), saved('2026-10-02', 90, false)] })
    S.active.entries[0].planned = planned
    expect(buildSnapshot(S).active.entries[0].last).toMatch(/55/)
    S.active.entries[0].planned = { ...planned, first: false }
    expect(buildSnapshot(S).active.entries[0].last).toMatch(/90/)
  })
})

describe('the events from the watch', () => {
  const ev = (id, over = {}) => ({ id, type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1, w: 62.5, r: 7, at: 1, ...over })

  it('logs a blank side as zero unless that side already has an actual entry', () => {
    const S = state()
    const row = { sides: { L: { r: 8, done: false }, R: { r: 5, done: false } }, repEntered: { R: true } }
    S.active.entries[0].sets[1] = row
    const setDone = vi.fn()
    bindWatchActions({ setDone })
    applyEvents([ev('l', { side: 'L', r: 0, blankR: true }), ev('r', { side: 'R', r: 0, blankR: true })], () => ({ S }))
    expect(setDone).toHaveBeenNthCalledWith(1, 0, 1, expect.objectContaining({ side: 'L', r: 0 }))
    expect(setDone).toHaveBeenNthCalledWith(2, 0, 1, expect.objectContaining({ side: 'R', r: null }))
  })
  it('go through the workout screen\'s own action, once each', () => {
    const S = state()
    const setDone = vi.fn()
    bindWatchActions({ setDone })
    expect(applyEvents([ev('a'), ev('a')], () => ({ S }))).toEqual(['a', 'a'])
    expect(setDone).toHaveBeenCalledTimes(1)
    expect(setDone).toHaveBeenCalledWith(0, 1, { w: 62.5, r: 7, at: 1, hr: null })
    // …and again later (a second drain, a restart of the page): still once
    expect(applyEvents([ev('a')], () => ({ S }))).toEqual(['a'])
    expect(setDone).toHaveBeenCalledTimes(1)
  })

  it('find their exercise when the phone moved it, and drop what no longer exists', () => {
    const S = state()
    S.active.entries.reverse()
    const setDone = vi.fn()
    bindWatchActions({ setDone })
    expect(applyEvents([ev('moved'), ev('gone', { exId: '9999', entryIdx: 5 }), ev('other', { wid: 'w-2' })], () => ({ S }))).toEqual(['moved', 'gone', 'other'])
    expect(setDone).toHaveBeenCalledTimes(1)
    expect(setDone).toHaveBeenCalledWith(1, 1, { w: 62.5, r: 7, at: 1, hr: null })
  })

  it('wait in the queue while the workout screen is not there', () => {
    expect(applyEvents([ev('a')], () => ({ S: state() }))).toEqual([])
  })
})

describe('the native queue', () => {
  const plugin = events => ({ drain: vi.fn(async () => ({ events })), ack: vi.fn(async () => {}) })

  it('is drained when the workout screen binds, and acknowledged only for what was done', async () => {
    const S = state()
    const p = plugin([{ id: 'x1', type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1, w: 60, r: 8 }])
    _setWatchPluginForTest(p, () => ({ S }))
    const setDone = vi.fn()
    bindWatchActions({ setDone })
    await drainWatchEvents()
    expect(setDone).toHaveBeenCalledWith(0, 1, { w: 60, r: 8, at: null, hr: null })
    expect(p.ack).toHaveBeenCalledWith({ ids: ['x1'] })
  })

  it('without the workout screen nothing is acknowledged: the events stay for later', async () => {
    const p = plugin([{ id: 'x1', type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1 }])
    _setWatchPluginForTest(p, () => ({ S: state() }))
    expect(await drainWatchEvents()).toEqual([])
    expect(p.ack).not.toHaveBeenCalled()
  })

  // Data safety (owner, 10-14): at launch S can be the empty copy of an evicted WebView until boot
  // has the file mirror back. A tick drained then found no workout and was acknowledged away.
  it('waits for the store to have its copy back before it applies or acknowledges anything', async () => {
    let store = { S: { unit: 'kg', workouts: [], active: null }, ready: false }
    const p = plugin([{ id: 'x1', type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1, w: 60, r: 8 }])
    _setWatchPluginForTest(p, () => store)
    const setDone = vi.fn()
    bindWatchActions({ setDone })
    expect(await drainWatchEvents()).toEqual([])
    expect(p.drain).not.toHaveBeenCalled()
    expect(p.ack).not.toHaveBeenCalled()
    store = { S: state(), ready: true }
    expect(await drainWatchEvents()).toEqual(['x1'])
    expect(setDone).toHaveBeenCalledTimes(1)
  })

  it('acknowledges only once the change is saved: the queue is its last copy until then', async () => {
    const order = []
    const p = { drain: async () => ({ events: [{ id: 'x1', type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1 }] }), ack: async () => { order.push('ack') } }
    const saveNow = vi.fn(async () => { await new Promise(r => setTimeout(r, 5)); order.push('saved') })
    _setWatchPluginForTest(p, () => ({ S: state(), ready: true, saveNow }))
    bindWatchActions({ setDone: () => order.push('applied') })
    await drainWatchEvents()
    expect(order).toEqual(['applied', 'saved', 'ack'])
  })

  it('off the iPhone app there is no plugin and nothing happens', async () => {
    _setWatchPluginForTest(null, () => ({ S: state() }))
    bindWatchActions({ setDone: vi.fn() })
    expect(await drainWatchEvents()).toEqual([])
  })
})

describe('starting and finishing on the watch', () => {
  const routines = [
    { id: 'r-push', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 8, weight: 60 }] },
    { id: 'r-pull', name: 'Pull', ex: [{ id: '0001', sets: 2, reps: 10 }] },
  ]

  it('the phone keeps today\'s session and the other routines ready, built as Start builds them', () => {
    const S = { unit: 'kg', workouts: [], routines, week: { 2: 'r-push' }, dayPlan: {} }
    const ready = buildReady(S, '2026-10-13')   // a Tuesday
    expect(ready.today).toMatchObject({ routineIds: ['r-push'], name: 'Push' })
    expect(ready.today.entries[0].sets).toHaveLength(3)
    expect(ready.others.map(o => o.routineIds)).toEqual([['r-pull']])
    const snap = buildSnapshot(S, { ready })
    expect(snap.active).toBeNull()
    expect(snap.ready.today.name).toBe('Push')
  })

  it('shows only the scheduled deload in a session alongside an excluded rehab routine', () => {
    const ids = ['r-push', 'r-pull']
    const S = state({ routines: [routines[0], { ...routines[1], excludeFromProgression: true }],
      week: { 2: ids }, weekStart: 1, deloadCycle: { every: 4, from: '2026-09-21' },
      wc: { hideSuggestedReps: true }, liveWidget: { buttons: { adjust: true } } })
    const today = S.active.d
    const ready = buildReady({ ...S, active: { backfill: true, d: '2026-10-06' } }, today)
    S.active.entries = buildCombinedEntries(S, ids).entries
    S.active.cur = 0
    const [light, rehab] = S.active.entries
    expect(light).toMatchObject({ noProg: true, plan: { kind: 'deloadweek' } })
    expect(rehab).toMatchObject({ noProg: true, plan: { kind: 'off' } })
    for (const entries of [garminSnapshot(buildSnapshot(S)).active.entries,
      garminSnapshot(buildSnapshot({ ...S, active: null }, { ready })).ready.today.entries]) {
      expect(entries[0].sets.map(s => [s.r, s.hideR, s.forecastR])).toEqual([[8, undefined, undefined], [8, undefined, undefined]])
      expect(entries[1].sets[0]).toMatchObject({ r: 10, hideR: true })
    }
    const live = buildLiveActivity(S)
    for (const surface of ['app', 'android']) expect(glanceView(live.attributes, live.state, surface).big).toContain('8')
    expect(live.state.cur).not.toHaveProperty('blankR')
    expect(live.state.cur.adj.r).not.toHaveProperty('forecast')
    expect(liveActionEvent('log', S)).not.toHaveProperty('blankR')
    const step = liveActionEvent('rUp', S)
    expect(step.value).toBe(9)
    expect(step).not.toHaveProperty('revealR')
    const logger = buildLogger(S).sets
    expect(logger[0].r.v).toBe(8)
    expect(logger[0]).not.toHaveProperty('blankR')
    expect(logger[2].blankR).toEqual(['set'])
    S.active.cur = 1
    expect(buildLiveActivity(S).state.cur.blankR).toEqual(['set'])
    expect(liveActionEvent('log', S).blankR).toEqual(['set'])
  })

  // A lifter with ten routines saw the tenth missing on the watch: a fixed cap of 8 cut it.
  it('every routine reaches the watch, however many there are', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, name: `R${i}`, ex: [{ id: '0025', sets: 1, reps: 5 }] }))
    const ready = buildReady({ unit: 'kg', workouts: [], routines: many, week: {}, dayPlan: {} }, '2026-10-13')
    expect(ready.others.map(o => o.name)).toEqual(many.map(r => r.name))
  })

  // #799: the watch's Apple Health workout used to be strength training whatever was planned.
  it('tells the watch which Apple Health type each session is', () => {
    const run = { id: 'r-run', name: 'Run', ex: [{ id: '0685', mode: 'cardio', min: 30, speed: 10 }] }
    const S = { unit: 'kg', workouts: [], routines: [...routines, run], week: { 2: 'r-run' }, dayPlan: {} }
    const ready = buildReady(S, '2026-10-13')
    expect(ready.today.healthType).toBe('running')
    expect(ready.others.map(o => o.healthType)).toEqual(['strength_training', 'strength_training'])
    const active = { id: 'w1', name: 'Run', entries: [{ id: '0685', target: { mode: 'cardio', min: 30 }, sets: [{ min: 30, speed: 10 }] }] }
    expect(buildSnapshot({ ...S, active }).active.healthType).toBe('running')
  })

  // The watch reads a snapshot whole or not at all: one odd routine must not cost it the others,
  // and an id that came in as a number must still reach it as text.
  it('one routine that cannot be built is left out, and every id goes as text', () => {
    const odd = [{ id: 'r-odd', name: 'Odd' }, { id: 7, name: 'Imported', ex: [{ id: 25, sets: 1, reps: 5 }] }, ...routines]
    const ready = buildReady({ unit: 'kg', workouts: [], routines: odd, week: { 2: 'r-push' }, dayPlan: {} }, '2026-10-13')
    expect(ready.today).toMatchObject({ routineIds: ['r-push'] })
    expect(ready.others.map(o => o.routineIds)).toEqual([['7'], ['r-pull']])
    expect(ready.others[0].entries[0].id).toBe('25')
  })

  it('a start from the watch starts the session with the watch\'s id and time, once; the sets after it wait for the workout screen', () => {
    let S = { active: null }
    const start = vi.fn((ids, opts) => { S = { active: { id: opts.id, entries: [{ id: '0025', sets: [{ w: 60, r: 8, done: false }] }] } } })
    bindWatchAppActions({ start })
    const events = [
      { id: 's1', type: 'start', routineIds: ['r-push'], wid: 'watch-1', at: 1700000000000 },
      { id: 'd1', type: 'setDone', wid: 'watch-1', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, at: 1700000100000 },
    ]
    expect(applyEvents(events, () => ({ S }))).toEqual(['s1'])
    expect(start).toHaveBeenCalledWith(['r-push'], { id: 'watch-1', start: 1700000000000 })
    const setDone = vi.fn(), finish = vi.fn()
    bindWatchActions({ setDone, finish })
    expect(applyEvents([...events, { id: 'f1', type: 'finish', wid: 'watch-1', at: 1700000200000, kcal: 312 }], () => ({ S }))).toEqual(['s1', 'd1', 'f1'])
    expect(start).toHaveBeenCalledTimes(1)
    expect(setDone).toHaveBeenCalledWith(0, 0, { w: 60, r: 8, at: 1700000100000, hr: null })
    expect(finish).toHaveBeenCalledTimes(1)
    // A Wear OS watch's measured calories go with it, for Health Connect (#724).
    expect(finish).toHaveBeenCalledWith({ end: 1700000200000, kcal: 312 })
  })

  // The watch's workout waits, however old its start is by now: it used to be let go of after two
  // days, and with it every set logged at the wrist while a workout stayed open on the phone.
  it('a start while another workout runs on the phone keeps that one, and waits for it to end', () => {
    const S = { active: { id: 'phone-1', entries: [] } }
    const start = vi.fn()
    bindWatchAppActions({ start })
    const ev = { id: 's2', type: 'start', routineIds: ['r'], wid: 'watch-2', at: 1 }
    expect(applyEvents([ev], () => ({ S }))).toEqual([])
    expect(start).not.toHaveBeenCalled()
    S.active = null
    expect(applyEvents([ev], () => ({ S }))).toEqual(['s2'])
    expect(start).toHaveBeenCalledWith(['r'], expect.objectContaining({ id: 'watch-2', start: 1 }))
  })

})

describe('heart rate from the watch', () => {
  it('rides on the tick when the reading holds up, and comes late for the rest through the app', () => {
    const S = state()
    const setDone = vi.fn(), patchSet = vi.fn()
    bindWatchActions({ setDone, finish: vi.fn() })
    bindWatchAppActions({ start: vi.fn(), patchSet })
    applyEvents([
      { id: 'h1', type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1, w: 60, r: 8, at: 5, hr: { avg: 131.2, max: 150 } },
      { id: 'h2', type: 'setHr', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1, restHr: { avg: 112, max: 128 } },
      { id: 'h3', type: 'setHr', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1, restHr: { avg: 9000, max: 1 } },
    ], () => ({ S }))
    expect(setDone).toHaveBeenCalledWith(0, 1, { w: 60, r: 8, at: 5, hr: { avg: 131, max: 150 } })
    expect(patchSet).toHaveBeenCalledTimes(1)
    expect(patchSet).toHaveBeenCalledWith({ wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1 }, { restHr: { avg: 112, max: 128 } })
  })
})

describe('the workout\'s animations for the watch', () => {
  it('are what the phone shows: the built-in clip of each exercise in the app package', async () => {
    const { clipsFor } = await import('./watch-sync.js')
    const { EXIDX } = await import('./exercises.js')
    const clips = clipsFor(state(), {})
    expect(clips.map(c => c.exId)).toEqual(['0025', '0001'].filter(id => EXIDX[id]?.gif))
    for (const c of clips) {
      expect(c.path).toMatch(/^exercise-media\/clip\/[^/]+\.(mp4|webp)$/)
      expect(c.packId).toBeUndefined()
    }
    expect(clipsFor({ active: null }, {})).toEqual([])
  })

  it('names a clip for Wear OS only from a 180 px build, and only an animated WebP in the package', async () => {
    const { wearClip } = await import('./watch-sync.js')
    expect(wearClip('exercise-media/clip/0001.webp', 180)).toBe(true)
    expect(wearClip('exercise-media/clip/0001.webp', 240)).toBe(false)   // the Plus APK
    expect(wearClip('exercise-media/clip/0001.webp', 360)).toBe(false)   // the HD APK
    expect(wearClip('exercise-media/clip/0001.mp4', 180)).toBe(false)
    expect(wearClip('../secret.webp', 180)).toBe(false)
    expect(wearClip('https://example.com/a.webp', 180)).toBe(false)
  })

  it('or the downloaded 240 px pack of the figure, when it is there', async () => {
    const { clipsFor } = await import('./watch-sync.js')
    const packs = { 'anim-240-male': { state: 'ready', base: 'opengym-pack://anim-240-male' } }
    const clips = clipsFor(state(), packs)
    expect(clips.length).toBeGreaterThan(0)
    for (const c of clips) {
      expect(c.packId).toBe('anim-240-male')
      expect(c.drawing).toMatch(/^[A-Za-z0-9_-]+$/)
      expect(c.path).toBeUndefined()
    }
    // a pack that is not ready, or of the other figure, is not used
    expect(clipsFor(state(), { 'anim-240-female': { state: 'ready' } })[0].path).toBeDefined()
    expect(clipsFor(state(), { 'anim-240-male': { state: 'downloading' } })[0].path).toBeDefined()
  })

  it('each with the still of the same figure beside it, for a watch that shows only stills (Wear OS)', async () => {
    const { clipsFor } = await import('./watch-sync.js')
    const { EXIDX, imgSrc } = await import('./exercises.js')
    const packs = { 'anim-240-male': { state: 'ready' } }
    for (const clips of [clipsFor(state(), {}), clipsFor(state(), packs)]) {
      expect(clips.length).toBeGreaterThan(0)
      for (const c of clips) {
        expect(c.still).toMatch(/^exercise-media\/still\/[A-Za-z0-9_-]+\.webp$/)
        expect(c.still).toBe(imgSrc(EXIDX[c.exId], 'male'))
      }
    }
    // the female figure's still for a female profile
    const female = clipsFor({ ...state(), body: 'female' }, {})
    for (const c of female) expect(c.still).toBe(imgSrc(EXIDX[c.exId], 'female'))
  })
})

describe('the sync cases on the phone', () => {
  it('a tick that waits for the workout screen opens it, and stays queued until it is there', () => {
    const S = state()
    const openWorkout = vi.fn()
    bindWatchAppActions({ start: vi.fn(), patchSet: vi.fn(), openWorkout })
    expect(applyEvents([{ id: 'q1', type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1, w: 60, r: 8, at: 5 }], () => ({ S }))).toEqual([])
    expect(openWorkout).toHaveBeenCalledTimes(1)
  })

  it('a tick for a workout the phone already saved goes into that saved workout', () => {
    const S = { active: null, workouts: [{ id: 'w-old', entries: [{ id: '0025', sets: [{ w: 60, r: 8, done: false }] }] }] }
    const patchSet = vi.fn()
    bindWatchAppActions({ start: vi.fn(), patchSet })
    expect(applyEvents([{ id: 'late', type: 'setDone', wid: 'w-old', exId: '0025', entryIdx: 0, setIdx: 0, w: 62.5, r: 7, at: 900, hr: { avg: 120, max: 140 } }], () => ({ S }))).toEqual(['late'])
    expect(patchSet).toHaveBeenCalledWith({ wid: 'w-old', exId: '0025', entryIdx: 0, setIdx: 0 }, { done: true, w: 62.5, r: 7, at: 900, hr: { avg: 120, max: 140 } }, { ifNewer: 900 })
  })

  it('the snapshot carries when each set was ticked, for the later-tick-wins rule on the watch', () => {
    const S = state()
    S.active.entries[0].sets[0].at = 1234
    expect(buildSnapshot(S).active.entries[0].sets[0].at).toBe(1234)
    expect('at' in buildSnapshot(S).active.entries[0].sets[1]).toBe(false)
  })
})

describe('patching a saved workout', () => {
  it('the later change wins; the watch\'s heart rate lands either way; the volume is counted again', async () => {
    const { patchSetIn } = await import('./watch-sync.js')
    const s = { active: null, workouts: [{ id: 'w', vol: 0, entries: [{ id: '0025', sets: [{ w: 60, r: 8, done: true, at: 2000 }] }] }] }
    const stamp = vi.fn(), recount = vi.fn(w => { w.vol = 1 })
    // the phone's edit (at 2000) is later than the watch's tick (at 1000): numbers stay, hr lands
    expect(patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0 }, { done: true, w: 50, r: 5, at: 1000, hr: { avg: 110, max: 120 } }, stamp, { ifNewer: 1000, recount })).toBe(true)
    expect(s.workouts[0].entries[0].sets[0]).toEqual({ w: 60, r: 8, done: true, at: 2000, hr: { avg: 110, max: 120 } })
    // a later tick wins
    patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0 }, { done: true, w: 65, r: 6, at: 3000 }, stamp, { ifNewer: 3000, recount })
    expect(s.workouts[0].entries[0].sets[0]).toMatchObject({ w: 65, r: 6, at: 3000 })
    expect(recount).toHaveBeenCalledTimes(2)
    expect(s.workouts[0].vol).toBe(1)
  })
})

describe('the birth year for the watch zones', () => {
  const y = new Date().getFullYear()
  it('sends a year that gives an age of 10 to 100', () => {
    expect(watchExtras({ birthYear: y - 38 }).birthYear).toBe(y - 38)
    expect(watchExtras({ birthYear: String(y - 10) }).birthYear).toBe(y - 10)
    expect(watchExtras({ birthYear: y - 100 }).birthYear).toBe(y - 100)
  })
  it('sends nothing for no year, a junk year or an age outside 10 to 100', () => {
    for (const birthYear of [undefined, null, 'abc', 0, y - 9, y - 101, y + 1]) expect(watchExtras({ birthYear })).not.toHaveProperty('birthYear')
  })
  it('sends nothing when the zones are off on the watch', () => {
    expect(watchExtras({ birthYear: y - 38 }, { zones: false })).not.toHaveProperty('birthYear')
    expect(watchExtras({ birthYear: y - 38 }, { zones: true }).birthYear).toBe(y - 38)
    // the stored prefs keep the switch, so the off reaches watchExtras
    const off = readWatchPrefs({ getItem: () => JSON.stringify({ show: { zones: false } }) }).show
    expect(watchExtras({ birthYear: y - 38 }, off)).not.toHaveProperty('birthYear')
  })
})

describe('routines on the watch, by folder', () => {
  const ex = [{ id: '0025', sets: 1, reps: 5 }]
  const R = (id, folder, more = {}) => ({ id, name: id, ex, ...(folder ? { folder } : {}), ...more })
  const ready = (routines, week = {}) => buildReady({ unit: 'kg', workouts: [], routines, week, dayPlan: {} }, '2026-10-13')

  it('sends no folder first, then each folder in list order, each tagged with its folder', () => {
    const o = ready([R('a', 'Legs'), R('b'), R('c', 'Push'), R('d', 'Legs'), R('e')]).others
    expect(o.map(x => x.name)).toEqual(['b', 'e', 'a', 'd', 'c'])
    expect(o.map(x => x.folder)).toEqual([undefined, undefined, 'Legs', 'Legs', 'Push'])
  })

  it('one folder spelled two ways is one folder, named as first written', () => {
    expect(ready([R('a', 'Push'), R('b', 'push')]).others.map(x => x.folder)).toEqual(['Push', 'Push'])
  })

  it('leaves out archived routines: the Archive folder and the archived flag', () => {
    const o = ready([R('a', 'Archive'), R('b', 'Legs', { archived: true }), R('c', 'Legs')]).others
    expect(o.map(x => x.name)).toEqual(['c'])
  })

  it('an archived routine the week still names is not Today either', () => {
    expect(ready([R('a', 'Archive'), R('c')], { 2: 'a' }).today).toBe(null)
    const r = ready([R('b', 'Legs', { archived: true }), R('c')], { 2: ['b', 'c'] })
    expect(r.today.routineIds).toEqual(['c'])
  })

  it("today's routine stays Today and is not repeated under its folder", () => {
    const r = ready([R('t', 'Legs'), R('u', 'Legs')], { 2: 't' })
    expect(r.today.name).toBe('t')
    expect(r.others.map(x => x.name)).toEqual(['u'])
  })
})
