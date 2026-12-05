import { describe, expect, it } from 'vitest'
import { applyAdpLiveWeights, applyPrescription, nextAdpPrescription, stampAdpAnchor, stampAdpExposure } from './progression.js'
import { bodyLoadOf } from './bw-load.js'
import { buildSessionEntries } from './session-start.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { EXDB } from './exercises.js'
import { storedWeight, viewRow } from './ex-unit.js'
import { convertStateUnit } from './units.js'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'

const assisted = '0017'
const weighted = '0841'
const goal = { rirMin: 0, rirMax: 2 }
const config = (id = assisted, extra = {}) => ({ id, prog: 'adp', sets: 3, reps: 12, repsMin: 8, weight: 30, inc: 2.5, ...extra })
const row = (w, r, extra = {}) => ({ w, r, done: true, ...extra })
const entry = (id, rows, configExtra = {}, targetExtra = {}) => {
  const cfg = config(id, configExtra)
  return { id, target: { ...cfg, ...targetExtra }, planned: { ...cfg, policy: 'adp', adpGoal: goal }, sets: rows }
}
const history = (e, bw, extra = {}) => ({ unit: 'kg', targetRirEnabled: true, workouts: [{ d: '2026-12-02', adpBw: bw, entries: [e] }], ...extra })
const next = (e, bw, cfg = config(e.id)) => nextAdpPrescription(history(e, bw), cfg, null)
const active = (e, bw, extra = {}) => ({ unit: 'kg', targetRirEnabled: true, active: { id: 'w', adpBw: bw, entries: [e] }, ...extra })
const apply = s => { for (const e of s.active.entries) stampAdpAnchor(e); applyAdpLiveWeights(s) }
const open = (w, extra = {}) => row(w, 12, { done: false, ...extra })

