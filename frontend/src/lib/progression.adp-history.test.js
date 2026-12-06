import { describe, it, expect } from 'vitest'
import { nextAdpPrescription, applyPrescription, nextPrescription, sessionsFor, lastEntryForPlan, POLICIES, POLICIES_FOR } from './progression.js'
import { EXDB, isAssisted } from './exercises.js'
import { storedWeight, viewRow } from './ex-unit.js'
import { makeSideSet } from './workout-model.js'
import { buildPlannedEntry, buildSessionEntries } from './session-start.js'
import { buildCompletedWorkout } from './finish-workout.js'

// An ordinary externally loaded lift: the ADP formula's primary scope.
const LIFT = EXDB.find(e => e.eq === 'barbell' && !isAssisted(e.id)).id
const BELL = EXDB.find(e => e.eq === 'dumbbell' && !isAssisted(e.id) && !/\b(one|single)[- ]?(arm|hand)\b/i.test(e.n)).id
const CABLE = EXDB.find(e => e.eq === 'cable' && !isAssisted(e.id)).id

const GOAL = { rirMin: 0, rirMax: 2 }
const adp = (patch = {}) => ({ id: LIFT, prog: 'adp', sets: 3, reps: 12, repsMin: 8, weight: 50, ...patch })
const plan = (patch = {}) => ({ policy: 'adp', sets: 3, reps: 12, repsMin: 8, weight: 50, adpGoal: GOAL, ...patch })
const target = (patch = {}) => ({ sets: 3, reps: 12, repsMin: 8, weight: 50, ...patch })
const row = (w, r, patch = {}) => ({ w, r, done: true, rir: 2, ...patch })

function entry(rows, { planned = plan(), target: t = target(), id = LIFT, rid, noProg } = {}) {
  return { id, target: t, planned, sets: rows, ...(rid ? { rid } : {}), ...(noProg ? { noProg: true } : {}) }
}
function workout(d, entries, patch = {}) {
  return { d, entries, ...patch }
}
function state(workouts, patch = {}) {
  return { unit: 'kg', targetRirEnabled: true, workouts, ...patch }
}
const routine = (id, patch = {}) => ({ id, ex: [adp(patch)] })

