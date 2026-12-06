import { describe, it, expect } from 'vitest'
import { finishCompare, trendOf, holdTrendOf } from './finish-compare.js'
import { buildCombinedEntries } from './session-merge.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { syncSideAggregate } from './workout-model.js'

const set = (w, r, extra = {}) => ({ w, r, done: true, ...extra })
const routine = { id: 'r1', name: 'A', prog: 'linear', ex: [{ id: 'bench', sets: 3, reps: 5, weight: 60, mode: 'reps' }] }
const workout = (id, d, sets, more = {}) => ({ id, d, start: Date.parse(d + 'T10:00:00'), end: Date.parse(d + 'T11:00:00'),
  entries: [{ id: 'bench', rid: 'r1', target: { ...routine.ex[0] }, sets }], ...more })

describe('last time and next time on the finish summary (#324)', () => {
  it('compares by the heaviest set, then by reps', () => {
    expect(trendOf([set(62.5, 5)], [set(60, 6)])).toBe(1)
    expect(trendOf([set(60, 5), set(60, 5)], [set(60, 5), set(60, 6)])).toBe(-1)
    expect(trendOf([set(60, 5)], [set(60, 5)])).toBe(0)
    expect(trendOf([set(60, 5)], null)).toBeNull()
  })
  it('finds the previous session of the exercise and leaves warm-ups out', () => {
    const prev = workout('w1', '2026-10-01', [set(20, 5, { phase: 'warmup' }), set(60, 5), set(60, 5), set(60, 4)])
    const now = workout('w2', '2026-10-03', [set(60, 5), set(60, 5), set(60, 5)])
    const st = { unit: 'kg', routines: [routine], workouts: [prev, now], exWeights: {} }
    const [row] = finishCompare(st, now)
    expect(row.last).toEqual([{ w: 60, r: 5 }, { w: 60, r: 5 }, { w: 60, r: 4 }])
    expect(row.trend).toBe(1)
    expect(row.next).toBeTruthy()
    expect(row.next.w).toBeGreaterThanOrEqual(60)
  })
  it('predicts the next combined workout using the whole-session planned position', () => {
    const a = { id: 'A', ex: [{ id: '0031', sets: 1, reps: 10, weight: 20 }] }
    const b = { id: 'B', ex: [{ id: '0025', sets: 3, reps: 12, repsMin: 8, weight: 45, prog: 'adp' }] }
    const S = { unit: 'kg', routines: [a, b], workouts: [], exWeights: {}, lastFrom: 'compatible', startFrom: 'plan' }
    const entries = buildCombinedEntries(S, ['A', 'B']).entries.map(e => ({
      ...e, sets: e.sets.map(s => ({ ...s, done: true, r: 12 }))
    }))
    const now = buildCompletedWorkout({ id: 'w1', d: '2026-10-03', start: 1, routineIds: ['A', 'B'], entries }, { end: 2 })
    S.workouts.push(now)
    expect(now.entries[1].planned.first).toBe(false)
    const next = buildCombinedEntries(S, ['A', 'B']).entries[1]
    expect(next.target).toMatchObject({ weight: 47.5, reps: 12 })
    expect(finishCompare(S, now).find(r => r.id === '0025').next).toMatchObject({ w: next.target.weight, r: next.target.reps })
  })
  it.each([8, 6])('predicts the later bench slot when the first (%i reps) was skipped in a combined workout', firstReps => {
    const bench = { id: '0025', mode: 'reps', sets: 1, reps: 8, weight: 50, inc: 2.5, prog: 'adp' }
    const a = { id: 'A', ex: [{ ...bench, reps: firstReps, weight: 75 }, bench] }
    const c = { id: 'C', ex: [{ id: '0031', mode: 'reps', sets: 1, reps: 8, weight: 20, prog: 'off' }] }
    const S = { unit: 'kg', routines: [a, c], workouts: [], exWeights: {}, lastFrom: 'compatible' }
    const finish = (d, slot, weight) => {
      const { entries, routineIds } = buildCombinedEntries(S, ['A', 'C'])
      Object.assign(entries[slot].sets[0], set(weight, entries[slot].planned.reps))
      const start = Date.parse(d + 'T12:00:00Z')
      const w = buildCompletedWorkout({ id: d, d, start, routineIds, entries }, { end: start + 60000 })
      S.workouts.push(w)
      return w
    }
    finish('2026-12-01', 0, 80)
    const now = finish('2026-12-02', 1, 50)
    expect(now.entries).toMatchObject([{ id: bench.id, rid: 'A', planned: { first: false } }])
    expect(buildCombinedEntries(S, now.routineIds).entries.map(e => e.sets[0].w)).toEqual([82.5, 52.5, 20])
    expect(finishCompare(S, now)).toEqual([{
      id: bench.id, today: [{ w: 50, r: 8 }], last: [{ w: 80, r: firstReps }], trend: -1,
      next: { w: 52.5, r: 8, sets: 1, kind: 'up' },
    }])
  })
  it('predicts the current routine order without rewriting the saved position', () => {
    const cfg = { id: '0025', sets: 1, reps: 5, weight: 45, prog: 'adp' }
    const a = { id: 'A', ex: [{ id: '0031', sets: 1, reps: 10, weight: 20 }, cfg] }
    const S = { unit: 'kg', routines: [a], workouts: [], exWeights: {}, lastFrom: 'compatible' }
    const save = (id, first, weight) => ({ id, d: '2026-10-0' + (id === 'old' ? '1' : '3'), routineIds: ['A'], entries: [{
      id: cfg.id, rid: 'A', target: { ...cfg, weight }, planned: { sets: 1, reps: 5, weight: 45, first, policy: 'adp' }, sets: [set(weight, 5)]
    }] })
    const now = save('now', false, 72.5)
    S.workouts = [save('old', true, 90), now]
    a.ex.reverse()
    const next = buildCombinedEntries(S, ['A']).entries[0]
    expect(next.sets[0].w).toBe(92.5)
    expect(finishCompare(S, now)[0].next).toMatchObject({ w: 92.5, r: 5 })
    expect(now.entries[0].planned.first).toBe(false)
  })

  it('does not invent a compatible position for a legacy combined workout', () => {
    const a = { id: 'A', ex: [{ id: '0031', sets: 1, reps: 5, weight: 60, prog: 'linear' }] }
    const b = { id: 'B', ex: [{ id: '0025', sets: 1, reps: 5, weight: 45, prog: 'adp' }] }
    const old = { id: 'old', d: '2026-10-01', start: 1, entries: [{
      id: '0025', rid: 'B', target: { ...b.ex[0], weight: 100 },
      planned: { sets: 1, reps: 5, weight: 45, policy: 'adp', first: true }, sets: [set(100, 5)]
    }] }
    const now = { id: 'now', d: '2026-10-03', start: 2, entries: [
      { id: '0031', rid: 'A', target: a.ex[0], sets: [set(60, 5)] },
      { id: '0025', rid: 'B', target: b.ex[0], sets: [set(45, 5)] }
    ] }
    const S = { unit: 'kg', routines: [a, b], workouts: [old, now], exWeights: {}, lastFrom: 'compatible' }
    expect(buildCombinedEntries(S, ['A', 'B']).entries[1].sets[0].w).toBe(45)
    const row = finishCompare(S, now).find(r => r.id === '0025')
    expect(row.today).toEqual([{ w: 45, r: 5 }])
    expect(row.next).toBeNull()
    expect(finishCompare({ ...S, lastFrom: 'routine' }, now).find(r => r.id === '0025').next).not.toBeNull()
  })
  it('a first time has no last, and a workout out of progression has no next', () => {
    const now = workout('w1', '2026-10-03', [set(60, 5)], { noProg: true })
    const [row] = finishCompare({ unit: 'kg', routines: [routine], workouts: [now] }, now)
    expect(row.last).toBeNull()
    expect(row.trend).toBeNull()
    expect(row.next).toBeNull()
  })
  it.each([
    { leftReps: 10, rightWeight: 25, planWeight: 0, opening: [0, 0], hint: null },
    { leftReps: 10, rightWeight: 25, opening: [20, 20], hint: { w: 20, r: 24, sets: 2, kind: 'down' } },
    { leftReps: 12, rightWeight: 20, opening: [22.5, 22.5], hint: { w: 22.5, r: 24, sets: 2, kind: 'up' } },
  ])('shows the known next load or leaves it for manual entry ($opening)', ({ leftReps, rightWeight, planWeight = 20, opening, hint }) => {
    const cfg = { id: '0007', mode: 'reps', sets: 2, reps: 24, repsMin: 16, weight: planWeight, inc: 2.5, prog: 'adp', side: true }
    const S = { unit: 'kg', routines: [{ id: 'side', ex: [cfg] }], workouts: [], exWeights: {}, lastFrom: 'routine' }
    const { entries, routineIds } = buildCombinedEntries(S, ['side'])
    entries[0].sets[0] = syncSideAggregate({ ...entries[0].sets[0], sides: {
      L: set(20, leftReps, { rir: 2 }), R: set(rightWeight, 12, { rir: 2 }),
    } })
    const start = Date.UTC(2026, 11, 1, 12)
    const now = buildCompletedWorkout({ id: 's', d: '2026-12-01', start, routineIds, entries }, { end: start + 60000 })
    S.workouts.push(now)
    const before = structuredClone(S)
    const { L, R } = buildCombinedEntries(S, routineIds).entries[0].sets[0].sides
    expect([L.w, R.w]).toEqual(opening)
    expect(finishCompare(S, now)[0].next).toEqual(hint)
    expect(S).toEqual(before)
  })
  it.each([
    ['0017', [30, 25], 14, {}, 25, 'up'],
    ['0017', [30, 35], 6, {}, 35, 'down'],
    ['0017', [0], 10, { adpZero: true }, 0, 'up'],
    ['0841', [0], 10, { adpZero: true }, 0, 'hold'],
    ['0841', [0], 10, {}, null, null],
  ])('reports the resistance change and known load for %s at %j × %i (%j)', (id, weights, reps, proof, next, kind) => {
    const cfg = { id, prog: 'adp', sets: weights.length, reps: 12, repsMin: 8, weight: weights[0], inc: 5 }
    const r = { id: 'R', ex: [cfg] }
    const S = { unit: 'kg', lastFrom: 'compatible', routines: [r], workouts: [] }
    const { entries, routineIds } = buildCombinedEntries(S, [r.id])
    entries[0].sets = weights.map(w => set(w, reps, proof))
    if (id === '0017' && weights[0] === 0) entries[0].target.reps = 10
    const now = buildCompletedWorkout({ id: 'w', d: '2026-12-01', start: 1, routineIds, adpBw: 80, entries }, { end: 2 })
    S.workouts.push(now)
    const opened = buildCombinedEntries(S, routineIds).entries[0]
    expect(opened.plan.weight ?? null).toBe(next)
    if (next === 0) expect(opened.sets[0].adpZero).toBe(true)
    const hint = finishCompare(S, now)[0].next
    if (next == null) expect(hint).toBeNull()
    else expect(hint).toMatchObject({ w: next, kind })
  })
  // TestFlight 11-04: "Next time: 0 kg · a bit lighter" under every lift with pyramid sets and
  // auto-progression off. The target's weight (0 on a pyramid) was read as the next weight.
  it('pyramid sets: the heaviest set Start will build, never 0 kg lighter', () => {
    const cfg = { id: 'bench', sets: 4, reps: 10, weight: 0, mode: 'reps', pyramid: [12, 10, 8, 6] }
    const pyr = { id: 'r1', name: 'A', ex: [cfg] }
    const now = workout('w2', '2026-10-03', [set(40, 12), set(45, 10), set(50, 8), set(55, 6)])
    now.entries[0].target = { ...cfg }
    const [row] = finishCompare({ unit: 'kg', routines: [pyr], workouts: [now], exWeights: {} }, now)
    expect(row.next).toMatchObject({ w: 55, r: 6, kind: 'hold' })
  })
  it('progression off: the same again, not lighter', () => {
    const off = { id: 'r1', name: 'A', prog: 'off', ex: [{ id: 'bench', sets: 3, reps: 5, weight: 0, mode: 'reps' }] }
    const now = workout('w2', '2026-10-03', [set(60, 5), set(60, 5)])
    now.entries[0].target = { ...off.ex[0] }
    const [row] = finishCompare({ unit: 'kg', routines: [off], workouts: [now], exWeights: {} }, now)
    expect(row.next?.kind).not.toBe('down')
    expect(row.next?.w).not.toBe(0)
    if (row.next) expect(row.next).toMatchObject({ w: 60, kind: 'hold' })
  })
})

