// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Logging a set from the Home Screen widget (lib/widget-logger.js): what the widget steps through,
// and the taps that come back. A tap is applied once, by its id: through the workout screen's own
// tick when it is open, straight into the stored workout when it is not, and only then acked.
const h = vi.hoisted(() => { vi.stubEnv('VITE_MOBILE', '1'); return { platform: 'android' } })
vi.mock('./mobile.js', () => ({ MOBILE: true, nativePlatform: async () => h.platform }))

const W = await import('./widget-logger.js')
const { buildLiveActivity, liveActionEvent, applyLiveEvents } = await import('./live-activity.js')
const { glanceView } = await import('./live-glance.js')
const { buildSessionEntries } = await import('./session-start.js')
const { syncSideAggregate } = await import('./workout-model.js')
const CURL = '0294'      // dumbbell biceps curl
const { buildWidgetSnapshot } = await import('./widgets.js')

const set = (over = {}) => ({ w: 60, r: 8, done: false, ...over })
const entry = (id, sets, over = {}) => ({ id, target: { mode: 'reps', inc: 2.5, ...(over.target || {}) }, sets, ...over })
const S = (active, over = {}) => ({ unit: 'kg', restSec: 90, workouts: [], routines: [], active, ...over })

// A tiny store: update(fn) on a clone, like the app's.
const store = S0 => {
  const st = { S: S0, ready: true, saveNow: vi.fn(async () => {}) }
  st.update = fn => { const next = structuredClone(st.S); fn(next); st.S = next }
  return st
}

beforeEach(() => { localStorage.clear(); W._resetWidgetActions() })
afterEach(() => W._resetWidgetActions())