describe('ADP next-exposure history identity', () => {
  it('T23/T24: carries the first-set result once and does not compound an unevaluated history', () => {
    const S = state([workout('2026-01-01', [entry([row(50, 14)])])])
    const before = structuredClone(S)
    expect(nextAdpPrescription(S, adp(), null)).toMatchObject({ policy: 'adp', kind: 'up', weight: 55 })
    expect(nextAdpPrescription(S, adp(), null).weight).toBe(55)
    expect(S).toEqual(before)

    const low = state([workout('2026-01-01', [entry([row(50, 6)])])])
    expect(nextAdpPrescription(low, adp(), null).weight).toBe(45)
    expect(nextAdpPrescription(low, adp(), null).weight).toBe(45)
  })

  it('T25/T26: one planned set and a partial exposure still prescribe from their first completed set', () => {
    const one = state([workout('2026-01-01', [entry([row(50, 14)], { planned: plan({ sets: 1 }), target: target({ sets: 1 }) })])])
    expect(nextAdpPrescription(one, adp({ sets: 1 }), null).weight).toBe(55)
    expect(one.workouts[0].entries[0].sets).toHaveLength(1)

    const partial = state([workout('2026-01-01', [entry([row(50, 12)])])])
    expect(nextAdpPrescription(partial, adp(), null).weight).toBe(52.5)
    expect(partial.workouts[0].entries[0].sets).toHaveLength(1)
  })

  it('T27: warm-ups, excluded entries and discarded sessions do not advance the valid baseline', () => {
    const prior = workout('2026-01-01', [entry([row(50, 12)])])
    const warm = workout('2026-01-02', [entry([{ w: 25, r: 10, done: true, warmup: true }])])
    expect(nextAdpPrescription(state([prior, warm]), adp(), null).weight).toBe(52.5)
    const excluded = workout('2026-01-02', [entry([row(60, 12)], { noProg: true })])
    expect(nextAdpPrescription(state([prior, excluded]), adp(), null).weight).toBe(52.5)
    expect(nextAdpPrescription(state([prior]), adp(), null).weight).toBe(52.5)
  })

  it('T28: zero or invalid first-set facts produce no automatic correction', () => {
    const prior = workout('2026-01-01', [entry([row(50, 12)])])
    const zero = workout('2026-01-02', [entry([row(0, 0)])])
    expect(nextAdpPrescription(state([prior, zero]), adp(), null).weight).toBe(52.5)
    const bad = workout('2026-01-02', [entry([row(null, 12)])])
    expect(nextAdpPrescription(state([prior, bad]), adp(), null).weight).toBe(52.5)
    expect(nextAdpPrescription(state([zero]), adp(), null).weight).toBe(50)
  })

  it('T29: a first exposure uses the plan load, or asks for manual input', () => {
    expect(nextAdpPrescription(state([]), adp({ weight: 50 }), null)).toMatchObject({ kind: 'first', weight: 50 })
    expect(nextAdpPrescription(state([]), adp({ weight: 0 }), null)).toBeNull()
  })

  it.each([Infinity, -Infinity, NaN, -5])('rejects an invalid configured starting load (%s)', weight => {
    expect(nextAdpPrescription(state([]), adp({ weight }), null)).toBeNull()
    const S = state([workout('2026-01-01', [entry([row(50, 12)])])])
    const prescription = nextAdpPrescription(S, adp({ weight }), null)
    expect(Number.isFinite(prescription?.weight)).toBe(true)
    expect(prescription.weight).toBeGreaterThan(0)
  })

  it.each([Infinity, -Infinity, NaN, -5])('opens an invalid ADP starting load for manual entry (%s)', weight => {
    const cfg = adp({ weight })
    const built = buildPlannedEntry(state([]), cfg, null)
    expect(built.target.weight).toBe(0)
    expect(built.planned.weight).toBe(0)
    expect(built.sets.every(row => row.w === 0 && row.done === false && !row.adpZero)).toBe(true)
    expect(cfg.weight).toBe(weight)
  })

  it('T30: switching strategy starts from the actual load or an explicit new load, never an old ADP raise', () => {
    const oldAdp = workout('2026-01-01', [entry([row(50, 12)])])
    const linear = workout('2026-01-02', [entry([row(60, 5)], {
      planned: { policy: 'linear', sets: 3, reps: 5, weight: 60 },
      target: target({ sets: 3, reps: 5, weight: 60 }),
    })])
    const S = state([oldAdp, linear])
    expect(nextAdpPrescription(S, adp({ weight: 60 }), null).weight).toBe(60)
    expect(nextAdpPrescription(S, adp({ weight: 65 }), null).weight).toBe(65)
  })
})