// Night QA 146: "Next time: 0 kg × 13 · same again" under a band curl and a dip.
describe('next time for lifts with no weight', () => {
  const BANDS = [{ id: 'r', name: 'Red', color: '#eb5757' }, { id: 'g', name: 'Green', color: '#27ae60' }]
  it('a dip that gets one rep more: no 0 kg, and it is a step up', () => {
    const cfg = { id: '0251', sets: 2, reps: 6, weight: 0, mode: 'reps' }
    const r = { id: 'r1', name: 'A', ex: [cfg] }
    const now = { id: 'w1', d: '2026-10-03', start: 1, end: 2, entries: [{ id: '0251', rid: 'r1', target: { ...cfg }, sets: [set(0, 6), set(0, 6)] }] }
    const [row] = finishCompare({ unit: 'kg', routines: [r], workouts: [now], exWeights: {} }, now)
    expect(row.next.w).toBeNull()
    if (row.next.r > 6) expect(row.next.kind).toBe('up')
  })
  it('a band curl that climbs a band names the band and calls it a step up', () => {
    const cfg = { id: '0005', sets: 2, reps: 12, weight: 0, mode: 'reps', bands: ['r'] }
    const r = { id: 'r1', name: 'A', ex: [cfg] }
    const now = { id: 'w1', d: '2026-10-03', start: 1, end: 2, entries: [{ id: '0005', rid: 'r1', target: { ...cfg }, sets: [set(0, 12, { bands: ['r'] }), set(0, 12, { bands: ['r'] })] }] }
    const [row] = finishCompare({ unit: 'kg', bands: BANDS, routines: [r], workouts: [now], exWeights: {} }, now)
    expect(row.next).toMatchObject({ w: null, r: 12, bands: ['g'], kind: 'up' })
  })
})