describe('the logger in the widget snapshot', () => {
  it('is null with no workout, and in a saved workout being edited', () => {
    expect(W.buildLogger(S(null))).toBe(null)
    expect(buildWidgetSnapshot(S(null), { today: '2026-11-03' }).logger).toBe(null)
    expect(W.buildLogger(S({ id: 'a', editingWorkoutId: 'x', entries: [entry('0025', [set()])] }))).toBe(null)
  })

  it('carries the set now and the next ones, with the weight ladder on the exercise\'s own step', () => {
    const A = { id: 'w1', cur: 0, entries: [entry('0025', [set({ done: true }), set({ w: 60 }), set()]), entry('0043', [set({ w: 20, r: 12 })], { target: { inc: 1 } })] }
    const lg = buildWidgetSnapshot(S(A), { today: '2026-11-03' }).logger
    expect(lg.wid).toBe('w1')
    expect(lg.labels.logSet).toBe('Log set')
    expect(lg.sets.map(x => [x.entryIdx, x.setIdx])).toEqual([[0, 1], [0, 2], [1, 0]])
    const cur = lg.sets[0]
    expect(cur).toMatchObject({ k: 'w1:0:1', exId: '0025', line: 'Set 2 of 3', mode: 'reps', r: { v: 8, step: 1 } })
    expect(cur.w.v[cur.w.i]).toBe(60)
    expect(cur.w.v[cur.w.i + 1]).toBe(62.5)
    expect(cur.w.v[cur.w.i - 1]).toBe(57.5)
    expect(cur.w.t[cur.w.i]).toBe('60 kg')
    expect(lg.sets[2].w.v[lg.sets[2].w.i + 1]).toBe(21)
  })

  it('steps fine weights cleanly, never below 0, and reps in twos per side', () => {
    const A = { id: 'w', entries: [entry('0025', [set({ w: 0.2, r: 10 })], { target: { inc: 0.1, side: true } })] }
    const cur = W.buildLogger(S(A)).sets[0]
    expect(cur.w.v.slice(0, cur.w.i + 3)).toEqual([0, 0.1, 0.2, 0.3, 0.4])
    expect(cur.r.step).toBe(2)
  })

  it('keeps the set key and weight ladder when the phone enters one side', () => {
    const row = set({ sid: 'side-row', r: 12, sides: { L: { w: 55, r: 4 }, R: { w: 60, r: 8 } } })
    const A = { id: 'w', entries: [entry('0025', [row])] }
    const profile = S(A, { wc: { hideSuggestedReps: true } })
    const before = W.buildLogger(profile).sets[0]
    row.repEntered = { L: true }
    const after = W.buildLogger(profile).sets[0]
    expect(before.r).toMatchObject({ sides: 'LR', open: 12 })
    expect(after.r).toMatchObject({ sides: 'R', open: 8 })
    expect(after.k).toBe(before.k)
    expect(after.w).toEqual(before.w)
  })

  it('carries a separate forecast only for a hidden identified set', () => {
    const now = Date.UTC(2026, 11, 4, 12)
    const A = { id: 'w', start: now, entries: [entry('0025', [set({ sid: 'lift' })])] }
    const profile = S(A, { wc: { hideSuggestedReps: true }, workouts: [1, 2].map(d => ({
      id: 'old' + d, start: now - d * 86400000, entries: [entry('0025', [set({ r: 12, done: true })])]
    })) })
    expect(W.buildLogger(profile).sets[0].r).toMatchObject({ v: 8, forecastR: 14 })
    delete A.entries[0].sets[0].sid
    expect(W.buildLogger(profile).sets[0].r.forecastR).toBeUndefined()
    A.entries[0].sets[0].sid = 'lift'
    profile.wc.hideSuggestedReps = false
    expect(W.buildLogger(profile).sets[0].r.forecastR).toBeUndefined()
  })

  it('does not reset the ADP widget draft when only its optional forecast changes', () => {
    const now = Date.UTC(2026, 11, 4, 12)
    const A = { id: 'w', start: now, entries: [entry('0025', [set({ sid: 'lift' })], { planned: { policy: 'adp' } })] }
    const profile = S(A, { wc: { hideSuggestedReps: true }, workouts: [1, 2].map(d => ({
      id: 'old' + d, start: now - d * 86400000, entries: [entry('0025', [set({ r: 12, done: true })])]
    })) })
    const before = W.buildLogger(profile)
    expect(before.sets[0].r.forecastR).toBe(14)
    profile.workouts.forEach(w => { w.entries[0].sets[0].r = 9 })
    const after = W.buildLogger(profile)
    expect(after.sets[0].r.forecastR).toBe(11)
    expect(after.revision).toBe(before.revision)
    A.entries[0].sets[0].w = 65
    expect(W.buildLogger(profile).revision).not.toBe(after.revision)
  })

  it('keeps the logger key when hiding is switched on or off', () => {
    const A = { id: 'w', entries: [entry('0025', [set({ sid: 'lift' })])] }
    const off = W.buildLogger(S(A)).sets[0]
    const on = W.buildLogger(S(A, { wc: { hideSuggestedReps: true } })).sets[0]
    expect(on.k).toBe(off.k)
    expect(on.sid).toBe('lift')
    expect(off.sid).toBe('lift')
    expect(on.blankR).toEqual(['set'])
    expect(off).not.toHaveProperty('blankR')
  })

  it('changes the ADP log button revision when the same scalar reps become blank', () => {
    const A = { id: 'w', cur: 0, entries: [entry('0025', [set({ sid: 'lift' })], { planned: { policy: 'adp' } })] }
    const shown = W.buildLogger(S(A))
    const hidden = W.buildLogger(S(A, { wc: { hideSuggestedReps: true } }))
    expect(hidden.sets[0]).toMatchObject({ sid: 'lift', r: shown.sets[0].r, blankR: ['set'] })
    expect(hidden.revision).not.toBe(shown.revision)
  })

  it('walks the dumbbells you own, bell to bell', () => {
    const S0 = { unit: 'kg', dumbbells: { kg: { weights: [8, 10, 12, 14, 16], _ts: 1 } } }
    const lad = W.weightLadder(S0, { id: CURL, mode: 'reps' }, 12)
    expect(lad.v).toEqual([8, 10, 12, 14, 16])
    expect(lad.i).toBe(2)
  })

  it('a hold steps its seconds, and the widget stops at a cardio set', () => {
    const A = { id: 'w', entries: [entry('plank', [set({ sec: 45 })], { target: { mode: 'time' } }), entry('run', [{ min: 20, done: false }], { target: { mode: 'cardio' } })] }
    const lg = W.buildLogger(S(A))
    expect(lg.sets).toHaveLength(1)
    expect(lg.sets[0]).toMatchObject({ mode: 'time', sec: { v: 45, step: 5 } })
    expect(lg.sets[0].w).toBeUndefined()
  })
})

