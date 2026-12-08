// @vitest-environment happy-dom
// "Saved as 2 × 10, the training day shows 2 × 15" (Discord report, #275), end to end through the
// real store: beginWorkout → tick the rows → finishWorkout → edit the routine the way the routine
// editor saves it → beginWorkout again. Nothing here calls the prescription directly: the rows are
// what the workout screen would render.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { beginWorkout, finishWorkout, finishWorkoutNow } from './sheets.jsx'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { isWarmupRow, setSideField } from './lib/workout-model.js'
import { cascadeWeight } from './lib/history.js'
import * as gym from './lib/gym-auto.js'
import { switchGym } from './lib/gym-inventory.js'

const BENCH = '0025'
const clone = v => JSON.parse(JSON.stringify(v))
const S = () => useStore.getState().S
const upd = fn => act(() => useStore.getState().update(fn))
const rowsOf = rid => S().active.entries.filter(e => e.rid === rid && e.id === BENCH)
  .map(e => e.sets.filter(s => !isWarmupRow(s)).map(s => `${s.w}x${s.r}`))[0]

function install(routines, extra = {}) {
  const st = clone(DEF)
  Object.assign(st, { routines, week: { 1: ['A'] }, active: null, workouts: [], weighIn: false }, extra)
  useStore.setState({ S: st, user: null })
}

function startOn(day, rids) {
  vi.setSystemTime(new Date(day + 'T17:00:00'))
  act(() => beginWorkout(rids, null))
}

// Tick every row, optionally typing a rep count first (what the stepper would write), and finish.
function trainActive(day, typedReps) {
  vi.setSystemTime(new Date(day + 'T18:00:00'))
  upd(s => s.active.entries.forEach(e => e.sets.forEach(x => {
    if (!isWarmupRow(x) && typedReps != null) x.r = typedReps
    x.done = true
  })))
  act(() => finishWorkout())
  useUI.setState({ sheets: [] })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  localStorage.clear()
  useUI.setState({ sheets: [] })
})
afterEach(() => { vi.useRealTimers() })