describe('ADP body-load native integration', () => {
  it.each([
    [6, 2, 35, 35],
    [10, 2, 30, 30],
    [12, 0, 30, 30],
    [12, 2, 30, 27.5],
    [14, 2, 25, 25],
  ])('T53: frozen net assistance at %s reps and RIR %s', (r, rir, remaining, following) => {
    expect(bodyLoadOf(assisted)).toEqual({ share: 1, assisted: true })
    const e = entry(assisted, [row(30, r, { rir }), open(30), open(30, { weightOrigin: 'manual' })])
    const s = active(e, 80, { bodyweight: [{ d: '2026-12-03', w: 120 }] })
    apply(s)
    expect(e.sets.map(x => x.w)).toEqual([30, remaining, 30])
    const finished = { ...e, sets: e.sets.filter(x => x.done) }
    expect(nextAdpPrescription(history(finished, 80, { bodyweight: [{ d: '2026-12-03', w: 120 }] }), config(), null)?.weight).toBe(following)
    e.sets[0].done = false
    apply(s)
    expect(e.sets.map(x => x.w)).toEqual([30, 30, 30])
  })

  it('T54: missing frozen BW uses a single inverse assistance step', () => {
    const e = entry(assisted, [row(30, 6), open(30)])
    apply(active(e, 0))
    expect(e.sets[1].w).toBe(32.5)
    expect(next(e, undefined)?.weight).toBe(32.5)
  })

  it.each([[assisted, 30, 35, 32.5], [weighted, 5, 0, 2.5]])(
    'uses recorded legacy BW for %s but preserves explicitly unknown frozen evidence',
    (id, weight, expected, fallback) => {
      const e = entry(id, [row(weight, 6, { rir: 2 })], { weight })
      const c = config(id, { weight })
      const w = { id: 'legacy', d: '2026-12-02', start: 1, end: 2, bw: 80, entries: [e] }
      const S = { unit: 'kg', targetRirEnabled: true, workouts: [w], bodyweight: [{ d: '2026-12-01', w: 200 }] }
      expect(nextAdpPrescription(S, c, null)?.weight).toBe(expected)
      expect(w).not.toHaveProperty('adpBw')
      for (const unknown of [0, null]) {
        w.adpBw = unknown
        expect(nextAdpPrescription(S, c, null)?.weight).toBe(fallback)
      }
      delete w.adpBw
      delete w.bw
      expect(nextAdpPrescription(S, c, null)?.weight).toBe(fallback)
    })
  it('does not reinterpret a legacy ADP exposure when its editable BW changes', () => {
    const e = entry(assisted, [row(30, 6, { rir: 2 })])
    const w = { id: 'legacy-edit', d: '2026-12-02', start: 1, end: 2, bw: 80, entries: [e] }
    const S = { unit: 'kg', targetRirEnabled: true, workouts: [w] }
    expect(nextAdpPrescription(S, config(), null)?.weight).toBe(35)
    editCompletedSession(S, w.id)
    S.active.bw = 200
    const saved = saveWorkoutEdit(S, 40)
    expect(saved.bw).toBe(200)
    expect(saved.adpBw).toEqual({ value: 80, unit: 'kg' })
    expect(nextAdpPrescription(S, config(), null)?.weight).toBe(35)
  })

  it('selects a saved-edit anchor against the original legacy check-in', () => {
    const e = entry(assisted, [row(90, 12, { rir: 2 }), row(30, 6, { rir: 2 })])
    const w = { id: 'legacy-anchor', d: '2026-12-02', start: 1, end: 2, bw: 80, entries: [e] }
    const S = { unit: 'kg', targetRirEnabled: true, workouts: [w] }
    editCompletedSession(S, w.id)
    S.active.bw = 200
    stampAdpExposure(S.active, null, true, S)
    expect(S.active.entries[0].sets.map(r => r.adpAnchor === true)).toEqual([false, true])
    const saved = saveWorkoutEdit(S, 40)
    expect(saved.adpBw).toEqual({ value: 80, unit: 'kg' })
    expect(nextAdpPrescription(S, config(), null)?.weight).toBe(35)
  })

  it('retains frozen unknown when a legacy check-in is added during a saved edit', () => {
    const e = entry(assisted, [row(30, 6, { rir: 2 })])
    const w = { id: 'legacy-unknown', d: '2026-12-02', start: 1, end: 2, bw: null, entries: [e] }
    const S = { unit: 'kg', targetRirEnabled: true, workouts: [w] }
    editCompletedSession(S, w.id)
    S.active.bw = 80
    const saved = saveWorkoutEdit(S, 40)
    expect(saved.bw).toBe(80)
    expect(saved.adpBw).toEqual({ value: 0, unit: 'kg' })
    expect(nextAdpPrescription(S, config(), null)?.weight).toBe(32.5)
  })

  it('T54: a native assisted movement without a full-body model uses one step in live and history', () => {
    const id = '3235'
    const cfg = config(id, { inc: 5 })
    expect(bodyLoadOf(id)?.share).not.toBe(1)
    const e = entry(id, [row(30, 15), open(30)], { inc: 5 })
    const s = active(e, 80)
    apply(s)
    expect(e.sets[1].w).toBe(25)
    expect(next(e, 80, cfg)).toMatchObject({ weight: 25 })
    e.sets[0].done = false
    apply(s)
    expect(e.sets[1].w).toBe(30)
  })

  it('T58: a positive-assistance exposure that reaches zero starts at the original minimum', () => {
    const e = entry(assisted, [row(2.5, 12)], { weight: 2.5 })
    expect(next(e, 80, config(assisted, { weight: 2.5 }))).toMatchObject({ weight: 0, reps: 8, sets: 3 })
  })

  it('T58: rep and set climb requires every prescribed actual zero and the effective anchor', () => {
    const z = (r, fields) => row(0, r, { adpZero: true, ...fields })
    const e = entry(assisted, [z(8), z(8), z(8)], {}, { weight: 0, reps: 8 })
    expect(next(e, 80)).toMatchObject({ weight: 0, reps: 9 })
    e.sets[2].r = 7
    expect(next(e, 80)).toMatchObject({ weight: 0, reps: 8, kind: 'hold' })
    e.sets[2] = row(0, 8)
    expect(next(e, 80)).toMatchObject({ weight: 0, reps: 8, kind: 'hold' })
    e.target.reps = 12
    e.sets = [z(12), z(12), z(12)]
    expect(next(e, 80)).toMatchObject({ weight: 0, reps: 8, sets: 4 })
    e.sets[0].rir = 0
    expect(next(e, 80)).toMatchObject({ weight: 0, reps: 12, kind: 'hold' })
    e.sets[0].rir = 2
    e.target.sets = 6
    e.sets = Array.from({ length: 6 }, () => z(12))
    expect(next(e, 80)).toMatchObject({ weight: 0, reps: 12, sets: 6, kind: 'hold' })
  })

  it('T59/T60: below original MIN returns help, later misses alone do not', () => {
    const e = entry(assisted, [row(0, 6, { adpZero: true }), open(0)], {}, { weight: 0, reps: 10, sets: 4 })
    apply(active(e, 80))
    expect(e.sets[1].w).toBe(7.5)
    expect(next(e, 80)).toMatchObject({ weight: 7.5 })
    expect(next(e, 0)).toMatchObject({ weight: 2.5 })
    e.sets = [row(0, 10, { adpZero: true }), row(0, 8, { adpZero: true }), row(0, 6, { adpZero: true })]
    expect(next(e, 80)).toMatchObject({ weight: 0, reps: 10, kind: 'hold' })
    const renewed = entry(assisted, [row(2.5, 12)], {}, { weight: 2.5 })
    expect(next(renewed, 80)).toMatchObject({ weight: 0, reps: 8, sets: 3 })
  })

  it('T68: weighted full-body zero remains ordinary ADP', () => {
    expect(bodyLoadOf(weighted)).toEqual({ share: 1, assisted: false })
    const cfg = config(weighted, { weight: 5 })
    const e = entry(weighted, [row(5, 6), open(5)], { weight: 5 })
    apply(active(e, 80))
    expect(e.sets[1].w).toBe(0)
    expect(next(e, 80, cfg)).toMatchObject({ weight: 0 })
    e.sets = [row(0, 6, { adpZero: true })]
    expect(next(e, 80, cfg)).toMatchObject({ weight: 0, limited: true })
    e.sets[0].r = 12
    expect(next(e, 80, cfg)).toMatchObject({ weight: 2.5 })
    expect(next(e, 80, cfg)?.sets).toBeUndefined()
    e.sets = [row(0, 14, { adpZero: true }), open(0)]
    apply(active(e, 80))
    expect(e.sets[1].w).toBe(7.5)
  })

  it('ignores ambiguous zero even in a supported body-load mode', () => {
    const e = entry(assisted, [row(0, 12), open(30)])
    apply(active(e, 80))
    expect(e.sets[0].adpAnchor).not.toBe(true)
    expect(e.sets[1].w).toBe(30)
    expect(next(e, 80)).toMatchObject({ kind: 'first', weight: 30 })
  })

  it('uses the pinned exercise unit for both resistance components', () => {
    const exUnit = { [assisted]: { unit: 'lb' } }
    const S = { unit: 'kg', exUnit }
    const w = storedWeight(S, assisted, 60), bw = storedWeight(S, assisted, 180), inc = storedWeight(S, assisted, 5)
    const cfg = config(assisted, { weight: w, inc })
    const e = entry(assisted, [row(w, 14), open(w)], { weight: w, inc })
    const s = active(e, bw, { exUnit })
    apply(s)
    expect(viewRow(S, assisted, e.sets[1]).w).toBe(50)
    expect(nextAdpPrescription(history(e, bw, { exUnit }), cfg, null)?.weight).toBe(50)
  })
})