describe('applying the widget\'s taps', () => {
  const tap = (over = {}) => ({ id: 'e1', type: 'setDone', wid: 'w1', exId: '0025', entryIdx: 0, setIdx: 0, w: 62.5, r: 6, at: 1234, ...over })
  const A = () => ({ id: 'w1', entries: [entry('0025', [set(), set()])] })

  it('keeps a completed side intact and does not log a hidden count on the other side', () => {
    const workout = A()
    const row = set({ sid: 'side-row', r: 13, sides: { L: { w: 55, r: 5, done: true }, R: { w: 60, r: 8, done: false } } })
    workout.entries[0].sets[0] = row
    const profile = S(workout, { wc: { hideSuggestedReps: true } })
    expect(W.buildLogger(profile).sets[0]).toMatchObject({ blankR: ['R'], r: { v: 13, sides: 'R' } })
    // A phone edit inserted a set before the one shown on the widget.
    workout.entries[0].sets.unshift(set())
    expect(W.applyWidgetSet(profile, tap({ sid: 'side-row', blankR: ['R'], rSides: 'R', w: undefined, r: undefined }))).toBe(true)
    expect(profile.active.entries[0].sets[0].done).toBe(false)
    expect(profile.active.entries[0].sets[1]).toMatchObject({ done: true, r: 5, sides: {
      L: { w: 55, r: 5, done: true }, R: { w: 60, r: 0, done: true },
    } })
  })

  it('steps visible deload reps on the open limb and logs them without redistributing the pair', () => {
    const profile = S({ id: 'w1', d: '2026-11-09' }, { weekStart: 1, deloadCycle: { extra: ['2026-11-09'] },
      wc: { hideSuggestedReps: true }, liveWidget: { buttons: { adjust: false } } })
    profile.active.entries = buildSessionEntries(profile, { id: 'r',
      ex: [{ id: '0025', sets: 3, reps: 18, weight: 60, side: true }] })
    const [lift] = profile.active.entries
    const row = lift.sets[0]
    row.sid = 'side-row'
    Object.assign(row.sides.L, { r: 0, w: 55, done: true })
    lift.sets[0] = syncSideAggregate(row)
    expect(lift.plan.kind).toBe('deloadweek')
    const live = buildLiveActivity(profile)
    expect(live.state.cur.adj?.r).toBeUndefined()
    expect(glanceView(live.attributes, live.state, 'android').big).toBe('L 55×0 · R 60×9')
    profile.liveWidget.buttons.adjust = true
    const withButtons = buildLiveActivity(profile)
    expect(glanceView(withButtons.attributes, withButtons.state, 'android').buttons).toContain('rUp')
    const step = liveActionEvent('rUp', profile)
    expect(step).toMatchObject({ sid: 'side-row', value: 10, adjustSide: 'R', rSides: 'R' })
    expect(step).not.toHaveProperty('revealR')
    expect(step).not.toHaveProperty('forecast')
    expect(applyLiveEvents([step], () => ({ S: profile, update: fn => fn(profile) }))).toEqual([step.id])
    const cur = W.buildLogger(profile).sets[0]
    expect(cur.r).toMatchObject({ sides: 'R', open: 10 })
    expect(cur).not.toHaveProperty('blankR')
    expect(W.applyWidgetSet(profile, tap({ sid: cur.sid, rSides: cur.r.sides, r: undefined, w: undefined }))).toBe(true)
    expect(profile.active.entries[0].sets[0]).toMatchObject({ done: true, r: 10, sides: { L: { w: 55, r: 0 }, R: { w: 60, r: 10 } } })
    expect(profile.wc.hideSuggestedReps).toBe(true)
  })

  it('keeps the independent counts when a combined Home tick arrives after the phone logged a limb', () => {
    const workout = A()
    const lift = workout.entries[0]
    lift.target.side = true
    const row = syncSideAggregate(set({ sid: 'pair', sides: { L: set(), R: set() } }))
    lift.sets[0] = row
    const profile = S(workout)
    const [cur] = W.buildLogger(profile).sets
    expect(cur.r).toEqual({ v: 16, step: 2 })
    const combined = tap({ sid: cur.sid, w: cur.w.v[cur.w.i], r: cur.r.v })
    const left = { w: 55, r: 0, done: true, at: 1000 }
    lift.sets[0] = syncSideAggregate({ ...row, sides: { L: left, R: set({ r: 9 }) } })
    W.applyWidgetSet(profile, combined)
    expect(profile.active.entries[0].sets[0]).toMatchObject({ done: true, sides: { L: left, R: { w: 60, r: 9, done: true } } })
  })

  it('forecasts at the open left load only while blank, then logs edited weight and an actual zero', () => {
    const now = Date.UTC(2026, 11, 4, 12)
    const right = { w: 65, r: 7, done: true, rir: 1, at: now }
    const row = syncSideAggregate(set({ sid: 'pair', sides: { L: set(), R: right } }))
    const prior = syncSideAggregate(set({ sides: { L: set({ r: 12, done: true }), R: set({ w: 65, r: 7, done: true }) } }))
    const profile = S({ id: 'w1', start: now, entries: [entry('0025', [row])] }, { wc: { hideSuggestedReps: true },
      workouts: [1, 2].map(d => ({ id: 'old' + d, start: now - d * 86400000, entries: [entry('0025', [prior])] })) })
    const [blank] = W.buildLogger(profile).sets
    expect(blank).toMatchObject({ blankR: ['L'], r: { sides: 'L', open: 8, forecastR: 14 } })
    row.repEntered = { L: true }
    const [shown] = W.buildLogger(profile).sets
    expect(shown).not.toHaveProperty('blankR')
    expect(shown.r).not.toHaveProperty('forecastR')
    W.applyWidgetSet(profile, tap({ sid: shown.sid, rSides: shown.r.sides, w: shown.w.v[shown.w.i + 1], r: 0 }))
    expect(profile.active.entries[0].sets[0]).toMatchObject({ done: true, sides: { L: { w: 62.5, r: 0, done: true }, R: right },
      repEntered: { L: true } })
  })

  it.each(['warm-up', 'backfill'])('keeps native combined controls on a %s row', kind => {
    const left = set({ w: 55, r: 0, done: true })
    const row = syncSideAggregate(set({ sid: 'pair', sides: { L: left, R: set() } }))
    if (kind === 'warm-up') row.phase = 'warmup'
    const profile = S({ id: 'w1', backfill: kind === 'backfill', entries: [entry('0025', [row], { target: { side: true } })] },
      { wc: { hideSuggestedReps: true } })
    const [cur] = W.buildLogger(profile).sets
    expect(cur).not.toHaveProperty('blankR')
    expect(cur.r).toEqual({ v: 8, step: 2 })
    const step = liveActionEvent('rUp', profile)
    expect(step.value).toBe(10)
    expect(step).not.toHaveProperty('rSides')
    W.applyWidgetSet(profile, tap({ sid: cur.sid, w: 62.5, r: 20 }))
    expect(profile.active.entries[0].sets[0].sides).toMatchObject({ L: left, R: { w: 62.5, r: 10, done: true } })
  })

  it.each([false, true])('acks a right-side Home Log after the phone switched to the left (mounted=%s)', mounted => {
    const workout = A()
    const row = syncSideAggregate(set({ sid: 'pair', sides: { L: set({ w: 55, r: 0 }), R: set({ done: true }) } }))
    workout.entries[0].sets[0] = row
    const st = store(S(workout))
    const setDone = vi.fn()
    if (mounted) W.bindWidgetActions({ setDone })
    expect(W.applyWidgetEvents([tap({ sid: 'pair', rSides: 'R' })], () => st)).toEqual(['e1'])
    expect(st.S.active.entries[0].sets[0]).toEqual(row)
    expect(setDone).not.toHaveBeenCalled()
  })

  it('logs a revealed pair without redistributing its existing asymmetric counts', () => {
    const workout = A()
    workout.entries[0].sets[0] = set({ sid: 'side-row', r: 12, sides: { L: { w: 55, r: 4 }, R: { w: 60, r: 8 } } })
    const profile = S(workout, { wc: { hideSuggestedReps: true } })
    expect(W.applyWidgetSet(profile, tap({ sid: 'side-row', w: undefined, r: undefined, rSides: 'LR' }))).toBe(true)
    expect(profile.active.entries[0].sets[0]).toMatchObject({ done: true, r: 12, sides: { L: { r: 4 }, R: { r: 8 } } })
  })

  it('applies an edited two-side total equally and preserves a newer actual count on an untouched blank tick', () => {
    const workout = A()
    const makeRow = () => set({ r: 16, sides: { L: { w: 55, r: 8 }, R: { w: 60, r: 8 } } })
    const earlier = makeRow()
    const newer = { ...makeRow(), repEntered: { L: true } }
    workout.entries[0].sets = [earlier, newer]
    const profile = S(workout)
    expect(W.applyWidgetSet(profile, tap({ w: undefined, r: 15, rSides: 'LR' }))).toBe(true)
    expect(profile.active.entries[0].sets[0]).toMatchObject({ r: 15, sides: { L: { r: 8 }, R: { r: 7 } } })
    expect(W.applyWidgetSet(profile, tap({ setIdx: 1, w: undefined, r: undefined, blankR: ['L', 'R'], rSides: 'LR' }))).toBe(true)
    expect(profile.active.entries[0].sets[1]).toMatchObject({ r: 8, sides: { L: { r: 8 }, R: { r: 0 } } })
  })
  it('without the workout screen: the numbers and the tick go straight into the workout, once', () => {
    const st = store(S(A()))
    expect(W.applyWidgetEvents([tap()], () => st)).toEqual(['e1'])
    expect(st.S.active.entries[0].sets[0]).toMatchObject({ w: 62.5, r: 6, done: true, at: 1234 })
    // The same tap again (an ack that got lost) changes nothing.
    st.S.active.entries[0].sets[0].r = 7
    expect(W.applyWidgetEvents([tap()], () => st)).toEqual(['e1'])
    expect(st.S.active.entries[0].sets[0].r).toBe(7)
  })

  it('with the workout screen open: its own tick runs, after the numbers are in', () => {
    const st = store(S(A()))
    const setDone = vi.fn((idx, i) => { st.update(s => { s.active.entries[idx].sets[i].done = true }) })
    W._setWidgetActionsForTest(null, () => st)
    const unbind = W.bindWidgetActions({ setDone })
    W.applyWidgetEvents([tap({ id: 'e2', setIdx: 1, w: 65, r: 5 })], () => st)
    expect(setDone).toHaveBeenCalledWith(0, 1, { at: 1234 })
    expect(st.S.active.entries[0].sets[1]).toMatchObject({ w: 65, r: 5, done: true })
    unbind()
  })

  it('leaves another workout, a set already done and an unknown event alone, and still acks them', () => {
    const st = store(S({ id: 'w1', entries: [entry('0025', [set({ done: true, w: 50 })])] }))
    const out = W.applyWidgetEvents([tap({ id: 'a', wid: 'other' }), tap({ id: 'b' }), { id: 'c', type: 'what' }, { nope: 1 }], () => st)
    expect(out).toEqual(['a', 'b', 'c'])
    expect(st.S.active.entries[0].sets[0].w).toBe(50)
  })

  it('finds the exercise when the entries moved, and logs both sides of a per-side set', () => {
    const side = { w: 10, r: 10, done: false, sides: { L: { w: 10, r: 5, done: false }, R: { w: 10, r: 5, done: false } } }
    const st = store(S({ id: 'w1', entries: [entry('0043', [set()]), entry('0025', [side])] }))
    W.applyWidgetEvents([tap({ entryIdx: 0, r: 12, w: 12 })], () => st)
    const row = st.S.active.entries[1].sets[0]
    expect(row.done).toBe(true)
    expect(row.sides.L).toMatchObject({ w: 12, r: 6, done: true })
    expect(row.sides.R).toMatchObject({ w: 12, r: 6, done: true })
    expect(st.S.active.entries[0].sets[0].done).toBe(false)
  })

  it('drains the native queue and acks only once the change is saved', async () => {
    const st = store(S(A()))
    const bridge = { drain: vi.fn(async () => ({ events: [tap()] })), ack: vi.fn(async () => {}) }
    W._setWidgetActionsForTest(bridge, () => st)
    expect(await W.drainWidgetEvents()).toEqual(['e1'])
    expect(st.saveNow).toHaveBeenCalled()
    expect(bridge.ack).toHaveBeenCalledWith({ ids: ['e1'] })
  })

  it('waits while the store has not got its copy back', async () => {
    const st = { ...store(S(A())), ready: false }
    const bridge = { drain: vi.fn(async () => ({ events: [tap()] })), ack: vi.fn() }
    W._setWidgetActionsForTest(bridge, () => st)
    expect(await W.drainWidgetEvents()).toEqual([])
    expect(bridge.ack).not.toHaveBeenCalled()
  })
})