describe('ADP scoped history identity', () => {
  it('T39: routine targets keep distinct lines, and a gym split reads only its own loads', () => {
    const a = adp({ reps: 12, repsMin: 8 })
    const b = adp({ reps: 15, repsMin: 10, weight: 40 })
    const wa = workout('2026-01-01', [entry([row(50, 12)], { rid: 'A', planned: plan(), target: target() })], { routineIds: ['A'] })
    const wb = workout('2026-01-02', [entry([row(40, 15)], {
      rid: 'B', planned: plan({ reps: 15, repsMin: 10, weight: 40 }), target: target({ reps: 15, repsMin: 10, weight: 40 }),
    })], { routineIds: ['B'] })
    const S = state([wa, wb])
    expect(nextAdpPrescription(S, a, routine('A')).weight).toBe(52.5)
    expect(nextAdpPrescription(S, b, routine('B', { reps: 15, repsMin: 10, weight: 40 })).weight).toBe(42.5)

    const gymA = workout('2026-01-01', [entry([row(50, 12)])], { gym: { id: 'gym-a', name: 'A' } })
    const gymB = workout('2026-01-02', [entry([row(40, 12)], { planned: plan({ weight: 40 }), target: target({ weight: 40 }) })], { gym: { id: 'gym-b', name: 'B' } })
    const split = state([gymA, gymB], { exGym: { [LIFT]: { split: true, brands: {} } }, activeEquipId: 'gym-a' })
    expect(nextAdpPrescription(split, adp(), null).weight).toBe(52.5)
    split.activeEquipId = 'gym-b'
    expect(nextAdpPrescription(split, adp({ weight: 40 }), null).weight).toBe(42.5)
  })

  it('T39/AR-11: a scope change starts from the allowed actual load, both ways, without blocking an unchanged scope', () => {
    const cfg = adp()
    const rout = { id: 'R', ex: [cfg] }
    const base = { unit: 'kg', targetRirEnabled: true, lastFrom: 'routine', workouts: [], routines: [rout] }
    const complete = (st, id) => {
      const built = buildSessionEntries(st, rout)[0]
      built.sets[0] = { ...built.sets[0], done: true, r: 12, rir: 2 }
      return buildCompletedWorkout({ id, d: '2026-12-01', start: 1000, routineIds: ['R'], entries: [built] })
    }
    const routine = complete(base, 'routine-1')
    expect(routine.entries[0].planned.adpScope).toBe('routine')
    expect(buildSessionEntries({ ...base, workouts: [routine] }, rout)[0].sets[0].w).toBe(52.5)
    const any = complete({ ...base, lastFrom: 'any', workouts: [routine] }, 'any-1')
    expect(any.entries[0].planned.adpScope).toBe('any')
    expect(any.entries[0].sets[0].w).toBe(50)
    const afterAny = { ...base, lastFrom: 'any', workouts: [routine, any] }
    expect(buildSessionEntries(afterAny, rout)[0].sets[0].w).toBe(52.5)
    expect(buildSessionEntries({ ...afterAny, lastFrom: 'routine' }, rout)[0].sets[0].w).toBe(50)
    const explicit = { ...afterAny, routines: [{ id: 'R', ex: [adp({ weight: 65 })] }] }
    expect(buildSessionEntries(explicit, explicit.routines[0])[0].sets[0].w).toBe(65)
  })

  it('keeps Compatible scope identity through the native builder and advances only after the first exposure', () => {
    const rout = { id: 'R', ex: [adp()] }
    const base = { unit: 'kg', targetRirEnabled: true, lastFrom: 'any', workouts: [], routines: [rout] }
    const complete = (st, id) => {
      const built = buildSessionEntries(st, rout)[0]
      built.sets[0] = { ...built.sets[0], done: true, r: 12, rir: 2 }
      return buildCompletedWorkout({ id, d: '2026-12-01', start: 1000, routineIds: ['R'], entries: [built] })
    }
    const any = complete(base, 'any-1')
    const first = complete({ ...base, lastFrom: 'compatible', workouts: [any] }, 'compatible-1')
    expect(first.entries[0].planned.adpScope).toBe('compatible')
    expect(first.entries[0].sets[0].w).toBe(50)
    const after = { ...base, lastFrom: 'compatible', workouts: [any, first] }
    expect(buildSessionEntries(after, rout)[0].sets[0].w).toBe(52.5)
    expect(buildSessionEntries({ ...after, lastFrom: 'any' }, rout)[0].sets[0].w).toBe(50)
    expect(buildSessionEntries({ ...after, workouts: [first] }, { ...rout, ex: [adp({ reps: 15, repsMin: 10, weight: 0 })] })[0].plan.weight).toBeUndefined()
  })

  it('T40: a set-count edit continues, a target edit resets, and an explicit new load wins', () => {
    const old = workout('2026-01-01', [entry([row(50, 12)])])
    const S = state([old])
    expect(nextAdpPrescription(S, adp({ sets: 5 }), null).weight).toBe(52.5)
    expect(nextAdpPrescription(S, adp({ reps: 15, repsMin: 10 }), null).weight).toBe(50)
    expect(nextAdpPrescription(S, adp({ reps: 15, repsMin: 10, weight: 65 }), null).weight).toBe(65)
    expect(nextAdpPrescription(S, adp({ rirMin: 1, rirMax: 4 }), null).weight).toBe(50)
  })

  it('T44: computes in the pinned exercise unit and reads dumbbell meaning natively', () => {
    const pin = { [LIFT]: { unit: 'lb' } }
    const S = state([], { exUnit: pin })
    const stored = storedWeight(S, LIFT, 100)
    S.workouts = [workout('2026-01-01', [entry([row(stored, 12)], {
      planned: plan({ weight: stored }), target: target({ weight: stored }),
    })])]
    const p = nextAdpPrescription(S, adp({ weight: stored }), null)
    expect(p.weight).toBe(105)
    expect(viewRow(S, LIFT, { w: storedWeight(S, LIFT, p.weight) }).w).toBe(105)
    expect(S.workouts[0].entries[0].sets[0].w).toBe(stored)

    const bells = { unit: 'kg', targetRirEnabled: true, workouts: [workout('2026-01-01', [entry([row(40, 12)], {
      id: BELL,
      planned: plan({ weight: 40 }),
      target: target({ weight: 40, dbLoad: 'total' }),
    })])] }
    const perBell = { ...adp({ id: BELL, weight: 20 }), dbLoad: 'each' }
    expect(nextAdpPrescription(bells, perBell, null).weight).toBe(22.5)
    expect(bells.workouts[0].entries[0].sets[0].w).toBe(40)
  })
})