// P2 (1.4.5 UX round): a plank appeared nowhere in the summary. Holds are rows like lifts.
describe('timed holds on the finish summary', () => {
  const hold = (sec, extra = {}) => ({ sec, w: 0, done: true, ...extra })
  const plankCfg = { id: 'plank-x', sets: 3, sec: 45, weight: 0, mode: 'time', bodyweight: true }
  const core = { id: 'r2', name: 'Core', prog: 'time', ex: [plankCfg] }
  const session = (id, d, sets, more = {}) => ({ id, d, start: Date.parse(d + 'T10:00:00'), end: Date.parse(d + 'T10:20:00'),
    entries: [{ id: 'plank-x', rid: 'r2', target: { ...plankCfg }, sets }], ...more })

  it('a hold gets a row: today, last time, the arrow by time held, and what Start opens at next', () => {
    const prev = session('h1', '2026-10-01', [hold(45), hold(45), hold(40)])
    const now = session('h2', '2026-10-03', [hold(20, { phase: 'warmup' }), hold(45), hold(45), hold(45), { sec: 45, w: 0 }])
    const st = { unit: 'kg', routines: [core], workouts: [prev, now], exWeights: {} }
    const [row] = finishCompare(st, now)
    expect(row.id).toBe('plank-x')
    expect(row.today).toEqual([])
    expect(row.holds).toEqual([{ sec: 45, w: 0 }, { sec: 45, w: 0 }, { sec: 45, w: 0 }])
    expect(row.lastHolds).toEqual([{ sec: 45, w: 0 }, { sec: 45, w: 0 }, { sec: 40, w: 0 }])
    expect(row.trend).toBe(1)
    // every set held in full, "Add time" on: the target goes up, and the summary says so
    expect(row.nextHold.sec).toBeGreaterThan(45)
    expect(row.nextHold.kind).toBe('up')
    expect(row.nextHold.w).toBeNull()
    expect(row.next).toBeNull()
  })
  it('came up short: the same hold again; no routine or no progression: no promise', () => {
    const now = session('h2', '2026-10-03', [hold(45), hold(30), hold(25)])
    const [row] = finishCompare({ unit: 'kg', routines: [core], workouts: [now], exWeights: {} }, now)
    expect(row.trend).toBeNull()
    expect(row.lastHolds).toBeNull()
    expect(row.nextHold).toMatchObject({ sec: 45, kind: 'hold' })
    const free = { ...now, entries: [{ ...now.entries[0], rid: undefined }] }
    expect(finishCompare({ unit: 'kg', routines: [core], workouts: [free] }, free)[0].nextHold).toBeNull()
    const off = { ...now, noProg: true }
    expect(finishCompare({ unit: 'kg', routines: [core], workouts: [off] }, off)[0].nextHold).toBeNull()
  })
  it('a per-side hold keeps its sides, and added weight decides the arrow first', () => {
    const cfg = { ...plankCfg, side: true, sets: 1 }
    const r = { ...core, ex: [cfg] }
    const mk = (id, d, sets) => ({ ...session(id, d, sets), entries: [{ id: 'plank-x', rid: 'r2', target: cfg, sets }] })
    const prev = mk('s1', '2026-10-01', [hold(30, { side: 'L', w: 5 }), hold(30, { side: 'R', w: 5 })])
    const now = mk('s2', '2026-10-03', [hold(30, { side: 'L', w: 10 }), hold(20, { side: 'R', w: 10 })])
    const [row] = finishCompare({ unit: 'kg', routines: [r], workouts: [prev, now], exWeights: {} }, now)
    expect(row.holds).toEqual([{ sec: 30, w: 10, side: 'L' }, { sec: 20, w: 10, side: 'R' }])
    expect(row.trend).toBe(1)
    expect(holdTrendOf([{ sec: 30, w: 0 }], [{ sec: 45, w: 0 }])).toBe(-1)
    expect(holdTrendOf([{ sec: 30, w: 0 }], [{ sec: 30, w: 0 }])).toBe(0)
    expect(row.nextHold?.side).toBe(true)
  })
  it('reps and holds in one exercise share one row, and cardio still stays out', () => {
    const sets = [{ w: 0, r: 10, done: true }, { w: 0, r: 8, done: true }, hold(45), hold(40)]
    const now = { ...session('m1', '2026-10-03', sets), entries: [
      { id: 'plank-x', target: { id: 'plank-x', sets: 4, reps: 10, weight: 0, mode: 'reps' }, sets },
      { id: 'run-x', target: { mode: 'cardio', min: 20, speed: 8 }, sets: [{ min: 20, speed: 8, done: true }] },
    ] }
    const rows = finishCompare({ unit: 'kg', routines: [], workouts: [now] }, now)
    expect(rows).toHaveLength(1)
    expect(rows[0].today).toEqual([{ w: 0, r: 10 }, { w: 0, r: 8 }])
    expect(rows[0].holds).toEqual([{ sec: 45, w: 0 }, { sec: 40, w: 0 }])
  })
  it('a lift row is exactly what it was: no hold fields on it', () => {
    const now = workout('w1', '2026-10-03', [set(60, 5)])
    const [row] = finishCompare({ unit: 'kg', routines: [routine], workouts: [now], exWeights: {} }, now)
    expect(Object.keys(row).sort()).toEqual(['id', 'last', 'next', 'today', 'trend'])
  })
})