describe('what you plan is what you train', () => {
  it('keeps the real deload and the accepted lighter-day count when the plan starts locked', () => {
    const day = '2026-09-07'
    install([{ id: 'A', ex: [{ id: BENCH, sets: 5, reps: 8, weight: 60, prog: 'adp' }] }], {
      deloadCycle: { extra: [day] }, wc: { hideSuggestedReps: true },
    })
    startOn(day, ['A'])
    expect(S().active.structureUnlocked).toBe(false)
    expect(S().active.entries[0].plan.kind).toBe('deloadweek')
    expect(rowsOf('A')).toEqual(['60x8', '60x8', '60x8'])
    expect(S().wc.hideSuggestedReps).toBe(true)
    upd(s => { s.active = null; s.deloadCycle = {} })
    act(() => beginWorkout(['A'], null, { lighter: 'sets' }))
    expect(S().active).toMatchObject({ structureUnlocked: false, lighter: 'sets' })
    expect(rowsOf('A')).toHaveLength(4)
  })

  it.each(['compatible', 'incompatible', 'deload'])('rejects impossible historical assistance at Start (%s)', kind => {
    const cfg = { id: '0017', sets: 3, reps: 10, repsMin: 6, weight: 0, inc: 2.5, prog: 'adp' }
    const old = { ...cfg, ...(kind === 'incompatible' ? { reps: 12, repsMin: 8 } : {}), weight: 65 }
    install([{ id: 'A', ex: [cfg] }], {
      lastFrom: 'compatible',
      workouts: [{ id: 'old', d: '2026-09-07', adpBw: 70, entries: [
        { id: cfg.id, rid: 'A', target: old, planned: { ...old, policy: 'adp', first: true }, sets: [{ w: 65, r: 7, done: true }] },
      ] }],
      bodyweight: [{ d: '2026-09-13', w: 70 }],
      ...(kind === 'deload' ? { deloadCycle: { extra: ['2026-09-14'] } } : {}),
    })
    vi.setSystemTime(new Date('2026-09-14T17:00:00'))
    act(() => beginWorkout(['A'], 62))
    expect(S().active.adpBw).toEqual({ value: 62, unit: 'kg' })
    const e = S().active.entries[0]
    expect(e.plan.weight).toBeUndefined()
    expect(e.sets.every(r => r.w === 0 && !r.adpZero)).toBe(true)
    if (kind === 'deload') expect(e).toMatchObject({ noProg: true, plan: { kind: 'deloadweek' } })
  })

  it.each([false, true])('only confirmed zero assistance can grow the next locked workout (confirmed: %s)', confirmed => {
    install([{ id: 'A', ex: [{ id: '0017', sets: 3, reps: 12, repsMin: 8, weight: 0, inc: 2.5, prog: 'adp' }] }])
    startOn('2026-09-07', ['A'])
    if (confirmed) upd(s => s.active.entries[0].sets.forEach(row => { row.adpZero = true }))
    trainActive('2026-09-07', 12)
    startOn('2026-09-14', ['A'])
    expect(S().active.structureUnlocked).toBe(false)
    expect(S().active.entries[0].sets.map(row => row.r)).toEqual(confirmed ? [8, 8, 8, 8] : [12, 12, 12])
  })

  it('a routine edited from 2 × 15 to 2 × 10 opens at 10 on the next training day', () => {
    install([{ id: 'A', name: 'Plan A', emoji: 'dumbbell', ex: [{ id: BENCH, sets: 2, reps: 15, weight: 50, mode: 'reps' }] }])
    startOn('2026-09-07', ['A'])
    expect(rowsOf('A')).toEqual(['50x15', '50x15'])
    trainActive('2026-09-07')
    expect(S().workouts[0].entries[0].target.reps).toBe(15)

    upd(s => { s.routines[0].ex[0] = { ...s.routines[0].ex[0], reps: 10 } })
    startOn('2026-09-14', ['A'])
    expect(S().active.entries[0].target.reps).toBe(10)
    expect(rowsOf('A')).toEqual(['50x10', '50x10'])
  })

  it('logging 15 once on a 2 × 10 plan does not turn every later session into 15s', () => {
    install([{ id: 'A', name: 'Plan A', emoji: 'dumbbell', ex: [{ id: BENCH, sets: 2, reps: 10, weight: 50, mode: 'reps' }] }])
    startOn('2026-09-07', ['A'])
    expect(rowsOf('A')).toEqual(['50x10', '50x10'])
    trainActive('2026-09-07', 15)
    startOn('2026-09-14', ['A'])
    expect(rowsOf('A')).toEqual(['52.5x10', '52.5x10'])
  })

  it('a routine trains its own line: Plan B on Wednesday does not move Plan A on Monday (#216)', () => {
    install([
      { id: 'A', name: 'Plan A', emoji: 'dumbbell', ex: [{ id: BENCH, sets: 2, reps: 10, weight: 60, mode: 'reps' }] },
      { id: 'B', name: 'Plan B', emoji: 'dumbbell', ex: [{ id: BENCH, sets: 2, reps: 15, weight: 40, mode: 'reps' }] },
    ])
    startOn('2026-09-07', ['A'])
    expect(rowsOf('A')).toEqual(['60x10', '60x10'])
    trainActive('2026-09-07')
    startOn('2026-09-09', ['B'])
    // B's first time: B's own plan, the light day's 40 at its 15 reps — not the heavy day's 60
    expect(rowsOf('B')).toEqual(['40x15', '40x15'])
    trainActive('2026-09-09', 12)
    startOn('2026-09-14', ['A'])
    expect(rowsOf('A')).toEqual(['62.5x10', '62.5x10'])  // A's own line, not B's miss
    trainActive('2026-09-14')
    startOn('2026-09-16', ['B'])
    expect(rowsOf('B')).toEqual(['40x15', '40x15'])      // B holds after its own miss
  })

  it('"Your last session" still carries the 15s over', () => {
    install([{ id: 'A', name: 'Plan A', emoji: 'dumbbell', ex: [{ id: BENCH, sets: 2, reps: 10, weight: 50, mode: 'reps' }] }], { startFrom: 'last' })
    startOn('2026-09-07', ['A'])
    trainActive('2026-09-07', 15)
    startOn('2026-09-14', ['A'])
    expect(rowsOf('A')).toEqual(['52.5x15', '52.5x15'])
  })
})