describe('ADP native provenance in widget logging', () => {
  it('carries the row sid, stored-profile unit, mode and numeric ratings', () => {
    const A = { id: 'w1', cur: 0, entries: [entry('0025', [set({ sid: 'set-a', rir: 2, rpe: 8 })])] }
    const lg = W.buildLogger(S(A))
    expect(lg.unit).toBe('kg')
    expect(lg.sets[0]).toMatchObject({ sid: 'set-a', mode: 'reps', rir: 2, rpe: 8 })
  })

  it('marks a bodyweight set in the snapshot, and drops a sid that cannot name a row', () => {
    const A = { id: 'w1', entries: [entry('0025', [set({ sid: 'bad sid' })], { target: { bodyweight: true } })] }
    const cur = W.buildLogger(S(A)).sets[0]
    expect(cur).toMatchObject({ bw: true })
    expect(cur).not.toHaveProperty('sid')
    const hidden = W.buildLogger(S(A, { wc: { hideSuggestedReps: true } })).sets[0]
    expect(hidden).toMatchObject({ blankR: ['set'], bw: true })
    expect(hidden).not.toHaveProperty('sid')
  })

  it('matches a logged set by its sid wherever the rows moved', () => {
    const st = store(S({ id: 'w1', entries: [entry('0043', [set()]), entry('0025', [set({ sid: 'moved' })])] }))
    W.applyWidgetEvents([{ id: 's1', type: 'setDone', wid: 'w1', exId: '0025', entryIdx: 0, setIdx: 0, sid: 'moved', w: 12, r: 6, at: 1 }], () => st)
    expect(st.S.active.entries[0].sets[0].done).toBe(false)
    expect(st.S.active.entries[1].sets[0]).toMatchObject({ sid: 'moved', w: 12, r: 6, done: true })
  })

  it('rejects a sid that belongs to another exercise or occurs twice', () => {
    const wrong = S({ id: 'w1', entries: [entry('0043', [set({ sid: 'unique' })]), entry('0025', [set()])] })
    expect(W.applyWidgetSet(wrong, { id: 's1', type: 'setDone', wid: 'w1', exId: '0025', entryIdx: 1, setIdx: 0, sid: 'unique', w: 12, r: 6, at: 1 })).toBe(false)
    expect(wrong.active.entries[0].sets[0].done).toBe(false)

    const repeated = S({ id: 'w1', entries: [entry('0025', [set({ sid: 'twice' })]), entry('0025', [set({ sid: 'twice' })])] })
    expect(W.applyWidgetSet(repeated, { id: 's2', type: 'setDone', wid: 'w1', exId: '0025', entryIdx: 1, setIdx: 0, sid: 'twice', w: 12, r: 6, at: 1 })).toBe(false)
    expect(repeated.active.entries.every(e => e.sets[0].done === false)).toBe(true)
  })

  it('never falls back to the old place when the logged sid is gone or replaced', () => {
    const st = store(S({ id: 'w1', entries: [entry('0017', [set({ sid: 'replacement', w: 0, r: 12, adpZero: true })], { planned: { policy: 'adp' } })] }))
    const out = W.applyWidgetEvents([{ id: 'gone', type: 'setDone', wid: 'w1', exId: '0017', entryIdx: 0, setIdx: 0, sid: 'removed', w: 0, r: 8, zeroEntered: true, at: 1 }], () => st)
    expect(out).toEqual(['gone'])
    expect(st.S.active.entries[0].sets[0]).toMatchObject({ sid: 'replacement', w: 0, r: 12, done: false, adpZero: true })
  })

  it('converts a weight captured before a kg/lb profile switch into the stored unit', () => {
    const s = S({ id: 'w1', entries: [entry('0025', [set({ w: 60, sid: 'u1' })])] }, { unit: 'lb' })
    W.applyWidgetSet(s, { id: 'u1', type: 'setDone', wid: 'w1', exId: '0025', entryIdx: 0, setIdx: 0, sid: 'u1', w: 60, unit: 'kg', r: 8, at: 1 })
    expect(s.active.entries[0].sets[0]).toMatchObject({ w: 132.5, r: 8, done: true })
  })

  it('keeps an explicit numeric zero after the same conversion, and does not invent zero from a missing weight', () => {
    const s = S({ id: 'w1', entries: [entry('0017', [set({ w: 0, sid: 'z1' })], { planned: { policy: 'adp' } })] }, { unit: 'lb' })
    W.applyWidgetSet(s, { id: 'z1', type: 'setDone', wid: 'w1', exId: '0017', entryIdx: 0, setIdx: 0, sid: 'z1', w: 0, unit: 'kg', r: 8, zeroEntered: true, at: 1 })
    expect(s.active.entries[0].sets[0]).toMatchObject({ w: 0, done: true, adpZero: true })
    const noWeight = S({ id: 'w2', entries: [entry('0017', [set({ w: 0, sid: 'z2', adpZero: true })], { planned: { policy: 'adp' } })] })
    W.applyWidgetSet(noWeight, { id: 'z2', type: 'setDone', wid: 'w2', exId: '0017', entryIdx: 0, setIdx: 0, sid: 'z2', unit: 'kg', r: 8, at: 1 })
    expect(noWeight.active.entries[0].sets[0]).toMatchObject({ done: true })
    expect(noWeight.active.entries[0].sets[0]).not.toHaveProperty('adpZero')
  })

  it('leaves an untouched ADP per-side set to the app instead of inventing equal limbs', () => {
    const side = { w: 20, r: 16, done: false, sides: { L: { w: 20, r: 8, done: false }, R: { w: 15, r: 8, done: false } } }
    const A = { id: 'w1', entries: [entry('0017', [side], { planned: { policy: 'adp' }, target: { side: true } })] }
    expect(W.buildLogger(S(A)).sets).toHaveLength(0)
    const st = store(S(A))
    W.applyWidgetEvents([{ id: 'side', type: 'setDone', wid: 'w1', exId: '0017', entryIdx: 0, setIdx: 0, w: 20, r: 16, at: 1 }], () => st)
    expect(st.S.active.entries[0].sets[0]).toMatchObject({
      done: false, sides: { L: { w: 20, r: 8, done: false }, R: { w: 15, r: 8, done: false } },
    })
  })

  it('applies a numeric rating, preferring RIR over RPE', () => {
    const st = store(S({ id: 'w1', entries: [entry('0017', [set({ sid: 'e1' })], { planned: { policy: 'adp' } })] }))
    W.applyWidgetEvents([{ id: 'e1', type: 'setDone', wid: 'w1', exId: '0017', entryIdx: 0, setIdx: 0, sid: 'e1', w: 20, r: 8, rir: 1.5, rpe: 8, at: 1 }], () => st)
    expect(st.S.active.entries[0].sets[0]).toMatchObject({ done: true, rir: 1.5 })
    expect(st.S.active.entries[0].sets[0]).not.toHaveProperty('rpe')
  })
})