describe('ADP effort and equipment identity', () => {
  const old = (goal, patch = {}) => state([workout('2026-01-01', [entry([row(50, 12)], { planned: plan({ ...patch, adpGoal: goal }) })])])

  it.each([[1.25, 14, 32.25], [1.25, 6, 27.25], [2.5, 14, 32.25]])(
    'keeps the %s kg steps relative to the actual 29.75 × %s', (inc, reps, expected) => {
      const S = state([workout('2026-01-01', [entry([row(29.75, reps)])])])
      const built = buildPlannedEntry(S, adp({ inc }), null)
      expect(built.sets.map(r => r.w)).toEqual([expected, expected, expected])
    })

  it('T65: implicit and explicit 0–2 match; another target, mode or an unknown history does not', () => {
    expect(nextAdpPrescription(old({ rirMin: 0, rirMax: 2 }), adp(), null).weight).toBe(52.5)
    expect(nextAdpPrescription(old({ rirMin: 0, rirMax: 2 }), adp({ rirMin: 0, rirMax: 2 }), null).weight).toBe(52.5)
    expect(nextAdpPrescription(old({ rirMin: 1, rirMax: 4 }), adp(), null).weight).toBe(50)
    expect(nextAdpPrescription(old({ rirMin: 1, rirMax: 4 }), adp({ rirMin: 1, rirMax: 4 }), null).weight).toBe(50)
    expect(nextAdpPrescription(old(null), adp(), null).weight).toBe(50)
    const simple = old(null)
    simple.targetRirEnabled = false
    expect(nextAdpPrescription(simple, adp(), null).weight).toBe(52.5)
    const simplified = old({ rirMin: 0, rirMax: 2 })
    simplified.targetRirEnabled = false
    expect(nextAdpPrescription(simplified, adp(), null).weight).toBe(50)
    const unknown = old({ rirMin: 0, rirMax: 2 })
    delete unknown.workouts[0].entries[0].planned.adpGoal
    expect(nextAdpPrescription(unknown, adp(), null).weight).toBe(50)
  })

  it('T65: the recorded numeric rating still decides a matching full-mode exposure', () => {
    const S = old({ rirMin: 0, rirMax: 2 })
    S.workouts[0].entries[0].sets[0].rir = 0
    expect(nextAdpPrescription(S, adp(), null).weight).toBe(50)
  })

  it('chooses the legal upward step when the old load is below the current bar floor', () => {
    const cfg = adp({ id: '0025', weight: 15, inc: 2.5 })
    const old = entry([row(15, 14)], { id: cfg.id, target: target(cfg), planned: plan(cfg) })
    const S = state([workout('2026-01-01', [old])], { barWeights: { [cfg.id]: 20 } })
    expect(nextAdpPrescription(S, cfg, null)).toMatchObject({ weight: 20 })
    expect(buildPlannedEntry(S, cfg, null).sets.filter(r => !r.warmup).map(r => r.w)).toEqual([20, 20, 20])
    expect(old.sets[0].w).toBe(15)
  })

  it('T66: re-rounds the same factual anchor on the current legal grid, never a stored recommendation', () => {
    const rows = [entry([row(25, 12)], {
      id: CABLE, planned: plan({ weight: 25 }), target: target({ weight: 25 }),
    })]
    const narrow = state([workout('2026-01-01', rows)], { stackWeights: { [CABLE]: { unit: 'kg', weights: [25, 27.5] } } })
    const broad = state([workout('2026-01-01', rows)], { stackWeights: { [CABLE]: { unit: 'kg', weights: [25, 30] } } })
    const cfg = adp({ id: CABLE, weight: 25 })
    expect(nextAdpPrescription(narrow, cfg, null).weight).toBe(27.5)
    expect(nextAdpPrescription(broad, cfg, null).weight).toBe(30)
    expect(narrow.workouts[0].entries[0].sets[0].w).toBe(25)
  })
})