describe('ADP opening loads', () => {
  const slot = { id: BENCH, prog: 'adp', sets: 2, repsMin: 8, reps: 12, weight: 45, inc: 2.5 }
  const entry = () => S().active.entries[0]
  const work = () => entry().sets.filter(s => !isWarmupRow(s))
  const installGyms = (cfg, lightestB = 20) => {
    const bells = weights => ({ kg: { weights } })
    const rackB = bells([lightestB, 25, 30])
    install([{ id: 'R', ex: [{ ...slot, id: '2352', dbLoad: 'each', ...cfg }] }], {
      lastFrom: 'compatible', activeEquipId: 'B', dumbbells: rackB,
      equipProfiles: [{ id: 'A', dumbbells: bells([20, 30]) }, { id: 'B', dumbbells: rackB }],
    })
  }
  const autoGymHere = gym.autoGymHere
  const detect = equip => autoGymHere({
    mobile: true, load: async () => ({ config: { gyms: [{ id: 'place', lat: 47, lng: 8, radius: 100, equip }] } }),
    permissions: async () => ({ location: 'granted' }), locate: async () => ({ lat: 47, lng: 8 }),
  })
  const startDetecting = (day, equip) => {
    const lookup = vi.spyOn(gym, 'autoGymHere').mockImplementationOnce(() => detect(equip))
    startOn(day, ['R'])
    const arrival = lookup.mock.results[0].value
    lookup.mockRestore()
    return arrival
  }

  it.each(['zero reps', 'warm-ups only', 'deload', 'scheduled target'])('remembers the routine load but does not progress from %s', kind => {
    const day = '2026-09-07'
    install([{ id: 'R', ex: [{ ...slot, warmupSets: 1 }] }, { id: 'B', ex: [{ ...slot, weight: 60 }] }], {
      lastFrom: 'compatible',
      deloadCycle: kind === 'deload' ? { extra: [day] } : {},
      sessionTargets: kind === 'scheduled target' ? { coach: { rid: 'R', d: day, unit: 'kg', ex: [{ id: BENCH, rows: [{ w: 70, r: 6 }] }] } } : {},
    })
    startOn(day, ['R'])
    if (kind === 'deload') expect(entry().plan.kind).toBe('deloadweek')
    if (kind === 'scheduled target') expect(rowsOf('R')).toEqual(['70x6'])
    upd(s => {
      const rows = s.active.entries[0].sets
      const row = kind === 'warm-ups only' ? rows.find(isWarmupRow) : rows.find(x => !isWarmupRow(x))
      row.done = true
      if (kind === 'zero reps') row.r = 0
    })
    act(() => finishWorkoutNow())
    expect(S().workouts[0].entries[0].planned.weight).toBe(45)

    startOn('2026-09-14', ['R'])
    expect(entry().plan).toMatchObject({ kind: 'first', weight: 45 })
    upd(s => { s.active = null })
    startOn('2026-09-15', ['B'])
    upd(s => s.active.entries[0].sets.forEach(row => { row.w = 80 }))
    trainActive('2026-09-15', 12)
    const history = clone(S().workouts)
    upd(s => { s.routines[0].ex[0].weight = 60 })
    startOn('2026-09-16', ['R'])
    expect(entry().plan).toMatchObject({ kind: 'first', weight: 60 })
    expect(rowsOf('R')).toEqual(['60x12', '60x12'])
    upd(s => { s.active = null; s.routines[0].ex[0].weight = 45 })
    startOn('2026-09-16', ['R'])
    expect(rowsOf('R')).toEqual(['82.5x12', '82.5x12'])
    expect(S().workouts).toEqual(history)
  })

  it('rounds an explicit first ADP load to the plates at the detected gym', async () => {
    const platesA = { kg: { 2.5: 1 } }, platesB = { kg: { 5: 1 } }
    install([{ id: 'R', ex: [{ ...slot, weight: 25 }] }], {
      lastFrom: 'compatible', activeEquipId: 'A', barWeights: { [BENCH]: 20 }, plates: platesA,
      equipProfiles: [{ id: 'A', plates: platesA }, { id: 'B', plates: platesB }],
    })
    const arrival = startDetecting('2026-09-07', 'B')
    expect(entry().plan).toMatchObject({ kind: 'first', weight: 25 })
    expect(work().map(s => s.w)).toEqual([25, 25])
    expect(await arrival).toBe(true)
    expect(work().map(s => s.w)).toEqual([20, 20])
    expect(entry().planned.weight).toBe(25)
  })

  it.each([20, 15])('uses the detected gym for an ADP hold after Start, preserving drafts and row identity (lightest bell %i)', async lightestB => {
    installGyms({ weight: 25, warmupSets: 1 }, lightestB)
    startOn('2026-09-07', ['R'])
    trainActive('2026-09-07', 10)
    const history = clone(S().workouts)
    startOn('2026-09-14', ['R'])
    expect(work().map(s => s.w)).toEqual([25, 25])
    upd(s => { s.active = null; switchGym(s, 'A') })
    const arrival = startDetecting('2026-09-14', 'B')
    expect(work().map(s => s.w)).toEqual([20, 20])
    const { id, start } = S().active
    const sids = entry().sets.map(s => s.sid)
    expect(await arrival).toBe(true)
    expect(work().map(s => s.w)).toEqual([25, 25])
    expect(entry().plan).toMatchObject({ kind: 'hold', weight: 25 })
    expect(entry().target.weight).toBe(25)

    upd(s => {
      const [warmup, first, second] = s.active.entries[0].sets
      Object.assign(warmup, { w: 12, edited: true })
      Object.assign(first, { r: 0, repEntered: { set: true } })
      Object.assign(second, { w: 27, weightOrigin: 'manual' })
    })
    const timer = { left: 30, total: 60, paused: true, forIdx: 0 }
    useUI.setState({ timer })
    expect(await detect('A')).toBe(true)
    expect(entry().sets[0]).toMatchObject({ w: 12, edited: true })
    expect(work()).toMatchObject([{ w: 20, r: 0, repEntered: { set: true } }, { w: 27, weightOrigin: 'manual' }])
    expect(entry().sets.map(s => s.sid)).toEqual(sids)
    expect(S().active).toMatchObject({ id, start, gym: { id: 'A' } })
    expect(useUI.getState().timer).toEqual(timer)
    useUI.setState({ timer: null })
    upd(s => { s.active.entries[0].sets[1].done = true })
    expect(await detect('B')).toBe(false)
    expect(work()[0]).toMatchObject({ w: 20, r: 0, done: true })
    expect(S().workouts).toEqual(history)
  })

  it('keeps a manual limb load and its cascade when there was no opening weight to replan', async () => {
    installGyms({ side: true, weight: 0 })
    startOn('2026-09-07', ['R'])
    upd(s => {
      const e = s.active.entries[0]
      e.sets[0] = setSideField(e.sets[0], 'L', 'w', 27)
      e.sets[0].sides.L.weightOrigin = 'manual'
      e.sets = cascadeWeight(e.sets, 0, 27, 'L')
    })
    expect(await detect('A')).toBe(true)
    expect(work().map(row => [row.sides.L.w, row.sides.R.w])).toEqual([[27, 0], [27, 0]])
    upd(s => { s.active.entries[0].sets[0] = setSideField(s.active.entries[0].sets[0], 'L', 'done', true) })
    expect(await detect('B')).toBe(false)
    expect(work()[0].sides.L).toMatchObject({ done: true, w: 27 })
  })
})