describe('ADP body-load boundaries and independent limbs', () => {
  it('does not advance a supported exercise through an explicit unsupported plan', () => {
    const partial = EXDB.find(e => e.eq === 'weighted' && /push.up/i.test(e.n)).id
    expect(nextAdpPrescription(history(entry(partial, [row(5, 14)]), 80), config(partial), null)).toBeNull()
    const e = entry(weighted, [row(5, 14), open(5)], { bodyweight: true })
    apply(active(e, 80))
    expect(e.sets[1].w).toBe(5)
    expect(next(e, 80, config(weighted, { bodyweight: true }))).toBeNull()
  })

  it('preserves exclusions and scheduled overrides', () => {
    const e = entry(assisted, [row(30, 6), open(30)])
    e.planned.sessionTarget = true
    apply(active(e, 80))
    expect(e.sets[1].w).toBe(30)
    expect(next(e, 80)).toMatchObject({ kind: 'first', weight: 30 })
  })

  it('requires evidence on each zero limb, not the aggregate', () => {
    const c = config(weighted, { side: true, reps: 24, repsMin: 16, weight: 5 })
    const pair = (L, R, done = true) => ({ w: Math.max(L.w,R.w), r: L.r + R.r, sides: { L,R }, done })
    const e = entry(weighted, [pair(row(0, 12), row(5, 10)), pair(open(5), open(5), false)], c)
    apply(active(e, 80))
    expect(e.sets[0].adpAnchor).not.toBe(true)
    expect(e.sets[1].sides.L.w).toBe(5)
    e.sets[0].sides.L.adpZero = true
    apply(active(e, 80))
    expect(e.sets[0].adpAnchor).toBe(true)
    expect(e.sets[1].sides.L.w).toBe(0)
    expect(e.sets[1].sides.R.w).toBe(5)
    expect(next(e, 80, c)).toMatchObject({ sides: { L: { weight: 2.5 }, R: { weight: 5 } } })
  })

  it('does not borrow an inverse-assistance raise across a change to ordinary load', () => {
    const e = entry(assisted, [row(30, 14)])
    expect(next(e, 80, config(assisted, { assisted: false, weight: 30 }))).toMatchObject({ kind: 'first', weight: 30 })
  })
})

