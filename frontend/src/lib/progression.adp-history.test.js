import { describe, it, expect } from 'vitest'
import { adpForSet, nextAdpPrescription, applyPrescription, nextPrescription, sessionsFor, lastEntryForPlan, POLICIES, POLICIES_FOR, stampAdpExposure, applyAdpLiveWeights } from './progression.js'
import { EXDB, isAssisted } from './exercises.js'
import { storedWeight, viewRow } from './ex-unit.js'
import { makeSideSet, syncSideAggregate } from './workout-model.js'
import { buildPlannedEntry, buildSessionEntries } from './session-start.js'
import { finishCompare } from './finish-compare.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { buildCombinedEntries } from './session-merge.js'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'
import { patchSetIn } from './watch-sync.js'
import { estimatedOpeningLoad } from './reps-forecast.ts'

// An ordinary externally loaded lift: the ADP formula's primary scope.
const LIFT = EXDB.find(e => e.eq === 'barbell' && !isAssisted(e.id)).id
const BELL = EXDB.find(e => e.eq === 'dumbbell' && !isAssisted(e.id) && !/\b(one|single)[- ]?(arm|hand)\b/i.test(e.n)).id
const CABLE = EXDB.find(e => e.eq === 'cable' && !isAssisted(e.id)).id

const adp = (patch = {}) => ({ id: LIFT, prog: 'adp', sets: 3, reps: 12, repsMin: 8, weight: 50, ...patch })
const plan = (patch = {}) => ({ policy: 'adp', sets: 3, reps: 12, repsMin: 8, weight: 50, ...patch })
const target = (patch = {}) => ({ sets: 3, reps: 12, repsMin: 8, weight: 50, ...patch })
const row = (w, r, patch = {}) => ({ w, r, done: true, rir: 2, ...patch })

function entry(rows, { planned = plan(), target: t = target(), id = LIFT, rid, noProg } = {}) {
  return { id, target: t, planned, sets: rows, ...(rid ? { rid } : {}), ...(noProg ? { noProg: true } : {}) }
}
function workout(d, entries, patch = {}) {
  return { d, entries, ...patch }
}
function state(workouts, patch = {}) {
  return { unit: 'kg', workouts, ...patch }
}
const routine = (id, patch = {}) => ({ id, ex: [adp(patch)] })