describe('ADP unequal-side next weights', () => {
  const side = (w, r, patch = {}) => ({ w, r, done: true, rir: 2, ...patch })
  const pair = (l, r) => ({ w: Math.max(l.w, r.w), r: l.r + r.r, done: true, sides: { L: l, R: r } })
  const cfg = adp({ side: true, reps: 24, repsMin: 16, weight: 20 })
  const planned = plan({ reps: 24, repsMin: 16, weight: 20 })
  const target = { sets: 3, reps: 24, repsMin: 16, weight: 20, side: true }

  it('keeps independent decisions for unequal actual loads', () => {
    const S = state([workout('2026-01-01', [entry([pair(side(20, 10), side(25, 12))], { planned, target })])])
    expect(nextAdpPrescription(S, cfg, null)).toMatchObject({ policy: 'adp', sides: {
      L: { weight: 20 }, R: { weight: 27.5 },
    } })
  })

  it('applies each next side load to open rows only', () => {
    const rows = [makeSideSet({ w: 20, r: 20 }), makeSideSet({ w: 20, r: 20 })]
    rows[0].sides.L.done = true
    const out = applyPrescription(rows, { kind: 'hold', sides: { L: { weight: 17.5 }, R: { weight: 27.5 } } }, 2.5)
    expect(out[0].sides.L).toMatchObject({ w: 20, done: true })
    expect(out[0].sides.R.w).toBe(27.5)
    expect(out[1].sides.L.w).toBe(17.5)
    expect(out[1].sides.R.w).toBe(27.5)
    expect(out[1].w).toBe(27.5)
  })
})