describe('ADP zero evidence in widget replay', () => {
  it.each([false, true])('requires an explicit numeric zero on either tick path (open=%s)', open => {
    const st = store(S({ id: 'w1', entries: [entry('0017', [set(), set(), set({ w: 20, adpZero: true }), set()], { planned: { policy: 'adp' } })] }))
    const unbind = open ? W.bindWidgetActions({ setDone: (i, j, { beforeTick }) => st.update(s => { beforeTick?.(s); s.active.entries[i].sets[j].done = true }) }) : null
    try {
      const tick = (j, extra = {}) => W.applyWidgetEvents([{ id: 'z'+j, type: 'setDone', wid: 'w1', exId: '0017', entryIdx: 0, setIdx: j, w: 0, r: 8, ...extra }], () => st)
      tick(0)
      tick(1, { zeroEntered: true })
      tick(2)
      tick(3, { w: '0', zeroEntered: true })
      const rows = st.S.active.entries[0].sets
      expect(rows[0]).not.toHaveProperty('adpZero')
      expect(rows[1]).toMatchObject({ w: 0, done: true, adpZero: true })
      expect(rows[2]).not.toHaveProperty('adpZero')
      expect(rows[3]).not.toHaveProperty('adpZero')
      expect(rows.every(r => !Object.hasOwn(r, 'zeroEntered'))).toBe(true)
    } finally { unbind?.() }
  })
})