it('keeps the original verified zero reversible without making a positive recommendation a zero fact', () => {
  const e = entry(assisted, [row(0, 6, { adpZero: true }), open(0, { adpZero: true })])
  const s = active(e, 80)
  apply(s)
  expect(e.sets[1].w).toBe(7.5)
  expect(e.sets[1]).not.toHaveProperty('adpZero')
  expect(e.sets[1].adpWeight).toMatchObject({ before: 0, after: 7.5, beforeZero: true })
  e.sets[0].done = false
  apply(s)
  expect(e.sets[1]).toMatchObject({ w: 0, adpZero: true })
  expect(e.sets[1]).not.toHaveProperty('adpWeight')
})


describe('intended zero is not a completed fact until the row is logged', () => {
  it('marks a legal live zero, accepts it only after logging, and restores an unknown prior zero on undo', () => {
    const e = entry(weighted, [row(5, 6), open(0), open(5)], { weight: 5 })
    const s = active(e, 80)
    apply(s)
    expect(e.sets[1]).toMatchObject({ w: 0, done: false, adpZero: true, adpWeight: { before: 0, after: 0 } })
    expect(e.sets[2]).toMatchObject({ w: 0, done: false, adpZero: true })
    expect(e.sets[1]).not.toHaveProperty('adpAnchor')
    e.sets[0].done = false
    apply(s)
    expect(e.sets[1]).toMatchObject({ w: 0, done: false })
    expect(e.sets[1]).not.toHaveProperty('adpZero')
    expect(e.sets[2]).toMatchObject({ w: 5, done: false })
    expect(e.sets[2]).not.toHaveProperty('adpZero')
    e.sets[0].done = true
    apply(s)
    e.sets[1].done = true
    e.sets[1].r = 12
    e.sets[0].done = false
    apply(s)
    expect(e.sets[1]).toMatchObject({ w: 0, done: true, adpAnchor: true, adpZero: true })
    expect(e.sets[2].w).toBe(0)
  })

  it('makes a deliberate history prescription usable without copying old logged evidence', () => {
    const e = entry(assisted, [row(2.5, 12)], { weight: 2.5 })
    const p = next(e, 80, config(assisted, { weight: 2.5 }))
    const rows = applyPrescription([open(2.5)], p)
    expect(rows).toHaveLength(3)
    for (const r of rows) expect(r).toMatchObject({ w: 0, r: 8, done: false, adpZero: true })
    const first = { ...e, target: { ...e.target, weight: 0, reps: 8 }, sets: rows }
    const s = active(first, 80)
    apply(s)
    expect(first.sets.some(r => r.adpAnchor)).toBe(false)
    first.sets[0].done = true
    apply(s)
    expect(first.sets[0].adpAnchor).toBe(true)
    first.sets.forEach(r => { r.done = true })
    const following = next(first, 80, config(assisted, { weight: 2.5 }))
    expect(following).toMatchObject({ weight: 0, reps: 9 })
    expect(following.sets ?? first.target.sets).toBe(3)
  })

  it('never marks an unrelated policy or programme zero, and clears stale proof when replacing load', () => {
    expect(applyPrescription([open(5)], { policy: 'double', kind: 'hold', weight: 0 })[0]).not.toHaveProperty('adpZero')
    expect(applyPrescription([open(5)], { policy: 'adp', kind: 'programme', weight: 0 })[0]).not.toHaveProperty('adpZero')
    expect(applyPrescription([open(0, { adpZero: true })], { policy: 'adp', kind: 'up', weight: 5 })[0]).not.toHaveProperty('adpZero')
    expect(applyPrescription([open(0, { adpZero: true })], { policy: 'double', kind: 'hold', weight: 0 })[0]).not.toHaveProperty('adpZero')
  })

  it('does not copy proof from a completed row when a native prescription grows the plan', () => {
    const factual = row(0, 8, { repEntered: { set: true }, adpReps: { manual: true }, at: 12, eat: 20, note: 'last set',
      adpZero: true, adpEffort: true, adpAnchor: true })
    const rows = applyPrescription([factual], { policy: 'double', kind: 'hold', sets: 2 })
    expect(rows[0]).toEqual(factual)
    expect(rows[1]).toMatchObject({ done: false, w: 0 })
    for (const key of ['adpZero', 'adpEffort', 'adpAnchor']) expect(rows[1]).not.toHaveProperty(key)
    expect(rows[1]).toEqual({ w: 0, r: 8, done: false })
  })

  it('prescribes zero independently to only the correct limb', () => {
    const pair = { w: 5, r: 16, done: false, sides: { L: open(5, { r: 8 }), R: open(5, { r: 8 }) } }
    const [r] = applyPrescription([pair], { policy: 'adp', kind: 'hold', sides: { L: { weight: 0 }, R: { weight: 5 } } })
    expect(r.sides.L).toMatchObject({ w: 0, adpZero: true, done: false })
    expect(r.sides.R).not.toHaveProperty('adpZero')
    expect(r).not.toHaveProperty('adpZero')
  })
})