describe('ADP history native boundaries', () => {
  it('lets an explicit changed starting load win over an otherwise identical plan', () => {
    const S = state([workout('2026-01-01', [entry([row(50, 12)])])])
    const p = nextAdpPrescription(S, adp({ weight: 65 }), null)
    expect(p).toMatchObject({ policy: 'adp', kind: 'first', weight: 65 })
    const rows = [{ w: 50, r: 8, done: false }, { w: 50, r: 8, done: false }]
    expect(applyPrescription(rows, p).map(s => s.w)).toEqual([65, 65])
  })

  it('matches compatible history by planned first/later membership', () => {
    const cfg = adp()
    const r = { id: 'B', ex: [adp({ weight: 45 }), cfg] }
    const older = workout('2026-01-01', [entry([row(50, 12)], {
      planned: plan({ first: false, weight: 50 }), target: target({ weight: 50 }),
    })], { routineIds: ['A'] })
    const newer = workout('2026-01-02', [entry([row(60, 12)], {
      planned: plan({ first: true, weight: 60 }), target: target({ weight: 60 }),
    })], { routineIds: ['C'] })
    const S = state([older, newer], { lastFrom: 'compatible' })
    expect(nextAdpPrescription(S, cfg, r, { first: false }).weight).toBe(52.5)
  })

  it('takes the native first eligible matching duplicate, not an excluded earlier entry', () => {
    const bad = entry([row(50, 12)], { noProg: true, planned: plan({ first: true }), target: target() })
    const good = entry([row(40, 12)], {
      planned: plan({ first: true, weight: 40 }), target: target({ weight: 40 }),
    })
    const S = state([workout('2026-01-01', [bad, good], { routineIds: ['A'] })], { lastFrom: 'compatible' })
    expect(nextAdpPrescription(S, adp({ weight: 40 }), routine('B'), { first: true }).weight).toBe(42.5)
  })

  it('ignores programme and scheduled exposures instead of advancing ADP from them', () => {
    const prior = workout('2026-01-01', [entry([row(50, 12)])])
    const programme = workout('2026-01-02', [entry([row(60, 12)], { planned: plan({ programme: true }) })])
    expect(nextAdpPrescription(state([prior, programme]), adp(), null).weight).toBe(52.5)
    const planKind = workout('2026-01-03', [entry([row(60, 12)])])
    planKind.entries[0].plan = { kind: 'programme' }
    expect(nextAdpPrescription(state([prior, planKind]), adp(), null).weight).toBe(52.5)
    const scheduled = workout('2026-01-04', [entry([row(60, 12)])])
    scheduled.entries[0].sessionTarget = { id: 'target' }
    expect(nextAdpPrescription(state([prior, scheduled]), adp(), null).weight).toBe(52.5)
    const duplicate = workout('2026-01-05', [
      entry([row(60, 12)], { planned: plan({ first: true, programme: true }) }),
      entry([row(40, 12)], { planned: plan({ first: true, weight: 40 }), target: target({ weight: 40 }) }),
    ], { routineIds: ['A'] })
    expect(nextAdpPrescription(state([duplicate], { lastFrom: 'compatible' }), adp({ weight: 40 }), routine('B'), { first: true }).weight)
      .toBe(42.5)
  })

  it('replaces a removed anchor with the earliest valid unmarked row, without promoting a marked invalid one', () => {
    const removed = workout('2026-01-01', [entry([row(0, 12), row(50, 12)])])
    expect(nextAdpPrescription(state([removed]), adp(), null).weight).toBe(52.5)
    const marked = workout('2026-01-02', [entry([row(0, 12, { adpAnchor: true }), row(50, 12)])])
    expect(nextAdpPrescription(state([marked]), adp(), null).weight).toBe(50)
  })

  it.each([
    ['routine', true], ['any', true], ['routine', false], ['any', false],
  ])('does not borrow a different side-load meaning in %s scope (old per-side: %s)', (lastFrom, oldSide) => {
    const cfg = adp({ id: CABLE, side: !oldSide, weight: 0 })
    const old = { id: CABLE, side: oldSide, weight: 0, reps: oldSide ? 24 : 12, repsMin: oldSide ? 16 : 8 }
    const fact = oldSide ? row(50, 20, { sides: { L: row(40, 10), R: row(50, 10) } }) : row(50, 10)
    const history = workout('2026-01-01', [entry([fact], {
      id: CABLE, rid: 'A', target: target(old), planned: plan(old),
    })], { routineIds: ['A'] })
    const S = state([history], { lastFrom })
    const r = { id: 'A', ex: [cfg] }
    expect(nextAdpPrescription(S, cfg, r)).toBeNull()
    expect(buildSessionEntries(S, r)[0].sets.map(set => set.w)).toEqual([0, 0, 0])
  })

  it('applies a side baseline through the session-start prescription instead of dropping it', () => {
    const side = (w, r) => ({ w, r, done: true, rir: 2 })
    const pair = (l, r) => ({ w: Math.max(l.w, r.w), r: l.r + r.r, done: true, sides: { L: l, R: r } })
    const oldPlan = { policy: 'linear', sets: 3, reps: 24, repsMin: 16, weight: 20 }
    const oldTarget = { sets: 3, reps: 24, repsMin: 16, weight: 20, side: true }
    const old = workout('2026-01-01', [entry([pair(side(20, 10), side(25, 12))], {
      planned: oldPlan, target: oldTarget,
    })])
    const cfg = adp({ side: true, reps: 24, repsMin: 16, weight: 20 })
    const p = nextAdpPrescription(state([old]), cfg, null)
    expect(p).toMatchObject({ policy: 'adp', kind: 'first', sides: {
      L: { weight: 20 }, R: { weight: 25 },
    } })
    const rows = [makeSideSet({ w: 20, r: 24 }), makeSideSet({ w: 20, r: 24 })]
    const out = applyPrescription(rows, p, 2.5)
    expect(out.map(r => [r.sides.L.w, r.sides.R.w])).toEqual([[20, 25], [20, 25]])
  })

  it('uses a native step for assisted and weighted history without frozen BW', () => {
    const assisted = '0017'
    const assistedCfg = adp({ id: assisted, weight: 30 })
    const assistedS = state([workout('2026-01-01', [entry([row(30, 12)], {
      id: assisted, planned: plan({ weight: 30 }), target: target({ weight: 30 }),
    })])])
    expect(nextAdpPrescription(assistedS, assistedCfg, null)).toMatchObject({ weight: 25, kind: 'up' })
    const weighted = '0841'
    const weightedCfg = adp({ id: weighted, weight: 20 })
    const weightedS = state([workout('2026-01-01', [entry([row(20, 12)], {
      id: weighted, planned: plan({ weight: 20 }), target: target({ weight: 20 }),
    })])])
    expect(nextAdpPrescription(weightedS, weightedCfg, null)).toMatchObject({ weight: 25, kind: 'up' })
  })

  it('does not carry an old raise across a target or mode transition', () => {
    const old = state([workout('2026-01-01', [entry([row(50, 14)])])])
    expect(nextAdpPrescription(old, adp(), null).weight).toBe(55)
    expect(nextAdpPrescription(old, adp({ reps: 15, repsMin: 10 }), null).weight).toBe(50)
    old.targetRirEnabled = false
    expect(nextAdpPrescription(old, adp(), null).weight).toBe(50)
  })

  it('leaves the shared native session records free of ADP entry handles', () => {
    const S = state([workout('2026-01-01', [entry([row(50, 12)])])])
    expect(sessionsFor(S, LIFT, adp(), null)[0]).not.toHaveProperty('entry')
  })
})