it('rejects a combined widget tick even if one ADP limb was already logged', () => {
  const before = { w: 20, r: 8, done: true, rir: 1 }
  const row = { w: 20, r: 16, done: false, sides: { L: before, R: { w: 5, r: 8, done: false } } }
  const s = S({ id: 'w1', entries: [entry('0017', [row], { planned: { policy: 'adp' }, target: { side: true } })] })
  W.applyWidgetSet(s, { id: 's', type: 'setDone', wid: 'w1', exId: '0017', entryIdx: 0, setIdx: 0, w: 0, r: 16, zeroEntered: true })
  const out = s.active.entries[0].sets[0]
  expect(out.sides.L).toEqual(before)
  expect(out.sides.R).toEqual({ w: 5, r: 8, done: false })
  expect(out).toMatchObject({ w: 20, r: 16, done: false })
  expect(out).not.toHaveProperty('adpZero')
})


it('does not turn a missing widget weight into completed zero evidence', () => {
  const s = S({ id: 'w1', entries: [entry('0841', [set({ w: 0, adpZero: true })], { planned: { policy: 'adp' } })] })
  W.applyWidgetSet(s, { id: 'missing', wid: 'w1', exId: '0841', entryIdx: 0, setIdx: 0, r: 8 })
  expect(s.active.entries[0].sets[0].done).toBe(true)
  expect(s.active.entries[0].sets[0]).not.toHaveProperty('adpZero')
})