describe('ADP through the native session builder and finish', () => {
  const routine = cfg => ({ id: 'routine', ex: [cfg] })
  const build = (s, cfg) => buildSessionEntries(s, routine(cfg))[0]
  const complete = (e, n, bw = 80) => buildCompletedWorkout({
    id: 'done', d: '2026-12-03', start: 1000, adpBw: bw,
    routineIds: ['routine'], entries: [{ ...e, sets: e.sets.map(r => ({ ...r, done: true, r: n })) }],
  }, { end: 2000 })

  it('starts from legal zero after positive assistance and advances the next real session', () => {
    const cfg = config(assisted, { weight: 2.5 })
    const previous = entry(assisted, [row(2.5, 12)], { weight: 2.5 })
    const s = history(previous, 80)
    const e = build(s, cfg)
    expect(e.planned).toMatchObject({ policy: 'adp', adpGoal: goal, reps: 12, repsMin: 8 })
    expect(e.target).toMatchObject({ weight: 0, reps: 8, sets: 3 })
    expect(e.sets).toHaveLength(3)
    expect(e.sets.every(r => r.w === 0 && r.adpZero && !r.done)).toBe(true)
    const done = complete(e, 8)
    expect(done.adpBw).toBe(80)
    expect(done.entries[0].sets.every(r => r.done && r.adpZero)).toBe(true)
    const next = build({ ...s, workouts: [...s.workouts, done] }, cfg)
    expect(next.target).toMatchObject({ weight: 0, reps: 9, sets: 3 })
    expect(next.sets.every(r => r.r === 9 && r.w === 0 && r.adpZero && !r.done)).toBe(true)
  })

  it('uses the frozen mode on mid-session rebuilds and new slots', () => {
    const cfg = config(assisted)
    const e = entry(assisted, [row(30, 12, { rir: 0 })])
    const s = history(e, 80, { targetRirEnabled: false, active: { id: 'current', adpTargetRirEnabled: true } })
    const full = build(s, cfg)
    expect(full.planned.adpGoal).toEqual(goal)
    expect(full.target.weight).toBe(30)
    const simplified = build({ ...s, targetRirEnabled: true, active: { id: 'current', adpTargetRirEnabled: false } }, cfg)
    expect(simplified.planned.adpGoal).toBeNull()
  })

  it('does not borrow an unrelated load when no eligible anchor exists', () => {
    const cfg = config(weighted, { weight: 0 })
    const e = entry(weighted, [row(0, 12), row(20, 0)], { weight: 0 })
    const s = history(e, 80, { exWeights: { [weighted]: 30 } })
    const fresh = build(s, cfg)
    expect(fresh.planned.policy).toBe('adp')
    expect(fresh.sets.every(r => !r.w && !r.adpZero)).toBe(true)
  })

  it('does not mark excluded routines or unsupported exercises as a zero recommendation', () => {
    const cfg = config(assisted, { weight: 2.5 })
    const s = history(entry(assisted, [row(2.5, 12)], { weight: 2.5 }), 80)
    const [excluded] = buildSessionEntries(s, { ...routine(cfg), excludeFromProgression: true })
    expect(excluded.noProg).toBe(true)
    expect(excluded.sets.every(r => !r.adpZero)).toBe(true)
    const plain = build({ unit: 'kg', workouts: [] }, config('0841', { bodyweight: true, weight: 0 }))
    expect(plain.planned.policy).toBe('off')
    expect(plain.sets.every(r => !r.adpZero)).toBe(true)
  })
})