describe('ADP history integration boundaries', () => {
  it('is registered as a public reps policy and leaves other policies alone', () => {
    expect(POLICIES).toContain('adp')
    expect(POLICIES_FOR.reps).toContain('adp')
    expect(POLICIES_FOR.time).not.toContain('adp')
    const S = state([workout('2026-01-01', [entry([row(50, 5)], {
      planned: { policy: 'linear', sets: 1, reps: 5, weight: 50 },
      target: target({ sets: 1, reps: 5, weight: 50 }),
    })])])
    expect(nextPrescription(S, { id: LIFT, sets: 1, reps: 5, weight: 50, prog: 'linear' }, null))
      .toMatchObject({ policy: 'linear', kind: 'up', weight: 52.5 })
  })
})

describe('ADP explicit history boundaries', () => {
  it('does not advance a finished scheduled override', () => {
    const S = state([workout('2026-01-01', [entry([row(50, 12)])]),
      workout('2026-01-02', [entry([row(70, 12)], { planned: plan({ sessionTarget: true }) })])])
    expect(nextAdpPrescription(S, adp(), null).weight).toBe(52.5)
  })
  it('does not infer a missing slot position from routine order', () => {
    const S = state([workout('2026-01-01', [entry([row(50, 12)], { planned: plan({ first: true }) })])], { lastFrom: 'compatible' })
    expect(nextAdpPrescription(S, adp(), routine('B')).weight).toBe(50)
  })
  it('honours an explicit plan edit even if it equals the actual last load', () => {
    const S = state([workout('2026-01-01', [entry([row(55, 12)])])])
    expect(nextAdpPrescription(S, adp({ weight: 55 }), null)).toMatchObject({kind:'first',weight:55})
  })
  it('does not broaden another policy first-session application', () => {
    const rows = [{w:50,r:8,done:false}]
    expect(applyPrescription(rows, {policy:'linear',kind:'first',weight:65})).toEqual(rows)
  })
})