it('ADP snapshots wait for a stable id and invalidate the local ladder on recommendation changes', () => {
  const A = { id: 'w', cur: 0, entries: [entry('0017', [set({ w: 0, adpZero: true })], { planned: { policy: 'adp' } })] }
  expect(W.buildLogger(S(A)).sets).toHaveLength(0)
  A.entries[0].sets[0].sid = 'stable'
  const first = W.buildLogger(S(A))
  expect(first.sets[0]).toMatchObject({ sid: 'stable', zeroIntent: true })
  A.entries[0].sets[0].w = 20
  delete A.entries[0].sets[0].adpZero
  expect(W.buildLogger(S(A)).revision).not.toBe(first.revision)
})
it('does not use a legacy missing-number tick as an ADP fact', () => {
  const s = S({ id: 'w', entries: [entry('0017', [set({ sid: 'stable', w: 30, r: 12 })], { planned: { policy: 'adp' } })] })
  W.applyWidgetSet(s, { id: 'tick', wid: 'w', sid: 'stable', r: 8, at: 1 })
  expect(s.active.entries[0].sets[0]).toMatchObject({ done: true, w: 30, r: 8, adpUnverified: true })
})

it('a captured unknown zero does not borrow proof from a newer recommendation', () => {
  const s = S({ id: 'w', entries: [entry('0017', [set({ sid: 'stable', w: 0, adpZero: true })], { planned: { policy: 'adp' } })] })
  W.applyWidgetSet(s, { id: 'tick', wid: 'w', sid: 'stable', w: 0, r: 8, unit: 'kg', at: 1 })
  expect(s.active.entries[0].sets[0].adpZero).toBeUndefined()
})