describe('asymmetric ADP through live, Finish and Start', () => {
  const cfg = adp({ id: CABLE, sets: 5, weight: 0, inc: 2.5 })
  const r = { id: 'R', ex: [cfg] }
  const previous = workout('2026-12-01', [entry([row(40, 12)], {
    id: cfg.id, rid: r.id, target: cfg, planned: plan({ first: true, weight: 0 }),
  })], { id: 'prior', start: 1000 })
  const exposure = actual => {
    const S = state([previous], { lastFrom: 'compatible', routines: [r] })
    const { entries: [e], routineIds } = buildCombinedEntries(S, [r.id])
    e.sets.forEach(set => { set.w = 50 })
    actual.forEach(([w, reps], i) => Object.assign(e.sets[i], row(w, reps, { at: 2100 + i })))
    S.active = { id: 'new', d: '2026-12-02', start: 2000, routineIds, entries: [e] }
    stampAdpExposure(S.active, null, S)
    return { S, e }
  }
  const finish = S => {
    const saved = JSON.parse(JSON.stringify(buildCompletedWorkout(S.active, { end: 3000 })))
    return { saved, state: { ...S, workouts: [...S.workouts, saved], active: null } }
  }

  it.each([
    [[[50, 6], [45, 14]], 47.5, 47.5, 'down'],
    [[[50, 6], [45, 15]], 50, 50, 'hold'],
    [[[50, 10], [50, 12]], 50, 52.5, 'up'],
    [[[50, 10], [60, 10]], 60, 60, 'up'],
    [[[50, 10], [60, 12]], 60, 62.5, 'up'],
    [[[50, 10], [60, 6]], 50, 50, 'hold'],
    [[[50, 10], [50, 14], [50, 14]], 55, 55, 'up'],
    [[[50, 10], [50, 14], [55, 14], [60, 9]], 60, 60, 'up'],
  ])('folds actual sets %j to live %s and next %s', (actual, live, next, kind) => {
    const { S, e } = exposure(actual)
    applyAdpLiveWeights(S)
    expect(e.sets.at(-1).w).toBe(live)
    const { saved, state: finished } = finish(S)
    expect(buildSessionEntries(finished, r)[0].sets[0].w).toBe(next)
    expect(finishCompare(finished, saved)[0]).toMatchObject({
      today: actual.map(([w, reps]) => ({ w, r: reps })),
      last: [{ w: 40, r: 12 }],
      next: { w: next, kind },
    })
  })

  it('restores inherited load and falls back to earlier compatible history after Undo of the first set', () => {
    const { S, e } = exposure([[50, 6], [45, 14]])
    applyAdpLiveWeights(S)
    expect(e.sets[2].w).toBe(47.5)
    e.sets[0].done = false
    stampAdpExposure(S.active, S.active, S)
    applyAdpLiveWeights(S)
    expect(e.sets[2].w).toBe(50)
    expect(e.sets[1]).toMatchObject({ w: 45, r: 14, done: true })
    expect(e.sets[1]).not.toHaveProperty('adpAnchor')
    const { saved, state: finished } = finish(S)
    expect(buildSessionEntries(finished, r)[0].sets[0].w).toBe(42.5)
    expect(finishCompare(finished, saved)[0]).toMatchObject({
      today: [{ w: 45, r: 14 }], last: [{ w: 40, r: 12 }], next: { w: 42.5, kind: null },
    })
  })

  it('recomputes after Undo of an earned raise and an invalid first-set correction', () => {
    const { S, e } = exposure([[50, 6], [45, 14]])
    Object.assign(e.sets[3], { w: 70, weightOrigin: 'manual', r: 17, repEntered: { set: true } })
    applyAdpLiveWeights(S)
    expect(e.sets[2]).toMatchObject({ w: 47.5, r: 8 })
    e.sets[1].done = false
    applyAdpLiveWeights(S)
    expect(e.sets[2]).toMatchObject({ w: 45, r: 8 })
    e.sets[0].r = 0
    applyAdpLiveWeights(S)
    expect(e.sets[2].w).toBe(50)
    e.sets[0].r = 10
    applyAdpLiveWeights(S)
    expect(e.sets[2]).toMatchObject({ w: 50, r: 10 })
    expect(e.sets[3]).toMatchObject({ w: 70, r: 17, done: false })
  })

  it('keeps the first work anchor by SID through history reorder and never promotes a replacement', () => {
    const { S, e } = exposure([[50, 10], [55, 14]])
    const firstSid = e.sets[0].sid
    const { state: finished, saved } = finish(S)
    const draft = editCompletedSession(finished, saved)
    const [first] = draft.entries[0].sets.splice(0, 1)
    draft.entries[0].sets.push(first)
    const reordered = saveWorkoutEdit(finished, 3500)
    expect(buildCombinedEntries(finished, [r.id]).entries[0].sets[0].w).toBe(60)
    expect(finishCompare(finished, reordered)[0].next).toMatchObject({ w: 60, kind: 'up' })
    editCompletedSession(finished, reordered)
    finished.active.entries[0].sets.pop()
    const edited = saveWorkoutEdit(finished, 4000)
    expect(edited.entries[0].adpFirstSid).toBe(firstSid)
    expect(edited.entries[0].sets[0]).toMatchObject({ w: 55, r: 14, done: true })
    expect(buildCombinedEntries(finished, [r.id]).entries[0].sets[0].w).toBe(42.5)
    expect(finishCompare(finished, edited)[0].next).toMatchObject({ w: 42.5, kind: null })
  })

  it('recovers a deferred entry without promoting a late second tick into the first anchor', () => {
    const { S, e } = exposure([])
    const [first, second] = e.sets
    S.active.entries.push({ id: LIFT, sets: [row(30, 10)] })
    const { state: finished, saved } = finish(S)
    expect(saved.entries.some(entry => entry.id === cfg.id)).toBe(false)
    expect(saved.adpDeferred[0]).toMatchObject({ id: cfg.id, adpFirstSid: first.sid })
    const replay = (set, setIdx, w, reps, at) =>
      patchSetIn(finished, { wid: saved.id, exId: cfg.id, entryIdx: 0, setIdx, sid: set.sid },
        { w, unit: 'kg', r: reps, at, done: true })
    expect(replay(second, 1, 55, 14, 2400)).toBe(true)
    expect(saved.entries[0].sets[1]).toMatchObject({ w: 55, r: 14, done: true })
    expect(saved.entries[0].sets[1]).not.toHaveProperty('adpAnchor')
    expect(buildCombinedEntries(finished, [r.id]).entries[0].sets[0].w).toBe(42.5)
    expect(replay(first, 0, 50, 10, 2300)).toBe(true)
    expect(buildCombinedEntries(finished, [r.id]).entries[0].sets[0].w).toBe(60)
    expect(finishCompare(finished, saved)[0].next).toMatchObject({ w: 60, kind: 'up' })
  })

  it.each([
    ['partial', { w: 50, done: false }, 50],
    ['unequal', { w: 52.5, done: true }, 50],
    ['equal and complete', { w: 50, done: true }, 55],
  ])('requires a valid first pair before using the weaker reps of a later pair (%s)', (_, right, live) => {
    const { S, e } = exposure([])
    const pair = (sid, L, R) => syncSideAggregate({ sid, sides: { L, R } })
    delete e.adpFirstSid
    Object.assign(e.target, { side: true, reps: 24, repsMin: 16 })
    Object.assign(e.planned, { reps: 24, repsMin: 16 })
    e.sets = [
      { ...row(25, 20), warmup: true },
      pair('first', row(50, 10), row(50, 9, right)),
      pair('second', row(50, 17), row(50, 14)),
      makeSideSet({ sid: 'open', w: 50, r: 20, done: false }),
    ]
    const facts = structuredClone(e.sets.slice(0, 3))
    stampAdpExposure(S.active, S.active, S)
    applyAdpLiveWeights(S)
    expect(e.adpFirstSid).toBe('first')
    expect(e.sets[3].sides).toMatchObject({ L: { w: live }, R: { w: live } })
    expect(e.sets[0]).toMatchObject(facts[0])
    expect(e.sets[1].sides).toEqual(facts[1].sides)
    expect(e.sets[2].sides).toEqual(facts[2].sides)
  })
})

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
  it('T39: routine targets keep distinct lines', () => {
    const a = adp({ reps: 12, repsMin: 8 })
    const b = adp({ reps: 15, repsMin: 10, weight: 40 })
    const wa = workout('2026-01-01', [entry([row(50, 12)], { rid: 'A', planned: plan(), target: target() })], { routineIds: ['A'] })
    const wb = workout('2026-01-02', [entry([row(40, 15)], {
      rid: 'B', planned: plan({ reps: 15, repsMin: 10, weight: 40 }), target: target({ reps: 15, repsMin: 10, weight: 40 }),
    })], { routineIds: ['B'] })
    const S = state([wa, wb])
    expect(nextAdpPrescription(S, a, routine('A')).weight).toBe(52.5)
    expect(nextAdpPrescription(S, b, routine('B', { reps: 15, repsMin: 10, weight: 40 })).weight).toBe(42.5)
  })

  it.each(['compatible', 'routine', 'any'])('pools gyms and brands in %s history but prescribes on the current rack', lastFrom => {
    const cfg = adp({ id: CABLE, weight: 25, inc: 2.5 })
    const rout = { id: 'R', ex: [cfg] }
    const saved = (gym, d, brand, weight) => ({ id: gym, d, gym: { id: gym }, routineIds: ['R'], entries: [{
      id: CABLE, rid: 'R', brand, target: cfg, planned: plan({ weight: 25, first: true, adpScope: 'routine' }),
      sets: [row(weight, 12)],
    }] })
    const S = state([saved('a', '2026-01-01', 'Matrix', 10), saved('b', '2026-01-02', 'Technogym', 25)], {
      routines: [rout], lastFrom, activeEquipId: 'a', exGym: { [CABLE]: { split: true, brands: { a: 'Matrix' } } },
      stackWeights: { [CABLE]: { unit: 'kg', weights: [10, 15, 25, 30] } },
    })
    const before = structuredClone(S)
    const [built] = buildSessionEntries(S, rout)
    expect(built.sets.map(s => s.w)).toEqual([30, 30, 30])
    expect(nextPrescription(S, cfg, rout, { planned: built.planned }).weight).toBe(30)
    expect(lastEntryForPlan(S, built, 'R').sets[0].w).toBe(25)
    expect(finishCompare(S, S.workouts[1])[0].next.w).toBe(30)
    expect(S).toEqual(before)
  })

  it('T40: a set-count edit continues, a target edit resets, and an explicit new load wins', () => {
    const old = workout('2026-01-01', [entry([row(50, 12)])])
    const S = state([old])
    expect(nextAdpPrescription(S, adp({ sets: 5 }), null).weight).toBe(52.5)
    expect(nextAdpPrescription(S, adp({ reps: 15, repsMin: 10 }), null).weight).toBe(50)
    expect(nextAdpPrescription(S, adp({ reps: 15, repsMin: 10, weight: 65 }), null).weight).toBe(65)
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

    const bells = { unit: 'kg', workouts: [workout('2026-01-01', [entry([row(40, 12)], {
      id: BELL,
      planned: plan({ weight: 40 }),
      target: target({ weight: 40, dbLoad: 'total' }),
    })])] }
    const perBell = { ...adp({ id: BELL, weight: 20 }), dbLoad: 'each' }
    expect(nextAdpPrescription(bells, perBell, null).weight).toBe(22.5)
    expect(bells.workouts[0].entries[0].sets[0].w).toBe(40)
  })
})