describe('ADP first eligible repeated occurrence', () => {
  it.each(['routine', 'compatible'])('ignores an invalid or excluded first occurrence (%s)', lastFrom => {
    const cfg = adp()
    const bad = entry([row(50, 0)], { rid: 'A', planned: plan({ first: false }) })
    const good = entry([row(50, 12)], { rid: 'A', planned: plan({ first: false }) })
    const S = state([workout('2026-01-01', [bad, good], { routineIds: ['A'] })], { lastFrom })
    expect(nextAdpPrescription(S, cfg, routine('A'), { first: false }).weight).toBe(52.5)
    bad.noProg = true
    expect(nextAdpPrescription(S, cfg, routine('A'), { first: false }).weight).toBe(52.5)
  })

  it.each([
    ['load kind', { id: '0017', reps: 12, repsMin: 8 }, { assisted: false }, 27.5],
    ['per-side meaning', { id: CABLE, reps: 24, repsMin: 16, side: true }, { side: false }, 32.5],
  ])('T39: Last time and the opener skip a duplicate with different %s', (_meaning, config, wrongMeaning, next) => {
    const cfg = adp({ ...config, weight: 30, inc: 2.5 })
    const planned = plan({ first: false, weight: 30, reps: cfg.reps, repsMin: cfg.repsMin })
    const saved = (w, meaning) => entry([row(w, cfg.reps)], { id: cfg.id, planned, target: { ...cfg, ...meaning } })
    const wrong = saved(40, wrongMeaning)
    const right = saved(30)
    const later = saved(35)
    const S = state([workout('2026-01-01', [wrong, right, later], { adpBw: 80 })], { lastFrom: 'compatible' })
    const built = buildPlannedEntry(S, cfg, null, { first: false })

    expect([built.sets[0].w, lastEntryForPlan(S, { id: cfg.id, ...built })?.sets[0].w]).toEqual([next, 30])
    const wrongOnly = state([workout('2026-01-01', [wrong], { adpBw: 80 })], { lastFrom: 'compatible' })
    const fallback = buildPlannedEntry(wrongOnly, cfg, null, { first: false })
    expect(fallback.plan).toMatchObject({ kind: 'first', weight: 30 })
    expect(lastEntryForPlan(wrongOnly, { id: cfg.id, ...fallback })).toBeNull()
  })
})


describe('ADP builder preserves a directional limit', () => {
  it.each([[12, [40, 45]], [6, [55, 60]]])('does not floor a held load after a %s-rep result', (reps, weights) => {
    const cfg = adp({ id: BELL, dbLoad: 'each' })
    const old = entry([row(50, reps)], { id: BELL, target: target({ dbLoad: 'each' }) })
    const S = state([workout('2026-01-01', [old])], { dumbbells: { kg: { weights } } })
    expect(nextAdpPrescription(S, cfg, null)).toMatchObject({ weight: 50, limited: true })
    const built = buildPlannedEntry(S, cfg, null)
    expect(built.plan).toMatchObject({ weight: 50, limited: true })
    expect(built.target.weight).toBe(50)
    expect(built.sets.filter(r => !r.warmup && r.phase !== 'warmup').map(r => r.w)).toEqual([50, 50, 50])
  })
})

it.each(['routine', 'any'])('chooses the compatible load meaning in one repeated workout (%s)', lastFrom => {
  const cfg = { id: '0289', mode: 'reps', side: true, sets: 3, reps: 16, repsMin: 12, weight: 0, inc: 2.5, prog: 'adp' }
  const good = { id: cfg.id, rid: 'routine001', target: cfg, planned: { ...cfg, policy: 'adp', adpGoal: { rirMin: 0, rirMax: 2 } },
    sets: [{ w: 30, r: 16, rir: 2, done: true, sides: { L: { w: 30, r: 8, rir: 2, done: true }, R: { w: 30, r: 8, rir: 2, done: true } } }] }
  const bad = { ...good, target: { ...cfg, side: false }, sets: [{ w: 40, r: 8, rir: 2, done: true }] }
  const routine = { id: 'routine001', name: 'Legs', ex: [cfg] }
  const w = { id: 'history', d: '2026-01-01', routineIds: [routine.id], entries: [good] }
  const S = { unit: 'kg', targetRirEnabled: true, lastFrom, workouts: [w], routines: [routine] }
  expect(nextAdpPrescription(S, cfg, routine)?.weight).toBe(32.5)
  w.entries = [bad, good]
  expect(nextAdpPrescription(S, cfg, routine)?.weight).toBe(32.5)
})