it('drops unfinished zero intent on leaving ADP but preserves completed zero facts', () => {
  const e = entry(assisted, [row(0, 6, { adpZero: true }), open(0, { adpZero: true })])
  const s = active(e, 80)
  apply(s)
  expect(e.sets[1].adpWeight).toMatchObject({ before: 0, after: 7.5, beforeZero: true })
  e.planned.policy = 'double'
  apply(s)
  expect(e.sets[0]).toMatchObject({ done: true, w: 0, adpZero: true })
  expect(e.sets[1].w).toBe(0)
  expect(e.sets[1]).not.toHaveProperty('adpZero')
  expect(e.sets[1]).not.toHaveProperty('adpWeight')
})

it('keeps verified and unknown zero baselines distinct across a kg/lb switch and undo', () => {
  const e = entry(assisted, [row(0, 6, { adpZero: true }), open(0, { adpZero: true }), open(0)])
  const s = active(e, 80)
  apply(s)
  const lb = convertStateUnit(s, 'lb')
  const rows = lb.active.entries[0].sets
  expect(rows[1].adpWeight).toMatchObject({ before: 0, after: rows[1].w, beforeZero: true })
  expect(rows[2].adpWeight).not.toHaveProperty('beforeZero')
  expect(rows[2].adpWeight.before).toBe(0)
  rows[0].done = false
  apply(lb)
  expect(rows[0].w).toBe(0)
  const restored = lb.active.entries[0].sets
  expect(restored[1]).toMatchObject({ w: 0, adpZero: true })
  expect(restored[2].w).toBe(0)
  expect(restored[2]).not.toHaveProperty('adpZero')
})

it('a completed row with unknown native numbers is not an anchor, even with positive load', () => {
  const e = entry(assisted, [row(30, 15, { adpUnverified: true }), open(30)])
  const s = active(e, 80)
  apply(s)
  expect(e.sets[0].adpAnchor).not.toBe(true)
  expect(e.sets[1].w).toBe(30)
  expect(next(e, 80)).toMatchObject({ kind: 'first', weight: 30 })
  const saved = buildCompletedWorkout({ ...s.active, d: '2026-12-03', start: 1 })
  expect(saved.entries[0].sets[0].adpUnverified).toBe(true)
})

describe('known assisted resistance validity', () => {
  it.each([80, 85])('skips invalid help %s before selecting or prescribing from an anchor', w => {
    const bad = entry(assisted, [row(w, 12)])
    expect(next(bad, 80)).toMatchObject({ kind: 'first', weight: 30 })
    const e = entry(assisted, [row(w, 12), row(30, 14), open(30)])
    const s = active(e, 80)
    stampAdpAnchor(e, 80)
    applyAdpLiveWeights(s)
    expect(e.sets[0]).not.toHaveProperty('adpAnchor')
    expect(e.sets[1]).toMatchObject({ adpAnchor: true })
    expect(e.sets[2].w).toBe(25)
    expect(next(e, 80).weight).toBe(25)
  })
  it('keeps an originally valid marked anchor when an edit makes its resistance invalid', () => {
    const e = entry(assisted, [row(30, 14), row(30, 12), open(30)])
    const s = active(e, 80)
    stampAdpAnchor(e, 80)
    applyAdpLiveWeights(s)
    expect(e.sets[2].w).toBe(25)
    e.sets[0].w = 80
    stampAdpAnchor(e, 80)
    applyAdpLiveWeights(s)
    expect(e.sets[0].adpAnchor).toBe(true)
    expect(e.sets[2].w).toBe(30)
    expect(next(e, 80).weight).toBe(30)
  })
})