describe('ADP equipment identity', () => {
  it.each([[20, 10, 15, 20, 15.9], [20, 12, 6, 10, 22]])(
    'forecasts from the first %i kg × %i work set for the new %i–%i range',
    (weight, actual, repsMin, reps, expected) => {
      const id = '3359'
      const cfg = adp({ id, repsMin, reps, weight: 0 })
      const r = { id: 'new', ex: [cfg] }
      const start = Date.UTC(2026, 11, 7, 12)
      const workouts = [1, 2].map((days, i) => workout(`2026-12-0${7 - days}`, [entry([
        row(5, 8, { warmup: true }), row(weight, actual), row(30, 15),
      ], {
        id: i ? '1066' : id, rid: 'old', target: target({ reps: 12 }),
        planned: plan({ first: true, reps: 12 }),
      })], { start: start - days * 86400000 }))
      const S = state(workouts, {
        active: { start }, lastFrom: 'compatible',
        stackWeights: { [id]: { unit: 'kg', weights: [15.6, 15.9, 16.2, 17, 20, 22, 23] } },
      })
      expect(estimatedOpeningLoad(S, cfg, (repsMin + reps) / 2)).toBeCloseTo(actual === 10 ? 15.867143604 : 22.198810897, 6)
      const [built] = buildSessionEntries(S, r)
      expect(built.sets.map(s => s.w)).toEqual([expected, expected, expected])
      expect(buildPlannedEntry(S, { ...cfg, weight: 17 }, r, { first: true }).sets[0].w).toBe(17)
      expect(workouts[1].entries[0].id).toBe('1066')
    },
  )

  it('reads the native alias in both compatible and factual ADP history without changing it', () => {
    const cfg = adp({ id: '3359', reps: 10, repsMin: 6, weight: 0, inc: 2.5 })
    const r = { id: 'new', ex: [cfg] }
    const old = entry([row(20, 10)], { id: '1066', target: cfg, planned: { ...cfg, policy: 'adp', first: true } })
    const S = state([workout('2026-12-01', [old])], { lastFrom: 'compatible' })
    const [built] = buildSessionEntries(S, r)
    expect.soft(built.sets[0].w).toBe(22.5)
    expect.soft(lastEntryForPlan(S, built)?.sets[0].w).toBe(20)
    expect.soft(buildPlannedEntry(S, { ...cfg, reps: 12 }, r, { first: true }).sets[0].w).toBe(20)
    expect(old.id).toBe('1066')
  })

  it('uses the mean of two implied loads and chooses easier resistance at an exact rack tie', () => {
    const cfg = adp({ id: '3359', repsMin: 8, reps: 12, weight: 0 })
    const r = { id: 'new', ex: [cfg] }
    const start = Date.UTC(2026, 11, 7, 12)
    const workouts = [20, 30].map((w, i) => workout(`2026-12-0${5 + i}`, [entry([row(w, 10)], {
      id: cfg.id, planned: plan({ first: true, reps: 16, repsMin: 12 }),
    })], { start: start - (2 - i) * 86400000 }))
    const S = state(workouts, { active: { start }, lastFrom: 'compatible',
      stackWeights: { [cfg.id]: { unit: 'kg', weights: [20, 30] } } })
    expect(buildSessionEntries(S, r)[0].sets[0].w).toBe(20)
    expect(buildSessionEntries({ ...S, stackWeights: {} }, r)[0].sets[0].w).toBe(25)
  })

  it('uses the weaker reps at a shared load and never uses unequal or incomplete partners', () => {
    const cfg = adp({ id: '3359', side: true, repsMin: 12, reps: 20, weight: 0 })
    const r = { id: 'new', ex: [cfg] }
    const start = Date.UTC(2026, 11, 7, 12)
    const exposures = [
      [3, row(20, 15), row(20, 10)], [2, row(20, 15), row(20, 10)],
      [1, row(40, 10), row(50, 10)], [0.5, row(40, 10), row(40, 10, { done: false })],
    ]
    const workouts = exposures.map(([days, L, R]) => workout('2026-12-06', [entry([{
      done: R.done, w: Math.max(L.w, R.w), r: L.r + R.r, sides: { L, R },
    }], {
      id: cfg.id, target: { ...cfg, reps: 24 },
      planned: plan({ first: true, reps: 24, repsMin: 16 }),
    })], { start: start - days * 86400000 }))
    const S = state(workouts, { active: { start }, lastFrom: 'compatible',
      stackWeights: { [cfg.id]: { unit: 'kg', weights: [20, 21, 22, 40, 50] } } })
    expect(buildSessionEntries(S, r)[0].sets[0].sides).toMatchObject({ L: { w: 21 }, R: { w: 21 } })
    S.workouts.shift()
    expect(buildSessionEntries(S, r)[0].sets[0].sides).toMatchObject({ L: { w: 20 }, R: { w: 20 } })
  })

  it('respects the retained opening anchor instead of a later equal pair', () => {
    const cfg = adp({ id: '3359', side: true, repsMin: 12, reps: 20, weight: 0 })
    const start = Date.UTC(2026, 11, 7, 12)
    const pair = (l, r, extra = {}) => ({ done: true, w: Math.max(l.w, r.w), r: l.r + r.r, sides: { L: l, R: r }, ...extra })
    const exposures = [1, 2].map(days => workout('2026-12-06', [entry([
      pair(row(50, 12), row(50, 12)),
      pair(row(40, 12), row(45, 12), { adpAnchor: true }),
    ], { id: cfg.id, target: cfg, planned: plan({ first: true }) })], { start: start - days * 86400000 }))
    const S = state(exposures, { active: { start }, lastFrom: 'compatible' })
    expect(estimatedOpeningLoad(S, cfg, 8)).toBeNull()
    for (const w of exposures) {
      w.entries[0].sets[1] = pair(row(50, 12), row(50, 12), { adpAnchor: true })
    }
    expect(estimatedOpeningLoad(S, cfg, 8)).toBeGreaterThan(50)
  })

  it('keeps the factual fallback when the three-session window has only one usable inversion', () => {
    const cfg = adp({ id: '3359', reps: 10, repsMin: 6, weight: 0, inc: 1 })
    const r = { id: 'new', ex: [cfg] }
    const start = Date.UTC(2026, 11, 7, 12)
    const workouts = [[43, 20, 12], [4, 20, 12], [3, 20, 12], [2, 27, 100], [1, 30, 100]].map(([days, w, reps]) =>
      workout('2026-12-01', [entry([row(w, reps)], { id: cfg.id, planned: plan({ first: true }) })],
        { start: start - days * 86400000 }))
    const S = state(workouts, { active: { start }, lastFrom: 'compatible' })
    expect(buildSessionEntries(S, r)[0].plan).toMatchObject({ weight: 30, weightSource: 'last_session' })
    S.workouts.pop()
    expect(buildSessionEntries(S, r)[0].sets[0].w).toBe(22)
    S.workouts.splice(1, 1)
    expect(buildSessionEntries(S, r)[0].plan).toMatchObject({ weight: 27, weightSource: 'last_session' })
  })

  it.each([
    ['0017', 90, 30, 80, 20],
    ['0017', 90, 22.5, 90, 25],
    ['0017', 90, 5, 80, 0],
    ['0841', 80, 10, 85, 5],
    ['0841', 80, 10, 95, 0],
  ])('forecasts %s using frozen BW %i and %i load against current BW %i', (id, then, w, now, expected) => {
    const cfg = adp({ id, bodyweight: false, reps: 12, repsMin: 8, weight: 0, inc: 5 })
    const r = { id: 'new', ex: [cfg] }
    const start = Date.UTC(2026, 11, 7, 12)
    const workouts = [2, 1].map(days => workout(`2026-12-0${7 - days}`, [entry([row(w, 10)], {
      id, target: { ...cfg, reps: 16, repsMin: 12 }, planned: plan({ first: true, reps: 16, repsMin: 12 }),
    })], { start: start - days * 86400000, bw: then + 20, adpBw: then }))
    const S = state(workouts, { active: { start, bw: now + 20, adpBw: now }, lastFrom: 'compatible' })
    const [built] = buildSessionEntries(S, r)
    expect(built.sets[0].w).toBe(expected)
    if (expected === 0) {
      expect(built.sets[0].adpZero).toBe(true)
      if (id === '0017') expect(built.sets.map(s => s.r)).toEqual([8, 8, 8])
    }
    S.active.adpBw = 0
    expect(buildSessionEntries(S, r)[0].plan).toMatchObject({ weight: w, weightSource: 'last_session' })
  })

  it('uses only plate combinations the current bar can load', () => {
    const cfg = adp({ id: '0025', reps: 10, repsMin: 6, weight: 0 })
    const r = { id: 'new', ex: [cfg] }
    const start = Date.UTC(2026, 11, 7, 12)
    const workouts = [2, 1].map(days => workout(`2026-12-0${7 - days}`, [entry([row(20, 12)], {
      id: cfg.id, planned: plan({ first: true }),
    })], { start: start - days * 86400000 }))
    const S = state(workouts, { active: { start }, lastFrom: 'compatible', barWeights: { [cfg.id]: 20 },
      plates: { kg: { 1.25: 1, 5: 1 } } })
    expect(buildSessionEntries(S, r)[0].sets[0].w).toBe(22.5)
    S.plates = { kg: { 5: 1 } }
    expect(buildSessionEntries(S, r)[0].sets[0].w).toBe(20)
    S.barWeights = { [cfg.id]: 0 }
    S.plates = { kg: { 5: 0 } }
    expect(buildSessionEntries(S, r)[0].plan.weight).toBeUndefined()
  })

  it.each([
    ['2352', { dbLoad: 'each' }, { dumbbells: { kg: { weights: [20, 30] } } }],
    ['0025', {}, { barWeights: { '0025': 20 }, plates: { kg: { 5: 1 } } }],
  ])('holds an in-range result on the current inventory for %s', (id, meaning, equipment) => {
    const cfg = adp({ id, weight: 25, ...meaning })
    const rout = { id: 'R', ex: [cfg] }
    const old = workout('2026-01-01', [entry([row(25, 10)], { id, rid: 'R', target: cfg, planned: plan({ first: true, weight: 25 }) })],
      { id: 'old', routineIds: ['R'], gym: { id: 'A' } })
    const S = state([old], { lastFrom: 'compatible', routines: [rout], activeEquipId: 'B', exGym: { [id]: { split: true } }, ...equipment })
    const [opened] = buildSessionEntries(S, rout)
    expect(lastEntryForPlan(S, opened).sets[0].w).toBe(25)
    expect(adpForSet(S, cfg, old.entries[0].sets[0])).toEqual({ remaining: 25, next: 20, limited: false })
    expect(nextPrescription(S, cfg, rout, { planned: opened.planned })).toMatchObject({ kind: 'hold', weight: 20 })
    expect(opened.sets.map(s => s.w)).toEqual([20, 20, 20])
    expect(finishCompare(S, old)[0].next.w).toBe(20)
    expect(old.entries[0].sets[0].w).toBe(25)
  })
  it('explains a hold when a plates-only lift has no loadable weight here', () => {
    const cfg = adp({ id: '0025', weight: 25 })
    const S = state([], { barWeights: { [cfg.id]: 0 }, plates: { kg: { 5: 0 } } })
    expect(adpForSet(S, cfg, row(25, 10))).toMatchObject({ next: 25, limited: true, why: ['No suitable weight is available.'] })
  })

  it.each([[1.25, 14, 32.25], [1.25, 6, 27.25], [2.5, 14, 32.25]])(
    'keeps the %s kg steps relative to the actual 29.75 × %s', (inc, reps, expected) => {
      const S = state([workout('2026-01-01', [entry([row(29.75, reps)])])])
      const built = buildPlannedEntry(S, adp({ inc }), null)
      expect(built.sets.map(r => r.w)).toEqual([expected, expected, expected])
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

describe('ADP shared next weight', () => {
  const side = (w, r, patch = {}) => ({ w, r, done: true, rir: 2, ...patch })
  const pair = (l, r) => ({ w: Math.max(l.w, r.w), r: l.r + r.r, done: true, sides: { L: l, R: r } })
  const cfg = adp({ side: true, reps: 24, repsMin: 16, weight: 20 })
  const planned = plan({ reps: 24, repsMin: 16, weight: 20 })
  const target = { sets: 3, reps: 24, repsMin: 16, weight: 20, side: true }

  it('does not promote a later stronger pair past the unequal first pair', () => {
    const first = pair(side(20, 10), side(25, 12))
    const stronger = pair(side(30, 14), side(30, 13))
    const S = state([workout('2026-01-01', [entry([first, stronger], { planned, target })])])
    const before = structuredClone(S)
    expect(nextAdpPrescription(S, cfg, null)).toEqual({ policy: 'adp', kind: 'first', weight: 20 })
    expect(buildPlannedEntry(S, { ...cfg, weight: 0 }, null).sets.map(s => [s.sides.L.w, s.sides.R.w]))
      .toEqual([[0, 0], [0, 0], [0, 0]])
    expect(S).toEqual(before)
  })

  it('applies the shared next load to open limbs only', () => {
    const rows = [makeSideSet({ w: 20, r: 20 }), makeSideSet({ w: 20, r: 20 })]
    rows[0].sides.L.done = true
    const out = applyPrescription(rows, { policy: 'adp', kind: 'up', weight: 27.5 }, 2.5)
    expect(out[0].sides.L).toMatchObject({ w: 20, done: true })
    expect(out[0].sides.R.w).toBe(27.5)
    expect(out[1].sides.L.w).toBe(27.5)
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
    const marked = workout('2026-01-02', [entry([row(0, 12, { adpAnchor: true }), row(50, 12)], { planned: plan({ first: true }) })])
    expect(nextAdpPrescription(state([marked]), adp(), null).weight).toBe(50)
    expect(lastEntryForPlan(state([marked], { lastFrom: 'compatible' }), marked.entries[0])).toBeNull()
  })

  it.each([
    ['routine', true], ['any', true], ['routine', false], ['any', false],
  ])('does not borrow a different side-load meaning in %s scope (old per-side: %s)', (lastFrom, oldSide) => {
    const cfg = adp({ id: CABLE, side: !oldSide, weight: 0 })
    const old = { id: CABLE, side: oldSide, weight: 0, reps: oldSide ? 24 : 12, repsMin: oldSide ? 16 : 8 }
    const fact = oldSide ? row(50, 20, { sides: { L: row(50, 10), R: row(50, 10) } }) : row(50, 10)
    const history = workout('2026-01-01', [entry([fact], {
      id: CABLE, rid: 'A', target: target(old), planned: plan(old),
    })], { routineIds: ['A'] })
    const S = state([history], { lastFrom })
    const r = { id: 'A', ex: [cfg] }
    expect(nextAdpPrescription(S, cfg, r)).toBeNull()
    expect(buildSessionEntries(S, r)[0].sets.map(set => set.w)).toEqual([0, 0, 0])
  })

  it('opens both limbs at the shared factual load after switching policy', () => {
    const side = (w, r) => ({ w, r, done: true, rir: 2 })
    const pair = (l, r) => ({ w: Math.max(l.w, r.w), r: l.r + r.r, done: true, sides: { L: l, R: r } })
    const oldPlan = { policy: 'linear', sets: 3, reps: 24, repsMin: 16, weight: 20 }
    const oldTarget = { sets: 3, reps: 24, repsMin: 16, weight: 20, side: true }
    const old = workout('2026-01-01', [entry([pair(side(25, 10), side(25, 12))], {
      planned: oldPlan, target: oldTarget,
    })])
    const cfg = adp({ side: true, reps: 24, repsMin: 16, weight: 20 })
    const built = buildPlannedEntry(state([old]), cfg, null)
    expect(built.plan).toMatchObject({ policy: 'adp', kind: 'first', weight: 25 })
    expect(built.sets.map(r => [r.sides.L.w, r.sides.R.w])).toEqual([[25, 25], [25, 25], [25, 25]])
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

  it('does not carry an old raise across a rep-range change', () => {
    const old = state([workout('2026-01-01', [entry([row(50, 14)])])])
    expect(nextAdpPrescription(old, adp(), null).weight).toBe(55)
    expect(nextAdpPrescription(old, adp({ reps: 15, repsMin: 10 }), null).weight).toBe(50)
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

describe('ADP historical starting-load initialization', () => {
  it('opens a changed compatible plan at the last actual first work load, then progresses independently', () => {
    const oldPlan = plan({ reps: 12, repsMin: 8, weight: 20, first: true })
    const oldTarget = target({ reps: 12, repsMin: 8, weight: 20 })
    const old = workout('2026-01-01', [entry([row(20, 12)], { planned: oldPlan, target: oldTarget })], { routineIds: ['A'] })
    const cfg = adp({ reps: 10, repsMin: 6, weight: 0 })
    const r = routine('B', { reps: 10, repsMin: 6, weight: 0 })
    const S = state([old], { lastFrom: 'compatible', routines: [r] })
    expect(nextAdpPrescription(S, cfg, r, { first: true })).toMatchObject({ policy: 'adp', kind: 'first', weight: 20, weightSource: 'last_session' })
    const built = buildPlannedEntry(S, cfg, r, { first: true })
    expect(built.plan).toMatchObject({ kind: 'first', weight: 20 })
    expect(built.target).toMatchObject({ weight: 20, reps: 10 })
    expect(built.sets.filter(row => !row.warmup).map(row => row.w)).toEqual([20, 20, 20])

    const fresh = workout('2026-01-03', [entry([row(20, 10)], {
      planned: plan({ reps: 10, repsMin: 6, weight: 0, first: true }),
      target: target({ reps: 10, repsMin: 6, weight: 20 }),
    })], { routineIds: ['B'] })
    const after = state([old, fresh], { lastFrom: 'compatible', routines: [r] })
    expect(nextAdpPrescription(after, cfg, r, { first: true })).toMatchObject({ kind: 'up', weight: 22.5 })
  })

  it('uses an explicit positive plan load before the factual baseline', () => {
    const old = workout('2026-01-01', [entry([row(20, 12)], { planned: plan({ first: true }) })], { routineIds: ['A'] })
    const cfg = adp({ reps: 10, repsMin: 6, weight: 25 })
    const r = routine('B', { reps: 10, repsMin: 6, weight: 25 })
    const S = state([old], { lastFrom: 'compatible', routines: [r] })
    expect(nextAdpPrescription(S, cfg, r, { first: true })).toMatchObject({ policy: 'adp', kind: 'first', weight: 25 })
    expect(buildPlannedEntry(S, cfg, r, { first: true }).sets.map(row => row.w)).toEqual([25, 25, 25])
  })

  it('needs a valid, included exposure and otherwise waits for manual entry', () => {
    const r = routine('B', { reps: 10, repsMin: 6, weight: 0 })
    const cfg = adp({ reps: 10, repsMin: 6, weight: 0 })
    const excluded = state([workout('2026-01-01', [entry([row(20, 12)], {
      planned: plan({ first: true }), noProg: true,
    })], { routineIds: ['A'] })], { lastFrom: 'compatible', routines: [r], exWeights: { [LIFT]: 99 } })
    expect(nextAdpPrescription(excluded, cfg, r, { first: true })).toBeNull()
    expect(buildPlannedEntry(excluded, cfg, r, { first: true }).sets.map(row => row.w)).toEqual([0, 0, 0])
    expect(nextAdpPrescription(state([], { lastFrom: 'compatible', routines: [r] }), cfg, r, { first: true })).toBeNull()
    const targetless = state([workout('2026-01-01', [{
      id: LIFT, planned: plan({ first: true }), sets: [row(20, 12)],
    }], { routineIds: ['A'] })], { lastFrom: 'compatible', routines: [r] })
    expect(nextAdpPrescription(targetless, cfg, r, { first: true })).toMatchObject({ kind: 'first', weight: 20 })
  })

  it('holds a fixed rep target at the actual load and reports an unloadable inventory', () => {
    const old = workout('2026-01-01', [entry([row(20, 12)], {
      planned: plan({ first: true }), target: target(),
    })], { routineIds: ['A'] })
    const cfg = adp({ reps: 10, repsMin: 10, weight: 0 })
    const r = routine('B', { reps: 10, repsMin: 10, weight: 0 })
    const S = state([old], { lastFrom: 'compatible', routines: [r] })
    expect(nextAdpPrescription(S, cfg, r, { first: true })).toMatchObject({ kind: 'first', weight: 20 })
    const blocked = state([old], {
      lastFrom: 'compatible', routines: [r], barWeights: { [LIFT]: 0 }, plates: { kg: { 5: 0 } },
    })
    expect(nextAdpPrescription(blocked, cfg, r, { first: true })).toBeNull()
    expect(buildPlannedEntry(blocked, cfg, r, { first: true }).sets.map(row => row.w)).toEqual([0, 0, 0])
  })

  it('reads the latest actual load across an old policy and a different plan position', () => {
    const old = workout('2026-01-01', [entry([row(20, 12)], {
      planned: plan({ policy: 'double', reps: 12, repsMin: 8, weight: 20, first: true }),
      target: target({ reps: 12, repsMin: 8, weight: 20 }),
    })], { routineIds: ['A'] })
    const mismatched = workout('2026-01-02', [entry([row(22.5, 12)], { planned: plan({ first: true }) })], { routineIds: ['A'] })
    const cfg = adp({ reps: 10, repsMin: 6, weight: 0 })
    const r = routine('B', { reps: 10, repsMin: 6, weight: 0 })
    expect(nextAdpPrescription(state([old], { lastFrom: 'compatible', routines: [r] }), cfg, r, { first: true }))
      .toMatchObject({ kind: 'first', weight: 20 })
    const S = state([old, mismatched], { lastFrom: 'compatible', routines: [r] })
    expect(nextAdpPrescription(S, cfg, r, { first: false })).toMatchObject({ kind: 'first', weight: 22.5 })
    const built = buildPlannedEntry(S, cfg, r, { first: false })
    expect(built.plan).toMatchObject({ kind: 'first', weight: 22.5 })
    expect(lastEntryForPlan(S, built)).toBeNull()
  })

  it('skips the newest ineligible exposure and uses the newest eligible actual', () => {
    const side = (w, r) => ({ w, r, done: true, rir: 2 })
    const pair = (l, r) => ({ w: Math.max(l.w, r.w), r: l.r + r.r, done: true, sides: { L: l, R: r } })
    const prior = (patch = {}) => workout('2026-01-01', [entry([row(20, 12)], {
      planned: plan({ first: true, ...patch }), target: target({ first: true, ...patch }),
    })], { routineIds: ['A'] })
    const latest = (rows, patch = {}) => workout('2026-01-02', [entry(rows, {
      planned: plan({ first: true }), target: target(), ...patch,
    })], { routineIds: ['A'] })
    const cfg = adp({ reps: 10, repsMin: 6, weight: 0 })
    const r = routine('B', { reps: 10, repsMin: 6, weight: 0 })
    const open = workouts => state(workouts, { lastFrom: 'compatible', routines: [r] })
    const expectPrior = workouts => expect(nextAdpPrescription(open(workouts), cfg, r, { first: true }))
      .toMatchObject({ kind: 'first', weight: 20 })

    expectPrior([prior(), latest([row(60, 12)], { noProg: true })])
    expectPrior([prior(), latest([row(60, 12, { warmup: true })])])
    expectPrior([prior(), latest([row(60, 12, { bands: ['b-red'] })])])

    const sideCfg = adp({ reps: 24, repsMin: 16, weight: 0, side: true })
    const sideR = routine('B', { reps: 24, repsMin: 16, weight: 0, side: true })
    const sidePrior = workout('2026-01-01', [entry([pair(side(20, 8), side(20, 8))], {
      planned: plan({ reps: 16, repsMin: 12, weight: 20, side: true, first: true }),
      target: target({ reps: 16, repsMin: 12, weight: 20, side: true, first: true }),
    })], { routineIds: ['A'] })
    const ambiguous = latest([pair(side(20, 10), side(25, 12)), pair(side(30, 14), side(30, 13))])
    expect(nextAdpPrescription(state([sidePrior, ambiguous], { lastFrom: 'compatible', routines: [sideR] }), sideCfg, sideR, { first: true }))
      .toMatchObject({ kind: 'first', weight: 20 })
    const otherMeaning = latest([row(60, 12)])
    expect(nextAdpPrescription(state([sidePrior, otherMeaning], { lastFrom: 'compatible', routines: [sideR] }), sideCfg, sideR, { first: true }))
      .toMatchObject({ kind: 'first', weight: 20 })
  })

  it('keeps the recorded combined and per-side weight meanings without reinterpretation', () => {
    const combined = workout('2026-01-01', [entry([row(20, 12), row(30, 10)], {
      id: CABLE, planned: plan({ first: true }), target: target(),
    })])
    const cfg = adp({ id: CABLE, weight: 0, reps: 10, repsMin: 6 })
    const S = state([combined], { lastFrom: 'compatible' })
    expect(buildPlannedEntry(S, cfg, null, { first: true }).sets.map(r => r.w)).toEqual([20, 20, 20])
    const sideRow = (w, reps) => {
      const pair = makeSideSet({ w, r: reps * 2, done: true })
      return { ...pair, done: true, sides: { L: { ...pair.sides.L, done: true }, R: { ...pair.sides.R, done: true } } }
    }
    const sideOld = workout('2026-01-01', [entry([sideRow(7.5, 20), sideRow(12.5, 15)], {
      id: CABLE, planned: plan({ side: true, first: true, reps: 40, repsMin: 30 }),
      target: target({ side: true, reps: 40, repsMin: 30 }),
    })])
    const sideCfg = adp({ id: CABLE, side: true, sets: 2, weight: 0, reps: 60, repsMin: 40 })
    const sideBuilt = buildPlannedEntry(state([sideOld], { lastFrom: 'compatible' }), sideCfg, null, { first: true })
    expect(sideBuilt.plan.weight).toBe(7.5)
    expect(sideBuilt.sets.map(r => [r.sides.L.w, r.sides.R.w])).toEqual([[7.5, 7.5], [7.5, 7.5]])
  })

  it('rejects historical assistance at or above the current known bodyweight', () => {
    const id = '0017'
    const cfg = adp({ id, reps: 10, repsMin: 6, weight: 0 })
    const old = workout('2026-01-01', [entry([row(65, 12)], {
      id, planned: plan({ first: true, weight: 65 }), target: target({ weight: 65 }),
    })], { adpBw: 70 })
    const start = new Date('2026-01-03T10:00:00').getTime()
    const S = state([old], {
      lastFrom: 'compatible', active: { start, bw: 62 },
      bodyweight: [{ d: '2026-01-02', w: 70 }],
    })
    expect(nextAdpPrescription(S, cfg, null, { first: true })).toBeNull()
    const built = buildPlannedEntry(S, cfg, null, { first: true })
    expect(built.plan.weight).toBeUndefined()
    expect(built.sets.every(r => r.w === 0 && !r.adpZero)).toBe(true)
    const atLimit = { ...S, active: { start, bw: 65 } }
    expect(nextAdpPrescription(atLimit, cfg, null, { first: true })).toBeNull()
    const valid = { ...S, active: { start, bw: 70 } }
    expect(nextAdpPrescription(valid, cfg, null, { first: true })?.weight).toBe(65)
    const priorOnly = { ...S, active: { start }, bodyweight: [
      { d: '2026-01-02', w: 62 }, { d: '2026-01-04', w: 80 },
    ] }
    expect(nextAdpPrescription(priorOnly, cfg, null, { first: true })).toBeNull()
    const unknown = { ...S, active: { start }, bodyweight: [] }
    expect(nextAdpPrescription(unknown, cfg, null, { first: true })?.weight).toBe(65)
  })

  it('uses legal zero added weight rather than a harder plate or an unconfirmed zero', () => {
    const id = '0841'
    const cfg = adp({ id, bodyweight: false, reps: 10, repsMin: 6, weight: 0 })
    const old = workout('2026-01-01', [entry([row(2.5, 12)], {
      id, planned: plan({ first: true, weight: 2.5 }), target: target({ weight: 2.5, bodyweight: false }),
    })], { adpBw: 80 })
    const S = state([old], { lastFrom: 'compatible', plates: { kg: { 5: 2 } } })
    const built = buildPlannedEntry(S, cfg, null, { first: true })
    expect(built.plan).toMatchObject({ policy: 'adp', kind: 'first', weight: 0 })
    expect(built.sets.every(r => r.w === 0 && r.adpZero === true && !r.done)).toBe(true)
  })

  it('keeps a proven zero and puts the factual load on the current inventory', () => {
    const assisted = '0017'
    const zero = workout('2026-01-01', [entry([row(0, 12, { adpZero: true })], {
      id: assisted, planned: plan({ weight: 0, first: true }), target: target({ weight: 0 }),
    })], { adpBw: 80 })
    const zeroCfg = adp({ id: assisted, reps: 10, repsMin: 6, weight: 0 })
    const zeroBuilt = buildPlannedEntry(state([zero], { lastFrom: 'compatible' }), zeroCfg, null, { first: true })
    expect(zeroBuilt.plan).toMatchObject({ policy: 'adp', kind: 'first', weight: 0, reps: 6, sets: 3 })
    expect(zeroBuilt.sets.filter(row => !row.warmup).map(row => [row.w, row.r, row.adpZero]))
      .toEqual([[0, 6, true], [0, 6, true], [0, 6, true]])
    const unproven = workout('2026-01-02', [entry([row(0, 12)], {
      id: assisted, planned: plan({ weight: 0, first: true }), target: target({ weight: 0 }),
    })], { adpBw: 80 })
    expect(nextAdpPrescription(state([unproven], { lastFrom: 'compatible' }), zeroCfg, null, { first: true })).toBeNull()

    const bellOld = workout('2026-01-01', [entry([row(40, 12)], {
      id: BELL, planned: plan({ weight: 40, first: true }), target: target({ weight: 40 }),
    })])
    const bellCfg = adp({ id: BELL, reps: 10, repsMin: 6, weight: 0 })
    const bells = state([bellOld], { lastFrom: 'compatible', dumbbells: { kg: { weights: [15, 20] } } })
    expect(nextAdpPrescription(bells, bellCfg, null, { first: true })).toMatchObject({ kind: 'first', weight: 20 })
    expect(buildPlannedEntry(bells, bellCfg, null, { first: true }).sets.map(row => row.w)).toEqual([20, 20, 20])

    const heavier = { ...bells, dumbbells: { kg: { weights: [45, 50] } }, exWeights: { [BELL]: { w: 50 } } }
    expect(nextAdpPrescription(heavier, bellCfg, null, { first: true })).toBeNull()
    const manual = buildPlannedEntry(heavier, bellCfg, null, { first: true })
    expect(manual.plan.weight).toBeUndefined()
    expect(manual.sets.map(row => row.w)).toEqual([0, 0, 0])
    expect(manual.sets.every(row => !row.adpZero)).toBe(true)
  })
})

describe('ADP confirmed higher working load', () => {
  const base = { reps: 10, repsMin: 6, weight: 20 }
  const cfg = (patch = {}) => adp({ ...base, ...patch })
  const exposure = (rows, patch = {}, id = LIFT, wpatch = {}) => workout('2026-01-01', [entry(rows, {
    id, planned: plan({ ...base, ...patch }), target: target({ ...base, ...patch }),
  })], wpatch)
  const next = (rows, patch = {}, extra = {}) => nextAdpPrescription(state([exposure(rows, patch)], extra), cfg(patch), null)

  it.each([5, 4])('leaves the ordinary 22.5 when a heavier set misses the prescribed MIN (%s reps)', reps => {
    expect(next([row(20, 10), row(30, reps)])).toMatchObject({ kind: 'up', weight: 22.5 })
  })

  it.each([[6, 30], [10, 32.5], [15, 35]])('confirms or increases a heavier set at %s reps to %s', (reps, expected) => {
    const S = state([exposure([row(20, 10), row(30, reps)])])
    expect(nextAdpPrescription(S, cfg(), null)).toEqual({ policy: 'adp', kind: 'up', weight: expected })
    expect(buildPlannedEntry(S, cfg(), null).sets.filter(row => !row.warmup).map(row => row.w)).toEqual([expected, expected, expected])
  })

  it('takes the highest qualifying demonstrated load and ignores lower or exhausted ones', () => {
    expect(next([row(20, 10), row(15, 20), row(27.5, 8), row(32.5, 6), row(30, 6), row(35, 5)]))
      .toMatchObject({ kind: 'up', weight: 32.5 })
  })

  it('confirms only an equal completed pair, not unequal loads or a missing side', () => {
    const side = (w, r, done = true) => ({ w, r, done, rir: 2 })
    const pair = (l, r, done = true) => ({ w: Math.max(l.w, r.w), r: l.r + r.r, done, sides: { L: l, R: r } })
    const sideCfg = { reps: 20, repsMin: 12, side: true }
    const sideNext = rows => nextAdpPrescription(state([exposure(rows, sideCfg)]), cfg(sideCfg), null)
    const anchor = pair(side(20, 10), side(20, 10))
    expect(sideNext([anchor, pair(side(30, 6), side(30, 7))])).toMatchObject({ kind: 'up', weight: 30 })
    expect(sideNext([anchor, pair(side(30, 6), side(32.5, 6))])).toMatchObject({ kind: 'up', weight: 22.5 })
    expect(sideNext([anchor, pair(side(30, 6), side(30, 6, false), false)])).toMatchObject({ kind: 'up', weight: 22.5 })
  })

  it('moves assistance and added weight in their own directions', () => {
    const assistedNext = rows => nextAdpPrescription(
      state([exposure(rows, { ...base, weight: 30, inc: 2.5 }, '0017', { adpBw: 80 })], { active: { start: 1, bw: 80 } }),
      adp({ ...base, id: '0017', weight: 30, inc: 2.5 }), null)
    expect(assistedNext([row(30, 10)])).toMatchObject({ kind: 'up', weight: 27.5 })
    expect(assistedNext([row(30, 10), row(25, 6)])).toMatchObject({ kind: 'up', weight: 25 })
    expect(assistedNext([row(30, 10), row(35, 10)])).toMatchObject({ kind: 'up', weight: 27.5 })

    const weightedNext = rows => nextAdpPrescription(
      state([exposure(rows, { ...base, weight: 5, inc: 2.5 }, '0841', { adpBw: 80 })], { active: { start: 1, bw: 80 } }),
      adp({ ...base, id: '0841', weight: 5, inc: 2.5 }), null)
    expect(weightedNext([row(5, 10)])).toMatchObject({ kind: 'up', weight: 7.5 })
    expect(weightedNext([row(5, 10), row(10, 6)])).toMatchObject({ kind: 'up', weight: 10 })
    expect(weightedNext([row(5, 10), row(2.5, 10)])).toMatchObject({ kind: 'up', weight: 7.5 })
    expect(weightedNext([row(5, 10), row(10, 5)])).toMatchObject({ kind: 'up', weight: 7.5 })
  })

  it('opens a proven zero from positive help at the original MIN and set count without climbing', () => {
    const assistedNext = rows => nextAdpPrescription(
      state([exposure(rows, { ...base, weight: 30, inc: 2.5 }, '0017', { adpBw: 80 })], { active: { start: 1, bw: 80 } }),
      adp({ ...base, id: '0017', weight: 30, inc: 2.5 }), null)
    const zeroRows = [row(30, 10), row(0, 6, { adpZero: true })]
    expect(assistedNext(zeroRows)).toEqual({ policy: 'adp', kind: 'up', weight: 0, reps: 6, sets: 3 })
    const built = buildPlannedEntry(state([exposure(zeroRows, { ...base, weight: 30, inc: 2.5 }, '0017', { adpBw: 80 })],
      { active: { start: 1, bw: 80 } }), adp({ ...base, id: '0017', weight: 30, inc: 2.5 }), null)
    expect(built.sets.filter(row => !row.warmup).map(row => [row.w, row.r, row.adpZero === true]))
      .toEqual([[0, 6, true], [0, 6, true], [0, 6, true]])
    expect(assistedNext([row(30, 10), row(0, 6)])).toMatchObject({ kind: 'up', weight: 27.5 })
    expect(assistedNext([row(30, 10), row(0, 5, { adpZero: true })])).toMatchObject({ kind: 'up', weight: 27.5 })
  })

  it('uses the current inventory at or below the demonstrated load, never a heavier one', () => {
    const bellCfg = { reps: 10, repsMin: 6, weight: 20 }
    const bells = (rows, weights) => nextAdpPrescription(
      state([exposure(rows, bellCfg, BELL)], { dumbbells: { kg: { weights } } }),
      cfg({ ...bellCfg, id: BELL }), null)
    expect(bells([row(20, 10), row(32.5, 6)], [20, 27.5, 30])).toMatchObject({ kind: 'up', weight: 30 })
    expect(bells([row(20, 10), row(30, 6)], [20])).toMatchObject({ kind: 'hold', weight: 20 })
  })
})

it.each(['routine', 'any'])('chooses the compatible load meaning in one repeated workout (%s)', lastFrom => {
  const cfg = { id: '0289', mode: 'reps', side: true, sets: 3, reps: 16, repsMin: 12, weight: 0, inc: 2.5, prog: 'adp' }
  const good = { id: cfg.id, rid: 'routine001', target: cfg, planned: { ...cfg, policy: 'adp' },
    sets: [{ w: 30, r: 16, rir: 2, done: true, sides: { L: { w: 30, r: 8, rir: 2, done: true }, R: { w: 30, r: 8, rir: 2, done: true } } }] }
  const bad = { ...good, target: { ...cfg, side: false }, sets: [{ w: 40, r: 8, rir: 2, done: true }] }
  const routine = { id: 'routine001', name: 'Legs', ex: [cfg] }
  const w = { id: 'history', d: '2026-01-01', routineIds: [routine.id], entries: [good] }
  const S = { unit: 'kg', lastFrom, workouts: [w], routines: [routine] }
  expect(nextAdpPrescription(S, cfg, routine)?.weight).toBe(32.5)
  w.entries = [bad, good]
  expect(nextAdpPrescription(S, cfg, routine)?.weight).toBe(32.5)
})

it('uses targetless positive bilateral import as factual seed only', () => {
  const cfg = adp({ weight: 0 })
  const old = { id: LIFT, sets: [row(50, 10)] }
  const S = state([workout('2026-01-01', [old])], { lastFrom: 'compatible' })
  expect(nextAdpPrescription(S, cfg, null, { first: true })).toMatchObject({ kind: 'first', weight: 50, weightSource: 'last_session' })
  expect(old.target).toBeUndefined()
  const ambiguous = { id: BELL, sets: [row(50, 10)] }
  expect(nextAdpPrescription(state([workout('2026-01-01', [ambiguous])], { lastFrom: 'compatible' }), adp({ id: BELL, weight: 0 }), null, { first: true })).toBeNull()
})

it('does not let later zero-help sets cancel the first-set need for assistance', () => {
  const cfg = adp({ id: '0017', weight: 0, reps: 10, repsMin: 6, inc: 2.5 })
  const rows = [5, 8, 8].map(r => row(0, r, { adpZero: true }))
  const S = state([workout('2026-01-01', [entry(rows, { id: cfg.id, target: cfg, planned: plan(cfg) })], { adpBw: 80 })], { active: { start: 1, bw: 80 } })
  expect(nextAdpPrescription(S, cfg, null)?.weight).toBe(2.5)
})

it('requires zero evidence for assisted opening forecasts', () => {
  const cfg = adp({ id: '0017', weight: 0, reps: 10, repsMin: 6 })
  const start = Date.UTC(2026, 11, 3)
  const workouts = [1, 2].map((days, i) => ({ id: 'old'+i, start: start - days*86400000, adpBw: 80, entries: [entry([row(0, 8)], { id: cfg.id, target: cfg, planned: { policy: 'double' } })] }))
  const S = state(workouts, { active: { start, bw: 80 } })
  expect(estimatedOpeningLoad(S, cfg, 8)).toBeNull()
  workouts.forEach(w => { w.entries[0].sets[0].adpZero = true })
  expect(estimatedOpeningLoad(S, cfg, 8)).toBeCloseTo(0)
})

it('suppresses an ADP next preview only when a valid same-day native target overrides the slot', () => {
  const cfg = adp({ weight: 50, reps: 10, repsMin: 6 })
  const r = routine('R', cfg)
  const w = workout('2026-01-01', [entry([row(50, 10)], { rid: r.id, target: cfg, planned: plan({ ...cfg, first: true }) })], { id: 'w', routineIds: [r.id] })
  const S = state([w], { routines: [r], lastFrom: 'compatible', active: { d: '2026-01-02', start: Date.UTC(2026, 0, 2) } })
  const target = { rid: r.id, d: S.active.d, unit: 'kg', ex: [{ id: cfg.id, rows: [{ w: 40, r: 6 }] }] }
  expect(finishCompare(S, w)[0].next.w).toBe(52.5)
  S.sessionTargets = { t: target }
  expect(buildSessionEntries(S, r)[0].sets[0]).toMatchObject({ w: 40, r: 6 })
  expect(finishCompare(S, w)[0].next).toBeNull()
  S.sessionTargets.t = { ...target, used: 'prior' }
  expect(finishCompare(S, w)[0].next.w).toBe(52.5)
  S.sessionTargets.t = { ...target, d: '2026-01-03' }
  expect(finishCompare(S, w)[0].next.w).toBe(52.5)
  S.sessionTargets.t = { ...target, unit: 'invalid' }
  expect(finishCompare(S, w)[0].next.w).toBe(52.5)
})