it('keeps an existing actual rating when the widget sends only numbers', () => {
  const s = S({ id: 'w', entries: [entry('0017', [set({ sid: 'stable', rir: 2 })], { planned: { policy: 'adp' } })] }, { effort: 'rir' })
  expect(W.buildLogger(s).sets[0].rir).toBe(2)
  W.applyWidgetSet(s, { id: 'tick', wid: 'w', sid: 'stable', unit: 'kg', w: 30, r: 8 })
  const row = s.active.entries[0].sets[0]
  expect(row).toMatchObject({ w: 30, r: 8, done: true, rir: 2 })
})

it('does not display invented planned numbers for an ADP widget row missing its reps', () => {
  const s = S({ id: 'w', entries: [entry('0017', [set({ sid: 'stable', r: undefined })], { planned: { policy: 'adp' } })] })
  expect(W.buildLogger(s)).toMatchObject({ sets: [], more: true })
})

it('ADP widget revision covers later carried rows', () => {
  const rows = [set({ sid: 'a' }), set({ sid: 'b', w: 40 }), set({ sid: 'c', w: 35 })]
  const a = { id: 'w', cur: 0, entries: [entry('0017', rows, { planned: { policy: 'adp' } })] }
  const original = W.buildLogger(S(a, { effort: 'rir' }))
  expect(original.sets.map(x => x.sid)).toEqual(['a', 'b', 'c'])
  ;[rows[1], rows[2]] = [rows[2], rows[1]]
  const moved = W.buildLogger(S(a, { effort: 'rir' }))
  expect(moved.sets[0]).toEqual(original.sets[0])
  expect(moved.revision).not.toBe(original.revision)
})


it.each([false, true])('acknowledges a stale ADP widget tick without reopening an untick (mounted=%s)', mounted => {
  const st = store(S({ id: 'w1', entries: [entry('0025', [set({ sid: 'a', at: 60, eat: 100 })], { planned: { policy: 'adp' } })] }))
  const setDone = vi.fn()
  const unbind = mounted ? W.bindWidgetActions({ setDone }) : null
  const event = { id: 'old', type: 'setDone', wid: 'w1', exId: '0025', sid: 'a', w: 70, r: 9, at: 50, unit: 'kg' }
  try {
    expect(W.applyWidgetEvents([event], () => st)).toEqual(['old'])
    expect(setDone).not.toHaveBeenCalled()
    expect(st.S.active.entries[0].sets[0]).toMatchObject({ done: false, w: 60, r: 8, eat: 100 })
    expect(W.applyWidgetSet(st.S, event)).toBe(false)
  } finally { unbind?.() }
})
