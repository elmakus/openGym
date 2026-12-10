// Automatic progression (issue #17).
//
// Everything here is a pure function of the workout history. Nothing writes back into a
// finished workout: the log is what happened, and the next prescription is *derived* from
// it every time it is needed. That means changing a policy — or fixing a mistyped set —
// immediately produces the right next target, with no stored counters to drift out of sync.
//
// It replaces a single hard-coded rule ("all reps done → add 2.5") with a small set of named
// policies. The rule that applies is always visible in the app, together with the reason it
// picked this weight, because a suggestion you can't audit is one you stop trusting.
//
// Reading a session honestly is the whole game:
//   · a set checked off with at least its target reps  → hit
//   · a set checked off with fewer reps                → miss (you logged what you got)
//   · a set never checked off                          → miss (it was not performed)
//   · fewer sets than prescribed                       → miss
// So a session that fell apart can never advance the load as though it had succeeded.

import { modeOf, repStep, rerampWarmups, isBw, isPerSide, barFloor, entryExcluded, entryRoutineId, lastAcrossRoutines, lastEntryFor, restPauseGoal, adpOverridden, sharedWeightPair } from './history.js'
import { EXIDX, canonicalExId, isAssisted, isLoadedEq, isBodyweightEq, defaultIncrement } from './exercises.js'
import { isWarmupRow, isSideSet, syncSideAggregate, makeSideSet, freshSetSeed, isRestPauseSet, modeForEntry, setType, WEIGHT_ORIGIN_MANUAL, isLiveSession, adpStructuralFirst, ensureSetIds } from './workout-model.js'
import { normalizeRepRange } from './rep-range.js'
import { nextRung } from './ladders.js'
import { gymSplitView, isGymSplit } from './gym-split.js'
import { isPyramid } from './pyramid.js'
import { backoffAt, isBackoff } from './backoff.js'
import { usesBands, setBandsOf } from './bands.js'
import { plateLoadsAround } from './plates.js'
import { bodyLoadOf, bodyweightForAdp, recordedAdpBw } from './bw-load.js'
import { exView, viewTarget, viewEntry, storedWeight, profileUnit } from './ex-unit.js'
import { dbLoadFor, historyAs, isBellEx, ownedWeightsFor, ownedKindFor, ownedFloor, ownedUp, ownedDeload, ownedAround, assistanceWeights, ownedCeil, ownedDown } from './dumbbells.js'
import { frozenAdpValue } from '../../../api/weight-units.js'
import { estimatedOpeningLoad, priorBodyweight } from './reps-forecast.ts'
import { PERSONAL_BUILD } from './personal-build.ts'
import { cleanCircuit } from './circuit.js'

export const POLICIES = ['off', 'linear', 'greyskull', 'double', 'steady', 'triple', 'adp', 'undulating', 'density', 'ladder', 'time']

// Which policies can sensibly drive which logging mode.
export const POLICIES_FOR = {
  reps: ['off', 'linear', 'greyskull', 'double', 'steady', 'triple', 'adp', 'undulating', 'density', 'ladder'],
  time: ['off', 'time'],
  cardio: ['off']
}

export const POLICY_NAME = {
  off: 'No automatic progression',
  linear: 'Linear progression',
  greyskull: 'Greyskull LP',
  double: 'Double progression',
  triple: 'Triple progression',
  adp: 'Autoregulated double progression',
  steady: 'Steady double progression',
  undulating: 'Undulating days',
  density: 'Shorter rests',
  ladder: 'Skill ladder',
  time: 'Add time'
}
export const POLICY_DESC = {
  off: 'Targets stay where you set them.',
  linear: 'Hit every rep in every set and the weight goes up. Repeated misses trigger a deload.',
  greyskull: 'Two straight sets plus a final set taken to failure. Beat the target on that set and the weight goes up (twice as much if you double the reps). One failure resets 10 %.',
  double: 'Work up through a rep range at the same weight. Reach the top of the range in every set and the weight goes up, reps back to the bottom.',
  triple: 'Reps climb to the top of the range, then a set is added, up to your most sets. All of them at the top and the weight goes up, back to your first sets and reps.',
  adp: 'The first work set sets the load. Reps outside the range correct the other sets once, and the top of the range raises the next session.',
  steady: 'Work up a rep range one rep at a time. Every set has to hit the target before it moves, and at the top of the range the weight goes up.',
  undulating: 'Each session rotates: a medium day at your reps, a heavy day with fewer, a light day with more. The weights come from your estimated max, so they climb as you get stronger.',
  density: 'Same weight, a bit less rest each time every set is clean. At your shortest rest the weight goes up and the rest starts over.',
  ladder: 'For bodyweight skills. One more rep each clean session up to the top of the range, then the next, harder variation of the ladder, back at the bottom.',
  time: 'Hold every set for the full duration and the target goes up.'
}

// The Epley target is a soft objective mapped onto the exercise's real load grid. Keep the
// default out of saved configs so plans written before this policy stays byte-for-byte compatible.
export const DELOAD_FACTOR = 0.9
export const DELOAD_AFTER = { linear: 3, greyskull: 1, double: 3, steady: 3, triple: 3, density: 3, time: 3 }
export const DELOAD_FACTOR_MIN = 0.5
export const DELOAD_FACTOR_MAX = 0.95

export function isValidDeloadFactor(value) {
  const factor = Number(value)
  return Number.isFinite(factor) && factor >= DELOAD_FACTOR_MIN && factor <= DELOAD_FACTOR_MAX
}
export function deloadFactorOf(cfg) {
  return isValidDeloadFactor(cfg?.deloadFactor) ? Number(cfg.deloadFactor) : DELOAD_FACTOR
}

// Epley uses the reps performed by one side for unilateral work. Callers pass the stored total
// reps and this helper makes the split explicit rather than allowing a total to inflate the 1RM.
export function epley1RM(weight, reps) {
  const w = Number(weight)
  const r = Number(reps)
  if (!Number.isFinite(w) || !Number.isFinite(r) || w <= 0 || r < 1) return null
  const result = w * (1 + r / 30)
  return Number.isFinite(result) && result > 0 ? round1(result) : null
}
export function deloadTarget1RM(weight, reps, factor = DELOAD_FACTOR, perSide = false) {
  const base = epley1RM(weight, perSide ? Number(reps) / 2 : reps)
  const f = isValidDeloadFactor(factor) ? Number(factor) : DELOAD_FACTOR
  return base == null ? null : round1(base * f)
}

// The default load step lives in exercises.js (it reads only the catalogue), so history.js can
// use it too without importing this module; re-exported here, where every caller looks for it.
export { defaultIncrement }
// Resolve the load step for reps-mode weight controls and progression. Timed exercises use
// `inc` for seconds, so their optional weight column must not call this helper.
export function weightIncrement(cfg, unit) {
  return cfg && cfg.inc > 0 ? cfg.inc : defaultIncrement(cfg?.id, unit)
}
export const DEFAULT_SEC_INCREMENT = 5
// Where adding another set of push-ups stops being progress and starts being a way to spend
// an evening. Past this the honest advice is load or a harder variation (issue #33).
export const MAX_BW_SETS = 6

// The profile's rule for a reps exercise whose routine sets none (Settings → Fine-tuning,
// `S.progDefault`): linear, the way the app always behaved, unless the lifter picked another.
// Someone who sets every weight by hand picks Off once instead of in every routine.
export const profileRule = S => (POLICIES_FOR.reps.includes(S?.progDefault) ? S.progDefault : 'linear')

// The policy in force for one exercise: its own override, else the routine's default, else
// the mode's default: for reps the profile's (`fallback`, profileRule above), linear without one.
export function policyFor(cfg, routine, mode, fallback = 'linear') {
  // Pyramid sets are never progressed: the lifter picks every set's weight (CONTEXT.md).
  if (isPyramid(cfg)) return 'off'
  const m = mode || modeOf(cfg || {})
  const allowed = POLICIES_FOR[m] || ['off']
  const pick = (cfg && cfg.prog) || (routine && routine.prog) || (m === 'reps' ? fallback || 'linear' : 'off')
  return allowed.includes(pick) ? pick : 'off'
}

const round1 = v => Math.round(v * 10) / 10
// The places a step needs: one at least, three at most. A 0.25 kg step lands on .25 and .75,
// which one place stored as .3 and .8; a 0.1 step multiplied out leaves float dust
// (52.300000000000004) that this rounds away.
export const stepPlaces = step => {
  const s = String(Number(step) || 0)
  const i = s.indexOf('.')
  return i < 0 || /e/i.test(s) ? 1 : Math.min(3, Math.max(1, s.length - i - 1))
}
export const roundToStep = (v, step) => { const p = 10 ** stepPlaces(step); return Math.round(v * p) / p + 0 }
// Snap to a loadable multiple of the step. Manual weight controls use this same normalization
// so fractional increments produce the same number as automatic progression.
export function snapWeight(v, step) {
  if (!(step > 0)) return round1(v)
  return roundToStep(Math.round(v / step) * step, step)
}
// A tap moves by one step. Snapping to the grid keeps the number identical to what progression
// would prescribe (61.3 → 62.5 with a 1.25 step, not 62.55) — but only when the current value
// already sits on that grid; from 62.5 with a 5 kg step a tap gives 67.5, not 70.
// Add `step` to a weight the way a stepper tap does: from a weight that sits on the increment's
// grid the sum is snapped to it, from one off the grid the step is simply added. Progression
// uses the same rule (issue #175): a sled logged as 397 lb — its own weight plus plates — with
// a 10 lb step goes to 407, not to the grid's 410.
export function addStep(w, step, inc, preserveOffset = false) {
  const v = +w || 0
  // "On the grid" within a tenth (61.3 is 61.25 as one place stored it), or within a quarter of a
  // step finer than 0.4: with a 0.1 step everything is within a tenth of the grid.
  const onGrid = inc > 0 && Math.abs(v - Math.round(v / inc) * inc) <= Math.min(0.1, inc / 4) + 1e-9
  const next = v + step
  // An off-grid ADP anchor can need more places than the jump (29.75 + 2.5 = 32.25).
  const precision = preserveOffset ? next : Math.abs(step) || inc
  return Math.max(0, onGrid ? snapWeight(next, inc) : roundToStep(next, precision))
}
export function stepWeight(value, step, direction) {
  const v = Number(value) || 0
  return addStep(v, direction * step, step)
}
// A completed unequal pair still occupies the first-set slot; only a shared load can progress.
function adpCompletedRow(row, allowZero, maxWeight) {
  if (!row?.done || isWarmupRow(row) || setType(row) !== 'straight') return false
  const valid = r => r.adpUnverified !== true && Number.isFinite(r.r) && r.r > 0
    && Number.isFinite(r.w) && r.w < maxWeight && (r.w > 0 || (allowZero && r.w === 0 && r.adpZero === true))
  if (!isSideSet(row)) return valid(row)
  const { L, R } = row.sides
  return L.done && R.done && setType(L) === 'straight' && setType(R) === 'straight' && valid(L) && valid(R)
}

export function adpFirstSetFacts(row, perSide = false, allowZero = false, maxWeight = Infinity) {
  if (!adpCompletedRow(row, allowZero, maxWeight)) return null
  if (isSideSet(row)) {
    const { L, R } = row.sides
    return L.w === R.w ? { weight: L.w, actualReps: Math.min(L.r, R.r) } : null
  }
  return { weight: row.w, actualReps: perSide ? row.r / 2 : row.r }
}

function adpBodyKind(cfg) {
  if (isAssisted(cfg)) return 'assisted'
  if (EXIDX[cfg.id]?.eq === 'weighted' || (isBodyweightEq(cfg.id) && cfg.bodyweight === false)) return 'weighted'
  return null
}

// Native assistance has the one-step fallback even without a full-body resistance model.
function adpZeroAllowed(cfg) {
  const kind = adpBodyKind(cfg)
  return kind === 'assisted' || (kind === 'weighted' && bodyLoadOf(cfg.id)?.share === 1)
}

// A known full-body counterweight must leave positive net resistance.
const adpMaxWeight = (cfg, bw) => adpBodyKind(cfg) === 'assisted' && bodyLoadOf(cfg.id)?.share === 1
  && Number.isFinite(bw) && bw > 0 ? bw : Infinity

// Keep recording the completed marker for native readers; it is no longer the identity
// of the first row in a new personal exposure.
export function stampAdpAnchor(entry, bodyweight = null) {
  if (entry?.planned?.policy !== 'adp') return
  const rows = entry.sets || []
  const cfg = { ...entry.target, id: entry.id }
  const anchor = adpAnchorRow(entry, cfg, bodyweight, false)
  for (const row of rows) {
    if (row === anchor) row.adpAnchor = true
    else if (row.adpAnchor === true) delete row.adpAnchor
  }
}

// Freeze body weight at start, even if an ADP exercise is added later.
export function stampAdpExposure(active, previous, S) {
  if (!active) return
  if (!active.editingWorkoutId && active.id && active.id !== previous?.id && !Object.hasOwn(active, 'adpBw')) {
    active.adpBw = { value: bodyweightForAdp(active, S), unit: profileUnit(S) }
  }
  const original = active.editingWorkoutId && (S?.workouts || []).find(w => w?.id === active.editingWorkoutId)
  const bw = active.editingWorkoutId ? recordedAdpBw(original || {
    ...active, bw: active.editBase ? active.editBase.bw : active.bw,
  }, profileUnit(S)) : frozenAdpValue(active.adpBw, profileUnit(S))
  if (PERSONAL_BUILD && isLiveSession(active) && !active.tour) {
    const entries = (active.entries || []).filter(entry => entry?.planned?.policy === 'adp'
      && !Object.hasOwn(entry, 'adpFirstSid') && !cleanCircuit(entry.target?.sgCircuit))
    if (entries.length) ensureSetIds(active)
    for (const entry of entries) entry.adpFirstSid = adpStructuralFirst(entry)?.sid ?? null
  }
  for (const entry of active.entries || []) stampAdpAnchor(entry, bw)
}

// The correction and the next exposure are both based on the actual set load, never
// on the previous recommendation. A rack supplies exact loads; otherwise use the native step.
export function adpDecision({ weight, actualReps, repsMin, reps, step, owned = null, floor = 0, plateLoads, assisted = false, weighted = false, bodyweight = null, assistanceMax = null }) {
  const bodyLoad = assisted || weighted
  if (![weight, actualReps, repsMin, reps, floor].every(Number.isFinite) || actualReps <= 0
    || weight < 0 || (!bodyLoad && weight === 0) || repsMin <= 0 || reps < repsMin || floor < 0) return null
  const knownBody = bodyLoad && Number.isFinite(bodyweight) && bodyweight > 0
  const load = knownBody ? bodyweight + (assisted ? -weight : weight) : weight
  if ((!bodyLoad || knownBody) && load <= 0) return null
  const eps = 1e-9
  const deviation = actualReps < repsMin - eps ? actualReps - repsMin
    : actualReps > reps + eps ? actualReps - reps : 0
  const delta = deviation || (Math.abs(actualReps - reps) <= eps ? 1 : 0)
  // Facts use the performed exposure's BW; a configured receiving stack uses its own limit.
  const maxAssistance = owned != null && assistanceMax != null ? assistanceMax : knownBody ? bodyweight : Infinity
  const legal = w => Number.isFinite(w) && (w > 0 || (bodyLoad && w === 0)) && w >= floor
    && (!assisted || w < maxAssistance)
  const assistance = assisted && owned != null ? owned.filter(legal) : null
  const minimum = assistance?.[0] ?? 0
  const hold = assistance ? ownedCeil(assistance, weight) : weight
  // At minimum assistance, only a miss below MIN changes the load.
  if (!delta || (assisted && weight === minimum && deviation >= 0)) {
    if (assistance) return { remaining: hold, next: hold, limited: hold == null,
      ...(hold == null ? { why: ['No suitable weight is available.'] } : {}) }
    if (weight === 0) return { remaining: 0, next: 0, limited: false }
    // The performed load stays factual; the next gym may not have that bell or plate combination.
    const loads = (owned ?? plateLoads?.(weight, weight))?.filter(legal)
    if (loads?.length === 0) return { remaining: weight, next: weight, limited: true, why: ['No suitable weight is available.'] }
    const next = loads ? ownedFloor(loads, weight) : Math.max(weight, floor)
    return { remaining: weight, next, limited: false }
  }
  const rawLoad = load * (1 + Math.max(-0.2, Math.min(0.2, 0.04 * delta)))
  const dir = Math.sign(delta) * (assisted ? -1 : 1)
  // A missing body weight cannot justify a percentage of assistance or added weight.
  const raw = bodyLoad ? (knownBody ? (assisted ? bodyweight - rawLoad : rawLoad - bodyweight) : weight + dir * step) : rawLoad
  if (!Number.isFinite(raw) || ((!bodyLoad || knownBody) && !(rawLoad > 0))) return null
  let candidates = assistance ?? owned ?? plateLoads?.(raw, weight)
  if (candidates == null) {
    if (!Number.isFinite(step) || step <= 0) return null
    // A changed bar may now be heavier than the actual recorded load. In that
    // direction the legal grid starts at the new bar, not at the old weight.
    const base = dir > 0 ? Math.max(weight, floor) : weight
    const minStep = base > weight ? 0 : 1
    const n = Math.max(0, dir * (raw - base) / step)
    const limit = dir < 0
      ? (bodyLoad && floor === 0 ? Math.ceil(weight / step)
        : Math.min(Math.ceil(weight / step) - 1, Math.floor((weight - floor + eps) / step)))
      : assisted && knownBody ? Math.floor((bodyweight - weight - eps) / step) : Infinity
    candidates = limit < minStep ? [] : [Math.floor(n), Math.ceil(n)]
      .map(k => Math.max(minStep, Math.min(k, limit)))
      .map(k => k === 0 ? base : addStep(base, dir * k * step, step, true))
  }
  const ideal = assistance && !knownBody ? weight : raw
  const corrected = candidates
    .filter(w => legal(w) && dir * (w - weight) > eps)
    .reduce((best, w) => best == null || Math.abs(w - ideal) < Math.abs(best - ideal) - eps
      || (Math.abs(Math.abs(w - ideal) - Math.abs(best - ideal)) <= eps && Math.abs(w - weight) < Math.abs(best - weight)) ? w : best, null)
  return { remaining: deviation ? corrected ?? hold : hold, next: corrected ?? hold, limited: corrected == null,
    ...(corrected == null ? { why: [dir > 0 ? 'No heavier weight is available.' : 'No lighter weight is available.'] } : {}) }
}

export function adpSupported(S, cfg) {
  const weighted = adpBodyKind(cfg) === 'weighted'
  return modeOf(cfg) === 'reps' && !isBw(cfg)
    && (weighted ? bodyLoadOf(cfg.id)?.share === 1 : !isBodyweightEq(cfg.id) && isLoadedEq(cfg.id))
    && !isPyramid(cfg) && !isBackoff(cfg)
    && !['dropset', 'restpause', 'cluster'].includes(cfg.intensifier?.type)
    && !usesBands(S, cfg.id, cfg)
}

// Only a legal ADP zero gives replacing an unchanged load a meaning of its own.
export function canConfirmAdpZero(S, entry, row, value = row) {
  if (entry.planned?.policy !== 'adp' || S.active?.backfill || isWarmupRow(row)
    || setType(row) !== 'straight' || setBandsOf(row).length
    || setType(value) !== 'straight' || setBandsOf(value).length) return false
  const cfg = { ...entry.target, id: entry.id }
  const list = assistanceWeights(S, cfg)
  return adpZeroAllowed(cfg) && adpSupported(S, cfg) && (list == null || list.includes(0))
}

// Read a supported loaded rep set on the exercise's native load grid.
export function adpForSet(S, cfg, row, bodyweight = null) {
  if (!adpSupported(S, cfg)) return null
  const facts = adpSetFacts(cfg, row, bodyweight)
  const range = normalizeRepRange(cfg.reps, cfg.repsMin, repStep(cfg))
  return facts ? adpDecisionForFacts(S, cfg, facts, range, bodyweight) : null
}

function adpDecisionForFacts(S, cfg, facts, range, bodyweight, maxWeight = adpMaxWeight(cfg, bodyweight)) {
  const kind = adpBodyKind(cfg)
  const assisted = kind === 'assisted', weighted = kind === 'weighted'
  const fullBody = bodyLoadOf(cfg.id)?.share === 1
  const stride = repStep(cfg)
  return adpDecision({
    ...facts, repsMin: range.repsMin / stride, reps: range.reps / stride,
    step: weightIncrement(cfg, S.unit || 'kg'), assisted, weighted,
    bodyweight: fullBody ? bodyweight : null,
    ...(assisted ? { owned: assistanceWeights(S, cfg, maxWeight), assistanceMax: maxWeight } : {
      floor: barFloor(S, cfg.id), owned: ownedWeightsFor(S, cfg),
      plateLoads: (raw, current) => plateLoadsAround(S, cfg, raw, current, weighted),
    }),
  })
}

// A pair is finished when its later limb is; without both limb times the pair's
// completion is unknown, so the stored-order fallback applies instead of guessing.
function adpRowAt(row) {
  if (!isSideSet(row)) return Number.isFinite(row?.at) && row.at > 0 ? row.at : null
  const at = side => Number.isFinite(side?.at) && side.at > 0 ? side.at : null
  const left = at(row.sides.L), right = at(row.sides.R)
  return left != null && right != null ? Math.max(left, right) : null
}
function adpFirstRow(rows) {
  if (!rows.length) return null
  const at = rows.map(adpRowAt)
  if (at.some(t => t == null)) return rows[0]
  return rows[at.reduce((best, t, i) => t < at[best] ? i : best, 0)]
}

function adpAnchorRow(entry, cfg, bodyweight = null, strict = true) {
  if (Object.hasOwn(entry, 'adpFirstSid')) {
    const row = adpStructuralFirst(entry)
    return row?.done === true ? row : null
  }
  // Legacy markers win even if their facts have become invalid.
  const rows = entry.sets || []
  const ordinary = row => (strict ? row?.done === true : row?.done) && !isWarmupRow(row) && setType(row) === 'straight'
  return adpFirstRow(rows.filter(row => row.adpAnchor === true && ordinary(row))) ||
    adpFirstRow(rows.filter(row => ordinary(row) && adpCompletedRow(row, adpZeroAllowed(cfg), adpMaxWeight(cfg, bodyweight))))
}

function adpHistoryAnchor(entry, cfg, bodyweight = null) {
  const row = entry && adpAnchorRow(entry, cfg, bodyweight)
  const facts = adpSetFacts(cfg, row, bodyweight)
  return facts ? { row, facts } : null
}

const adpBanded = row => setBandsOf(row).length > 0
  || (isSideSet(row) && (setBandsOf(row.sides.L).length > 0 || setBandsOf(row.sides.R).length > 0))

const adpSetFacts = (cfg, row, bodyweight) => row && !adpBanded(row)
  ? adpFirstSetFacts(row, isPerSide(cfg), adpZeroAllowed(cfg), adpMaxWeight(cfg, bodyweight)) : null

export function adpCompletedAnchor(S, w, entry, shared = false) {
  const cfg = { ...entry.target, id: entry.id }
  if (modeOf(cfg) !== 'reps' || isPyramid(cfg)) return null
  const bw = recordedAdpBw(w, profileUnit(S))
  if (shared) return adpHistoryAnchor(entry, cfg, bw)?.row ?? null
  // In-workout reference and warm-up carry can read an unequal pair's actual facts.
  const row = adpAnchorRow(entry, cfg, bw)
  return adpCompletedRow(row, adpZeroAllowed(cfg), adpMaxWeight(cfg, bw)) ? row : null
}

function adpLoadMatches(historical, cfg) {
  if (dbLoadFor(null, historical) !== 'as' && !isBellEx(cfg.id)) return false
  return isPerSide(historical) === isPerSide(cfg) && adpBodyKind(historical) === adpBodyKind(cfg)
}

function adpPlanMatches(entry, cfg, range) {
  const planned = entry.planned
  if (planned?.policy !== 'adp' || !Number.isFinite(planned.reps) || planned.reps <= 0) return false
  const old = normalizeRepRange(planned.reps, planned.repsMin, repStep(cfg))
  return old.reps === range.reps && old.repsMin === range.repsMin && adpLoadMatches({ ...entry.target, id: entry.id }, cfg)
}

// A read-only alias view lets ADP use the native history and unit readers with their usual key.
export function adpAliasHistory(S, id) {
  const canonical = canonicalExId(id)
  let changed = false
  const workouts = (S.workouts || []).map(w => {
    if (!w.entries?.some(e => e?.id !== id && canonicalExId(e?.id) === canonical)) return w
    changed = true
    return { ...w, entries: w.entries.map(e => e?.id !== id && canonicalExId(e?.id) === canonical ? { ...e, id } : e) }
  })
  return changed ? { ...S, workouts } : S
}

// No compatible ADP exposure can advance: use the last actual first-set load, without borrowing
// a raise that belonged to another target or mode. Explicit new plan loads are handled before
// this line is reached.
function adpBaseline(sessions, cfg) {
  for (let i = sessions.length - 1; i >= 0; i--) {
    const session = sessions[i]
    const historical = { ...(session.entry?.target || session.target), id: cfg.id }
    if (!adpLoadMatches(historical, cfg)) continue
    const anchor = adpHistoryAnchor(session.entry, cfg, session.adpBw)
    if (!anchor) continue
    return { policy: 'adp', kind: 'first', weight: anchor.facts.weight, weightSource: 'last_session' }
  }
  const cfgWeight = Number.isFinite(Number(cfg.weight)) && Number(cfg.weight) > 0 ? Number(cfg.weight) : null
  return cfgWeight != null ? { policy: 'adp', kind: 'first', weight: cfgWeight } : null
}

// Seed from an actual load, never a harder one. No legal baseline means manual entry.
function adpFactualWeight(S, cfg, weight, maxWeight = adpOpeningLimit(S, cfg)) {
  if (isAssisted(cfg)) {
    const list = assistanceWeights(S, cfg, maxWeight)
    return list ? ownedCeil(list, weight) : weight < maxWeight ? weight : null
  }
  const floor = barFloor(S, cfg.id)
  if (weight < floor) return null
  if (weight === 0) return weight
  const allowZero = adpZeroAllowed(cfg)
  const loads = ownedWeightsFor(S, cfg) ?? plateLoadsAround(S, cfg, weight, weight, allowZero)
  if (loads == null) return weight
  const legal = loads.filter(w => Number.isFinite(w) && (w > 0 || (allowZero && w === 0)) && w >= floor && w <= weight + 1e-6)
  return legal.length ? ownedFloor(legal, weight) : null
}

export const adpOpeningLimit = (S, cfg) => isAssisted(cfg) && bodyLoadOf(cfg.id)?.share === 1
  ? adpMaxWeight(cfg, priorBodyweight(S, S.active ?? { start: Date.now() })) : Infinity

function adpForecastWeight(S, cfg, range, maxWeight) {
  const raw = estimatedOpeningLoad(S, cfg, (range.repsMin + range.reps) / (2 * repStep(cfg)))
  if (raw == null) return null
  const assisted = isAssisted(cfg)
  const floor = assisted ? 0 : barFloor(S, cfg.id)
  const allowZero = adpZeroAllowed(cfg)
  const desired = Math.max(floor, raw)
  const step = weightIncrement(cfg, S.unit)
  const owned = assisted ? assistanceWeights(S, cfg, maxWeight) : ownedWeightsFor(S, cfg)
  const plates = assisted ? null : plateLoadsAround(S, cfg, desired, desired, allowZero)
  const grid = [Math.floor(desired / step), Math.ceil(desired / step)]
    .map(n => Math.max(floor || (allowZero ? 0 : step), roundToStep(n * step, step)))
  const candidates = [...(owned ?? plates ?? grid), ...(allowZero && floor === 0 && !(assisted && owned) ? [0] : [])]
  return candidates.filter(w => Number.isFinite(w) && w >= floor && w < maxWeight && (w > 0 || (allowZero && w === 0)))
    .reduce((best, w) => {
      if (best == null) return w
      const distance = Math.abs(w - raw) - Math.abs(best - raw)
      return distance < -1e-9 || (Math.abs(distance) <= 1e-9 && (assisted ? w > best : w < best)) ? w : best
    }, null)
}

// Compatible history has no prescription to continue: the plan opens at the newest valid actual
// first work set on the current unit, meaning and rack. Targetless imports can supply
// ordinary external scalar loads, but not ambiguous resistance or side meanings.
export function adpFactualBaseline(S, cfg) {
  const sessions = sessionsFor(S, cfg.id, cfg, null, { withEntry: true })
    .filter(s => s.mode === 'reps')
  for (let i = sessions.length - 1; i >= 0; i--) {
    const session = sessions[i]
    const target = session.entry?.target
    const historical = { ...target, id: session.entry.id }
    if (!adpLoadMatches(historical, cfg)) continue
    if (!target && (adpBodyKind(cfg) || isBw(cfg) || isPerSide(cfg) || isBellEx(cfg.id) ||
      modeForEntry(session.entry) !== 'reps' || session.entry.sets.some(isSideSet))) continue
    const anchor = adpHistoryAnchor(session.entry, cfg, session.adpBw)
    if (!anchor) continue
    const weight = adpFactualWeight(S, cfg, anchor.facts.weight)
    return weight == null ? null : { policy: 'adp', kind: 'first', weight, weightSource: 'last_session' }
  }
  return null
}

// Fold actual sets into two recommendations: at MAX a later set earns an increase only for next.
function adpExposureDecision(S, cfg, entry, anchor, bodyweight, maxNext = adpMaxWeight(cfg, bodyweight)) {
  if (!adpSupported(S, cfg)) return null
  const first = adpSetFacts(cfg, anchor, bodyweight)
  if (!first) return null
  const stride = repStep(cfg)
  const range = normalizeRepRange(cfg.reps, cfg.repsMin, stride)
  const decision = adpDecisionForFacts(S, cfg, first, range, bodyweight, maxNext)
  if (!decision) return null
  const limit = result => result?.limited ? { limited: true, why: result.why } : {}
  let remaining = { weight: decision.remaining, ...limit(decision) }
  let next = { weight: decision.next, ...limit(decision) }
  const assisted = isAssisted(cfg)
  // At the assistance floor the climb owns progression, not later-set load corrections.
  const minimum = assistanceWeights(S, cfg)?.[0] ?? 0
  if (assisted && first.weight === minimum) return { remaining, next }
  const harder = (weight, than) => Number.isFinite(weight) && Number.isFinite(than) && (weight - than) * (assisted ? -1 : 1) > 1e-9
  const min = range.repsMin / stride
  const max = range.reps / stride
  const pick = (best, earned, phase, actual, weight, bound) => {
    const correction = earned?.[phase]
    const candidate = harder(correction, weight) && correction < bound ? correction : actual
    if (candidate == null || candidate >= bound) return best
    const capped = candidate === weight ? limit(earned) : {}
    return harder(candidate, best.weight ?? first.weight) || (candidate === best.weight && !best.limited && capped.limited)
      ? { weight: candidate, ...capped } : best
  }
  // Editing the saved order does not change which other actual sets can earn a raise.
  for (const row of entry.sets) {
    if (row === anchor) continue
    const facts = adpSetFacts(cfg, row, bodyweight)
    if (!facts || facts.actualReps < min - 1e-9) continue
    // Confirmation may use a legal load at or below the actual resistance, never a harder snap.
    const bound = assisted && assistanceWeights(S, cfg) != null ? maxNext : Math.min(maxNext, adpMaxWeight(cfg, bodyweight))
    const actual = adpFactualWeight(S, cfg, facts.weight, assisted ? bound : Infinity)
    const aboveMax = facts.actualReps > max + 1e-9
    const earned = facts.actualReps >= max - 1e-9 ? adpDecisionForFacts(S, cfg, facts, range, bodyweight, maxNext) : null
    remaining = pick(remaining, aboveMax ? earned : null, 'remaining', actual, facts.weight, Infinity)
    next = pick(next, earned, 'next', actual, facts.weight, maxNext)
  }
  return { remaining, next }
}

// The routine stamped its load at Start, whether or not any work that day could advance ADP.
function lastRoutinePlan(S, cfg, routine, last) {
  if (!routine?.id) return last.planned
  // For a repeated lift, keep the position-scoped baseline only if it belongs to this routine.
  if (routine.ex?.filter(c => c?.id === cfg.id).length > 1) return last.rid === routine.id ? last.planned : null
  const workouts = S.workouts || []
  for (let i = workouts.length - 1; i >= 0; i--) {
    const w = workouts[i]
    const own = (w.entries || []).filter(e => e?.id === cfg.id && entryRoutineId(w, e) === routine.id)
    if (own.length > 1) return null
    if (!own.length) continue
    const historical = { ...own[0].target, id: cfg.id }
    if (modeOf(historical) === 'reps' && !isPyramid(historical) && adpLoadMatches(historical, cfg)) return own[0].planned
  }
  return null
}

/**
 * The ADP starting load for the next exposure. `S` and `cfg` may be stored or already
 * in the exercise's view; the result is in the exercise's unit, like nextPrescription. The
 * newest eligible exposure is read from its anchor and later actual work. Unchanged rep targets
 * continue; a changed target, a strategy switch or a changed item starts from the plan's
 * explicit load or the last actual first-set load. Set-count edits alone continue.
 */
export function nextAdpPrescription(S, cfg, routine, planned = null, useForecast = true) {
  if (!S || !cfg?.id || modeOf(cfg) !== 'reps') return null
  const viewCfg = viewTarget(S, cfg.id, cfg)
  const assisted = isAssisted(viewCfg)
  const view = exView(adpAliasHistory(S, cfg.id), cfg.id)
  if (!adpSupported(view, viewCfg)) return null
  const native = historyAs(view, cfg.id, dbLoadFor(view, viewCfg))
  const history = adpHistoryView(native, viewCfg, { ...viewCfg, policy: 'adp', first: planned?.first }, { shared: true })
  const range = normalizeRepRange(viewCfg.reps, viewCfg.repsMin, repStep(viewCfg))
  const minimumGoal = { reps: range.repsMin, sets: Math.max(1, viewCfg.sets || 1) }
  const maxWeight = adpOpeningLimit(view, viewCfg)
  const available = assistanceWeights(view, viewCfg, maxWeight)
  if (available && !available.length) return null
  const minimum = available?.[0] ?? 0
  const legalOpening = baseline => {
    if (!baseline) return null
    const weight = available ? ownedCeil(available, baseline.weight) : baseline.weight
    if (weight == null || weight >= maxWeight) return null
    return { ...baseline, weight, ...(assisted && weight === minimum ? minimumGoal : {}) }
  }
  const sessions = sessionsFor(history, cfg.id, viewCfg, routine?.id, { withEntry: true })
    .filter(s => s.mode === 'reps')
  const cfgWeight = Number.isFinite(Number(viewCfg.weight)) && Number(viewCfg.weight) > 0 && viewCfg.weight < maxWeight
    ? Number(viewCfg.weight) : null
  if (cfgWeight != null && sessions.length) {
    const previous = lastRoutinePlan(native, viewCfg, routine, sessions.at(-1))?.weight
    if (Number.isFinite(previous) && previous >= 0 && previous !== cfgWeight) return legalOpening({ policy: 'adp', kind: 'first', weight: cfgWeight })
  }
  for (let i = sessions.length - 1; i >= 0; i--) {
    const session = sessions[i]
    // Looking past a different plan would borrow its progression.
    if (!adpPlanMatches(session.entry, viewCfg, range)) break
    const anchor = adpHistoryAnchor(session.entry, viewCfg, session.adpBw)
    if (!anchor) continue
    const decision = adpExposureDecision(history, viewCfg, session.entry, anchor.row, session.adpBw, maxWeight)?.next
    if (!decision) continue
    if (decision.weight == null) return null
    if (assisted && decision.weight === minimum) {
      if (anchor.facts.weight !== minimum) return { policy: 'adp', kind: anchor.facts.weight > minimum ? 'up' : 'hold', weight: minimum, ...minimumGoal }
      const ordinary = session.entry.sets.filter(r => !isWarmupRow(r))
      const count = session.target.sets || ordinary.length
      const rows = ordinary.slice(0, count)
      const atMinimum = r => r.done === true && r.adpUnverified !== true && setType(r) === 'straight'
        && r.w === minimum && (minimum > 0 || r.adpZero === true)
      const allAtMinimum = rows.length === count && rows.every(r => atMinimum(r) && (!isSideSet(r) || ['L', 'R'].every(side =>
        atMinimum(r.sides[side]) && r.sides[side].r >= session.goal / repStep(viewCfg))))
      const climb = adpZeroClimb(viewCfg, session, anchor.facts.actualReps, allAtMinimum, minimum, available != null)
      if (climb) return climb
    }
    if (decision.weight >= maxWeight) break
    const up = (decision.weight - anchor.facts.weight) * (assisted ? -1 : 1) > 1e-9
    return { policy: 'adp', kind: up ? 'up' : 'hold', weight: decision.weight,
      ...(decision.limited ? { limited: true, why: decision.why } : {}) }
  }
  const compatible = view.lastFrom === 'compatible'
  if (compatible && cfgWeight != null) return legalOpening({ policy: 'adp', kind: 'first', weight: cfgWeight })
  const estimate = cfgWeight == null && useForecast && !view.active?.backfill ? adpForecastWeight(view, viewCfg, range, maxWeight) : null
  const baseline = estimate != null ? { policy: 'adp', kind: 'first', weight: estimate }
    : compatible ? adpFactualBaseline(native, viewCfg) : adpBaseline(sessions, viewCfg)
  return legalOpening(baseline)
}

// Reversible recommendations belong only to untouched open rows, in the stored unit.
function adpOpenWeight(S, id, row, recommendation, unavailable = false) {
  if (row.done) return row
  const prior = row.adpWeight
  if (row.weightOrigin === WEIGHT_ORIGIN_MANUAL || (prior && row.w !== prior.after)) {
    if (!prior) return row
    const { adpWeight, ...kept } = row
    return { ...kept, weightOrigin: WEIGHT_ORIGIN_MANUAL }
  }
  if (recommendation == null && !prior && !unavailable) return row
  const before = prior ? prior.before : row.w
  const beforeZero = before === 0 && (prior ? prior.beforeZero === true : row.adpZero === true)
  const w = unavailable ? 0 : recommendation == null ? before : storedWeight(S, id, recommendation, row.w)
  const out = { ...row }
  if (w === undefined) delete out.w
  else out.w = w
  // On an open row this marks intended load, not a completed fact. Undo restores its old proof.
  if (!unavailable && w === 0 && (recommendation === 0 || beforeZero)) out.adpZero = true
  else delete out.adpZero
  if (recommendation == null && !unavailable) delete out.adpWeight
  else out.adpWeight = { before, after: w, ...(beforeZero ? { beforeZero: true } : {}) }
  return out
}

function adpRepHints(anchor, cfg) {
  const stride = repStep(cfg)
  const { repsMin, reps } = normalizeRepRange(cfg.reps, cfg.repsMin, stride)
  const clamp = (r, scale = 1) => Math.max(repsMin / scale, Math.min(reps / scale, r))
  if (isSideSet(anchor)) {
    const L = clamp(anchor.sides.L.r, stride), R = clamp(anchor.sides.R.r, stride)
    return { L, R, total: L + R }
  }
  const total = clamp(anchor.r)
  const per = Math.round(total / stride)
  return { total, L: per, R: per }
}

function adpOpenReps(row, hint, entered = row.repEntered?.set) {
  if (row.done || entered || row.adpReps?.manual) return row
  const prior = row.adpReps
  if (hint == null && !prior) return row
  const before = prior ? prior.before : row.r
  const r = hint ?? before
  if (!prior && r === row.r) return row
  const out = { ...row }
  if (r === undefined) delete out.r
  else out.r = r
  if (r === before) delete out.adpReps
  else out.adpReps = { before }
  return out
}

// Clear only ADP-owned live provenance when an entry leaves the policy.
function adpLeaveWeight(row, entered = row?.repEntered?.set, keepPair = false, keepZero = false) {
  if (!row) return row
  const openEvidence = !row.done && (row.adpZero === true || row.adpZeroIntent === true || row.adpUnverified === true)
  if (isSideSet(row)) {
    const L = adpLeaveWeight(row.sides.L, row.repEntered?.L, keepPair, keepZero), R = adpLeaveWeight(row.sides.R, row.repEntered?.R, keepPair, keepZero)
    if (L === row.sides.L && R === row.sides.R && !row.adpWeight && !row.adpReps && !row.adpAnchor && !openEvidence) return row
    const { adpWeight, adpReps, adpAnchor, ...kept } = row
    if (openEvidence) { delete kept.adpZero; delete kept.adpZeroIntent; delete kept.adpUnverified }
    return syncSideAggregate({ ...kept, sides: { L, R } })
  }
  if (!row.adpWeight && !row.adpReps && !row.adpAnchor && !openEvidence) return row
  const { adpWeight, adpReps, adpAnchor, ...kept } = adpOpenReps(keepPair ? row : adpOpenWeight(null, null, row, null), null, entered)
  if (!kept.done) {
    if (!keepZero || kept.w !== 0 || (keepPair && row.adpWeight && row.adpWeight.beforeZero !== true)) delete kept.adpZero
    delete kept.adpZeroIntent; delete kept.adpUnverified
  }
  return kept
}

// A reversible live recommendation must be safe to apply and undo on both limbs.
const pairInheritsAdpWeight = ([L, R]) => !L.done && !R.done && L.w === R.w &&
  (L.adpWeight ? L.adpWeight.before : L.w) === (R.adpWeight ? R.adpWeight.before : R.w) &&
  [L, R].every(limb => limb.weightOrigin !== WEIGHT_ORIGIN_MANUAL && (!limb.adpWeight || limb.w === limb.adpWeight.after))

// The store calls this after stamping the anchor. Body-load decisions use the
// exposure's frozen body weight, never a weigh-in that arrived later.
export function applyAdpLiveWeights(S) {
  const active = S.active
  if (!active || active.editingWorkoutId) return
  const shared = PERSONAL_BUILD && isLiveSession(active) && !active.tour
  for (const entry of active.entries || []) {
    const sharedEntry = shared && !cleanCircuit(entry.target?.sgCircuit)
    const paired = (row, i) => sharedEntry && isSideSet(row) ? sharedWeightPair(entry.sets, i) : null
    if (entry.planned?.policy !== 'adp') {
      const keepZero = assistanceWeights(S, { ...entry.target, id: entry.id })?.includes(0) === true
      if (entry.sets) entry.sets = entry.sets.map((row, i) => {
        const pair = paired(row, i)
        return adpLeaveWeight(row, row.repEntered?.set, pair && !pairInheritsAdpWeight(pair), keepZero)
      })
      if (entry.plan && Object.hasOwn(entry.plan, 'liveWhy')) {
        const { liveWhy: _, ...kept } = entry.plan
        entry.plan = kept
      }
      continue
    }
    const anchor = sharedEntry || Object.hasOwn(entry, 'adpFirstSid')
      ? adpStructuralFirst(entry) : entry.sets?.find(r => r.adpAnchor === true)
    const cfg = { ...entry.target, id: entry.id, reps: entry.planned.reps, repsMin: entry.planned.repsMin }
    let decision = null
    if (anchor?.done && !entryExcluded(active, entry) && !adpOverridden(entry)) {
      const view = exView(S, entry.id, !sharedEntry)
      const viewed = viewEntry(S, entry)
      decision = adpExposureDecision(view, viewTarget(S, entry.id, cfg), viewed,
        viewed.sets[entry.sets.indexOf(anchor)], frozenAdpValue(view.active?.adpBw, profileUnit(view)))?.remaining
    }
    // A successful live decision supersedes an equipment-limit message from the opening plan.
    const openingLimit = entry.plan?.limited || ['No heavier weight is available.', 'No lighter weight is available.'].includes(entry.plan?.why?.[0])
    const liveWhy = decision?.why || null
    if (liveWhy || (decision && openingLimit)) {
      if (!entry.plan || typeof entry.plan !== 'object') entry.plan = { policy: 'adp', kind: 'hold', liveWhy }
      else if (JSON.stringify(entry.plan.liveWhy) !== JSON.stringify(liveWhy)) entry.plan = { ...entry.plan, liveWhy }
    } else if (entry.plan && Object.hasOwn(entry.plan, 'liveWhy')) {
      const { liveWhy: _, ...kept } = entry.plan
      entry.plan = kept
    }
    const hints = decision ? adpRepHints(anchor, cfg) : null
    const minimum = assistanceWeights(exView(S, entry.id, !sharedEntry), cfg)?.[0] ?? 0
    if (hints && isAssisted(cfg) && viewTarget(S, entry.id, entry.target).weight === minimum && decision.weight === minimum) {
      // The minimum-assistance climb owns its goal, not the ordinary first-set hint.
      const total = entry.target.reps || hints.total
      Object.assign(hints, { total, L: total / repStep(cfg), R: total / repStep(cfg) })
    }
    entry.sets = (entry.sets || []).map((row, i) => {
      const d = !isWarmupRow(row) && setType(row) === 'straight' && !setBandsOf(row).length ? decision : null
      if (!isSideSet(row)) return adpOpenReps(adpOpenWeight(S, entry.id, row, d?.weight, d?.weight === null), d ? hints.total : null)
      const pair = paired(row, i)
      const keep = row.sides.L.done || row.sides.R.done || (pair && !pairInheritsAdpWeight(pair))
      const L = adpOpenReps(keep ? row.sides.L : adpOpenWeight(S, entry.id, row.sides.L, d?.weight, d?.weight === null), d ? hints.L : null, row.repEntered?.L)
      const R = adpOpenReps(keep ? row.sides.R : adpOpenWeight(S, entry.id, row.sides.R, d?.weight, d?.weight === null), d ? hints.R : null, row.repEntered?.R)
      return L === row.sides.L && R === row.sides.R ? row : syncSideAggregate({ ...row, sides: { L, R } })
    })
  }
}

// Back off by a factor, landing on something you can actually load. This remains the old policy
// used by Greyskull and timed progression; linear/double loaded reps use the Epley selector below.
export function deloadTo(cur, step, factor = DELOAD_FACTOR) {
  let next = snapWeight(cur * factor, step)
  if (next >= cur) next = snapWeight(cur - step, step)
  return Math.max(step, next)
}

const positiveGridAround = (ideal, step, maxWeight, strictLower) => {
  if (!(ideal > 0) || !(step > 0) || !(maxWeight > 0)) return []
  const low = Math.floor(ideal / step) * step
  const high = Math.ceil(ideal / step) * step
  const values = [...new Set([low, high].map(v => snapWeight(v, step)))]
  return values
    .filter(v => v > 0 && v <= maxWeight + 1e-9 && (!strictLower || v < maxWeight - 1e-9))
    .sort((a, b) => a - b)
}

/**
 * Pick a bounded load/reps pair for an Epley target. The search is deliberately lexicographic:
 * hard constraints first, then closest estimated 1RM, fewer rep changes, and greater load. That
 * makes a grid tie predictable without hiding a product decision in arbitrary score weights.
 */
// `owned`, when given, is the sorted list of weights the lifter can load (a dumbbell inventory,
// lib/dumbbells.js): candidates come from it instead of from the step's grid.
export function selectDeloadCandidate({ currentWeight, targetWeight, targetReps, step, factor = DELOAD_FACTOR, reps, repsMin, perSide = false, owned = null }) {
  const current = Number(currentWeight)
  const baseWeight = Number(targetWeight)
  const baseReps = Number(targetReps)
  const stride = perSide ? 2 : 1
  const upper = Math.max(stride, Math.ceil(baseReps / stride) * stride)
  const range = repsMin == null ? null : normalizeRepRange(reps, repsMin, stride)
  const top = range ? Math.min(range.reps, Math.max(range.repsMin, upper)) : upper
  const bottom = range ? range.repsMin : top
  const repValues = []
  for (let r = top; r >= bottom; r -= stride) repValues.push(r)
  const target1RM = deloadTarget1RM(baseWeight, upper, factor, perSide)
  if (!(current > 0) || target1RM == null || !repValues.length || !(step > 0)) return null

  const candidates = []
  repValues.forEach(candidateReps => {
    const ideal = target1RM / (1 + (perSide ? candidateReps / 2 : candidateReps) / 30)
    const allowCurrent = repsMin != null && candidateReps < upper
    const grid = owned ? ownedAround(ideal, owned, current, !allowCurrent) : positiveGridAround(ideal, step, current, !allowCurrent)
    if (allowCurrent && !grid.includes(current)) grid.push(current)
    grid.forEach(candidateWeight => {
      const epley = epley1RM(candidateWeight, perSide ? candidateReps / 2 : candidateReps)
      candidates.push({
        weight: candidateWeight,
        reps: candidateReps,
        epley,
        error: Math.abs(epley - target1RM),
        repChange: Math.abs(candidateReps - upper),
        fallback: false
      })
    })
  })

  // A tiny or below-step lift may have no positive lower grid point. Holding the actual attempted
  // load is safer than rounding it up to one step; it is an explicit, deterministic fallback.
  if (!candidates.length) {
    repValues.forEach(candidateReps => {
      const epley = epley1RM(current, perSide ? candidateReps / 2 : candidateReps)
      candidates.push({
        weight: current,
        reps: candidateReps,
        epley,
        error: Math.abs(epley - target1RM),
        repChange: Math.abs(candidateReps - upper),
        fallback: true
      })
    })
  }
  if (!candidates.length) return null
  candidates.sort((a, b) => a.error - b.error || a.repChange - b.repChange || b.weight - a.weight || b.reps - a.reps)
  return { ...candidates[0], target1RM, factor: deloadFactorOf({ deloadFactor: factor }), upper, bottom }
}

/**
 * What a routine's exercise asks for — its sets and reps (the range, under double progression;
 * the seconds, for a hold) — as stamped on every entry a session builds (`entry.planned`, issue
 * #275). A prescription moves the session's `target`; this keeps what the routine said, which
 * is the only way the next session can tell a plan that was edited from one that progressed.
 * The weight never starts one on its own — history decides it — but once the sets or reps were
 * edited, a weight edited with them is the one the new plan opens at (nextPrescription).
 */
export function plannedOf(cfg) {
  const c = cfg || {}
  const mode = modeOf(c)
  const out = { sets: Math.max(1, c.sets || 1) }
  if (mode === 'reps' && c.reps > 0) out.reps = c.reps
  if (mode === 'reps' && c.repsMin > 0) out.repsMin = c.repsMin
  if (mode === 'time' && c.sec > 0) out.sec = c.sec
  // A carry or a sled is planned by its distance: without it the workout's plan line fell back to
  // "2 × 20 m" for a routine asking for 40 (QA 1.4.5).
  if (mode === 'distance' && c.m > 0) out.m = c.m
  // Triple progression's set ceiling is part of the plan: raising it changes where a cycle ends.
  if (mode === 'reps' && c.setsMax > 0) out.setsMax = c.setsMax
  if (c.weight != null) out.weight = c.weight
  return out
}
/**
 * ADP shares history across gyms, but uses today's inventory. Only Compatible workouts
 * further restricts the native readers to matching plans and planned first/later positions.
 */
export function adpHistoryView(S, cfg, planned, { shared = false } = {}) {
  if (planned?.policy !== 'adp' || !adpSupported(S, cfg)) return S
  S = adpAliasHistory(S, cfg.id)
  if (isGymSplit(S, cfg.id)) S = { ...S, exGym: { ...S.exGym, [cfg.id]: undefined } }
  if (S.lastFrom !== 'compatible') return S
  const range = typeof planned.first === 'boolean' && Number.isFinite(planned.reps) && planned.reps > 0
    ? normalizeRepRange(planned.reps, planned.repsMin, repStep(cfg)) : null
  const workouts = (S.workouts || []).map(w => {
    const entries = w.entries || []
    const match = entries.find(e => {
      if (!range || e?.id !== cfg.id || e.planned?.first !== planned.first || entryExcluded(w, e) || adpOverridden(e)
        || !adpPlanMatches(e, cfg, range)) return false
      return adpCompletedAnchor(S, w, e, shared)
    })
    const kept = entries.filter(e => e?.id !== cfg.id || e === match)
    return kept.length === entries.length ? w : { ...w, entries: kept }
  })
  // The confirmed weight is keyed only by exercise, not by the plan that earned it.
  const { [cfg.id]: _confirmed, ...exWeights } = S.exWeights || {}
  return { ...S, workouts, exWeights, lastFrom: 'any' }
}

// Last time on a planned entry uses the same history as its prescription.
export function lastEntryForPlan(S, entry, rid = entry.rid) {
  const cfg = { ...entry.target, id: entry.id }
  const planRid = entry.rid ?? rid
  const routine = S.routines?.find(r => r.id === planRid)
  // A current rule says whether compatibility applies, not what a legacy slot was planned under.
  const planned = planRid && !entry.planned?.policy
    ? (entry.plan?.policy ? { ...entry.planned, policy: entry.plan.policy }
      : { policy: policyFor(cfg, routine, modeOf(cfg), profileRule(S)) }) : entry.planned
  const view = entry.noProg || adpOverridden(entry) ? S : adpHistoryView(S, cfg, planned)
  return lastEntryFor(view, entry.id, rid)
}

// Work with no load to enter climbs in reps, then sets, when it is logged at 0: a bodyweight
// exercise, or one whose equipment is not a load of its own — an ab wheel, a stability ball, a
// bosu (isLoadedEq). Only a loaded implement logged at 0 is a weight nobody typed in. An
// assistance machine at 0 is the one exception on a stack: no help left is where its own
// progression leads (issue #232), and from there the work is a plain pull-up or dip.
const climbsReps = cfg => isBw(cfg) || !isLoadedEq(cfg.id) || isAssisted(cfg)

const PLAN_KEYS = ['sets', 'reps', 'repsMin', 'sec', 'm', 'setsMax']
// A carry's distance joined the plan in 1.4.5: a session stamped before that has no `m`, and is not
// a changed plan for lacking it.
// Double and steady progression judge the reps reached at a weight, every set against the same
// range (steady: every set together, against one aim that climbs). Neither reads the number of
// sets: a set more or less leaves where the range stands where it was, so under these two a change
// of sets alone is no change of plan (#1530, from @Brandon168's #1533). Every other policy counts
// them: linear and Greyskull grade the whole session against its rows, triple progression moves
// its own set count.
const SETS_FREE = new Set(['double', 'steady'])
const samePlan = (a, b, policy) => PLAN_KEYS.every(k => (k === 'm' && (a.m == null || b.m == null)) || (k === 'sets' && SETS_FREE.has(policy)) || (a[k] ?? null) === (b[k] ?? null))
/** Did the routine's sets or reps change since the session that stamped `planned`? `policy`, when given, is the one the exercise progresses by: under double or steady progression a change of sets alone is not a change. */
export function planChanged(planned, cfg, policy) {
  return !!planned && !samePlan(planned, plannedOf(cfg), policy)
}

/**
 * Reduce one finished workout entry to what a policy needs to judge it.
 *
 * Workouts only started recording their prescription in v1.2.2, so most existing history has
 * no `target` at all. Judging those against nothing would score every past session as a miss
 * — and then greet a long-standing user with "missed reps 11 sessions running, deload". So an
 * entry without its own target is judged against `fallback`, the exercise's current plan,
 * which is exactly what the app's old weight hint compared against.
 */
// The load the session is judged by. On an assistance machine less is harder, so the set that
// counts is the one with the least help — and a 0 there means "no load logged", not "best ever"
// (issue #232).
function loadOf(entry, sets) {
  const done = sets.filter(s => s.done).map(s => s.w || 0)
  if (!isAssisted(entry && entry.id ? { id: entry.id } : entry)) return Math.max(0, ...done)
  const loaded = done.filter(w => w > 0)
  return loaded.length ? Math.min(...loaded) : 0
}

export function readSession(entry, fallback) {
  const target = (entry && entry.target) || fallback || {}
  const mode = modeOf({ ...target, id: entry && entry.id })
  // Warm-up rows are prep, not the session: one filtered read beats guarding every consumer
  // below (an undone warm-up otherwise poisons `ok` forever and its reps drag `low`/`count`).
  const logged = ((entry && entry.sets) || []).filter(s => !isWarmupRow(s))
  // A timed per-side hold doubles its row count (buildWorkSets: one set on the plan becomes an
  // L row and an R row) — `target.sets` is still the plan's pre-doubling number, so it has to
  // double here too, or `sets` below stops after the first side's rows and the other side's
  // holds never reach `ok`/`held`/`best`.
  // Triple progression asks each set for its own reps (`target.rowReps`, issue #179): the base
  // sets climb together and an added set climbs on its own, so "12, 12, 12, 9" is one session's
  // plan. Only a session built under triple carries it; every other one reads exactly as before.
  const rowGoals = mode === 'reps' && entry && entry.target && Array.isArray(target.rowReps) && target.rowReps.length
    ? target.rowReps.map(r => Math.max(0, Number(r) || 0)) : null
  const plannedRows = rowGoals ? rowGoals.length : (target.sets || logged.length)
  const planned = mode === 'time' && isPerSide(target) ? plannedRows * 2 : plannedRows
  const enough = logged.length >= planned
  // Only the sets the plan asked for decide what happens next (issue #233). A set added on top
  // is extra work, and it used to be read as part of the prescription: one heavier bonus set
  // raised the weight for next time, and a hard one taken short of the target reps reported the
  // whole session as missed. Extra sets still count everywhere else — volume, PRs, history —
  // they just do not move the plan. The plan's own sets are the ones it laid out first, so the
  // read stops at that many; a session with fewer than planned is short either way (`enough`).
  // Only a plan the session itself carried may decide where that line falls. `target` above
  // falls back to the exercise's CURRENT config (sessionsFor hands it in), and a Hevy or CSV
  // import, or anything logged before v1.2.2, has no target of its own: slicing those to
  // today's set count reads the working weight off the warm-up end of a session nobody planned
  // that way, and the next prescription then starts again from there.
  const sets = entry && entry.target ? logged.slice(0, Math.max(1, planned)) : logged

  if (mode === 'time') {
    const goal = target.sec || 0
    const held = sets.map(s => (s.done ? (s.sec || 0) : 0))
    return {
      mode, target, goal, held,
      weight: loadOf(entry, sets),
      best: Math.max(0, ...held),
      ok: goal > 0 && enough && held.length > 0 && held.every(h => h >= goal)
    }
  }
  // Rest-pause (#1252) is one work row however many sets the plan names: its activation set
  // and its bursts. It used to be held to `sets` rows of `reps` and could never be done, so a
  // planned rest-pause never moved. The row is done when it is ticked at the reps it asks for.
  if (mode === 'reps' && entry && entry.target && target.intensifier?.type === 'restpause') {
    // `reps` is the activation set as done (what the bursts leave over), so a policy that climbs
    // reps climbs that one, not the total; an older row without one is its bursts alone.
    const rows = logged.filter(isRestPauseSet).slice(0, 1)
    const act = rows.length ? (rows[0].act === true || rows[0].sides?.L?.act === true) : true
    const asked = restPauseGoal(target, rows.length ? rows[0] : { act: true })
    const burstsOf = s => (isSideSet(s) ? [s.sides.L, s.sides.R] : [s])
      .reduce((n, x) => n + (Array.isArray(x?.clusters) ? x.clusters.reduce((m, c) => m + (Number(c?.r) || 0), 0) : 0), 0)
    const reps = rows.map(s => (s.done ? Math.max(0, (s.r || 0) - (act ? burstsOf(s) : 0)) : 0))
    return {
      mode, target, goal: act ? Math.max(1, Math.round(target.reps) || 1) : asked, reps,
      weight: loadOf(entry, rows),
      count: reps.length,
      low: reps.length ? Math.min(...reps) : 0,
      amrap: reps.length ? reps[reps.length - 1] : 0,
      ok: rows.length > 0 && rows[0].done === true && (rows[0].r || 0) >= asked
    }
  }
  const goal = rowGoals ? Math.max(...rowGoals) : (target.reps || 0)
  // Back-off sets (lib/backoff.js): each planned set after the first is held to its own weight,
  // stepped down from the top set as logged. Taking a back-off set lighter to get its reps is
  // not the sequence done, so it reads like a set short of its reps. Only a session that was
  // built with back-off sets carries the step; every other session reads exactly as before.
  const step = entry && entry.target ? Number(entry.target.backoffStep) || 0 : 0
  const top = step > 0 && sets.length ? Number(sets[0].w) || 0 : 0
  const heavyEnough = (s, k) => !(top > 0) || k === 0 || (Number(s.w) || 0) >= backoffAt(top, k, step) - 0.05
  const reps = sets.map((s, k) => (s.done && heavyEnough(s, k) ? (s.r || 0) : 0))
  return {
    mode, target, goal, reps,
    weight: loadOf(entry, sets),
    count: reps.length,                                   // the dimension bodyweight work grows (#33)
    low: reps.length ? Math.min(...reps) : 0,
    amrap: reps.length ? reps[reps.length - 1] : 0,       // Greyskull's final set
    ok: goal > 0 && enough && reps.length > 0 && reps.every((r, k) => r >= (rowGoals ? rowGoals[k] ?? goal : goal))
  }
}

/**
 * Every past session for one exercise, oldest first. `fallback` — see readSession.
 *
 * With a routine id, the sessions that routine trained (issue #216): a heavy day and a light day
 * of the same lift each progress on their own line, and a combined day that holds the lift twice
 * is read by the entry that belongs to the routine, not by whichever comes first. A routine with
 * no session of its own reads the exercise's whole history instead, so a new or copied routine
 * continues from where you are. Each session carries the routine it came from (`rid`) and the
 * plan it was built from (`planned`), so the caller can tell a borrowed or outdated baseline.
 * "Last time means → Any workout" (#770) reads the whole history as one line, routine or not.
 */
export function sessionsFor(S, exId, fallback, rid, { withEntry = false } = {}) {
  if (rid && !lastAcrossRoutines(S)) {
    const own = sessionsIn(S, exId, fallback, rid, withEntry)
    if (own.length) return own
  }
  return sessionsIn(S, exId, fallback, null, withEntry)
}

function sessionsIn(S, exId, fallback, rid, withEntry = false) {
  const out = []
  ;(S.workouts || []).forEach(w => {
    const matches = e => {
      if (!e || e.id !== exId || (rid && entryRoutineId(w, e) !== rid)) return false
      if (!withEntry) return true
      const cfg = { ...e.target, id: e.id }
      return !entryExcluded(w, e) && !adpOverridden(e) && !!adpHistoryAnchor(e, cfg, recordedAdpBw(w, profileUnit(S)))
    }
    const entries = w.entries || []
    // Prefer the matching load meaning within this workout; keep an incompatible
    // session as a boundary if there is no compatible occurrence here.
    const entry = (withEntry && entries.find(e => matches(e) && adpLoadMatches({ ...e.target, id: e.id }, fallback))) || entries.find(matches)
    if (!entry) return
    // A session that does not count for this exercise cannot become the baseline for its next
    // prescription. Exclusion is per-entry now (ENG-11): a legacy whole-workout
    // `excludeFromProgression` flag still excludes every entry; a merged rehab block excludes
    // only its own. `noProg` is frozen onto the entry at build time, so later routine edits
    // never rewrite it. This is the only progression-exclusion path in the file.
    if (entryExcluded(w, entry)) return
    if (!entry.sets.some(s => s.done && !isWarmupRow(s))) return
    const slot = entryRoutineId(w, entry)
    out.push({ d: w.d, ...(withEntry ? { entry, adpBw: recordedAdpBw(w, profileUnit(S)) } : {}), ...(slot ? { rid: slot } : {}), ...(entry.planned ? { planned: entry.planned } : {}), ...readSession(entry, fallback) })
  })
  return out
}

// --- triple progression (issue #179) ---------------------------------------------------------
//
// Reps, then sets, then load. `sets` is where a cycle starts (the base sets), `setsMax` where it
// tops out, and the rep range is double progression's (`repsMin`..`reps`). The base sets climb
// together from the bottom of the range to the top; then one set is added at the bottom and
// climbs alone to the top, then the next, until `setsMax` sets all sit at the top. Then the
// weight goes up and it starts over at the base sets and the bottom of the range:
//   3 × 8 → … → 3 × 12 → 12, 12, 12, 8 → … → 4 × 12 → … → 5 × 12 → +2.5 kg, 3 × 8
// Like everything here it is derived, never stored: each session carries the per-set aim it was
// built with (`target.rowReps`), and the next one is read off that and what was lifted.
// Without a `setsMax` above the base sets it is double progression with per-set aims.
export const MAX_TRIPLE_SETS = 10
export function tripleSetsOf(cfg) {
  const setsMin = Math.max(1, Math.round(Number(cfg?.sets)) || 1)
  const setsMax = Math.max(setsMin, Math.min(MAX_TRIPLE_SETS, Math.round(Number(cfg?.setsMax)) || setsMin))
  return { setsMin, setsMax }
}
// The per-set aim a session was asked for. A session from before triple (or a policy switch with
// no plan stamped to tell) has only its flat target: that many sets at those reps.
function tripleRowsOf(session, setsMin, setsMax, range) {
  const own = session?.target?.rowReps
  if (Array.isArray(own) && own.length) return own.map(r => Math.max(0, Number(r) || 0))
  const n = Math.min(setsMax, Math.max(setsMin, session?.target?.sets || setsMin))
  const reps = Math.min(range.reps, Math.max(range.repsMin, session?.target?.reps || session?.goal || range.repsMin))
  return Array(n).fill(reps)
}
// The number a session moves under triple progression: the weakest base set while the base sets
// climb together (all aims equal), else the set that was added last. More of it at the same
// weight is progress even when the session fell short of its aims.
function tripleActive(session) {
  const rows = session?.target?.rowReps
  const reps = session?.reps || []
  if (!Array.isArray(rows) || !rows.length) return session?.low || 0
  if (rows.every(r => r === rows[0])) return Math.min(...rows.map((_, k) => reps[k] || 0))
  return reps[rows.length - 1] || 0
}
const sameRows = (a, b) => JSON.stringify(a?.target?.rowReps || null) === JSON.stringify(b?.target?.rowReps || null)

// Checks how many sessions in a row ended in a miss, counting back from the most recent. 
// Now two things end a stall streak (besides a hit of course):
//   - A change of weight ends the streak (per pr !93). 
//     Rationale: deload should reflect the failures in sessions with weight that earned it. Not the lighter weight that follows;
//   - Under double progression, a session that beat its best at the current weight.
export function stallCount(sessions, policy) {
  let n = 0
  for (let i = sessions.length - 1; i >= 0; i--) {
    if (sessions[i].ok) break
      if (i < sessions.length -1 && sessions[i].weight !== sessions[i+1].weight) break
    // So does an edit of the plan (issue #275): misses against the old sets × reps say nothing
    // about the new ones. Only sessions that both carry their plan can show one.
    if (i < sessions.length - 1 && sessions[i].planned && sessions[i + 1].planned && !samePlan(sessions[i].planned, sessions[i + 1].planned, policy)) break
    // Next part limits policy to double. Why? Double is the only policy that deliberately asks for less than it grades against
    // (Since it is geared towards climbing through a rep range). 
    // Specifically, `aim` (see `const aim`) climbs from the bottom of the range while `ok` needs the top. 
    // The following mechanism ensures that a beat of the best at this weight now counts as progress instead of a stall
    // Without this a wider range than two reps would lead to a deload, despite progress (since it could never reach the top within the DELOAD_AFTER))
    // Linear and greyskull remain unaffected, as they should. 
    if (policy === 'double') {
      // Following checks within scope of the current session's weight. Deliberately not every session ever done at this weight.
      // Rationale: Rebuilding after a deload must not be measured against the reps managed before the deload.
      const run = []
      for (let j = i - 1; j >= 0 && sessions[j].weight === sessions[i].weight; j--) run.push(sessions[j].low) // Checks the lowest rep count of each session in the run
      if (run.length && sessions[i].low > Math.max(...run)) break // Beating the best of the current run is progress
    }
    // Triple asks for less than the top as well, one set at a time once sets are being added, so
    // the same escape applies to the number it is moving (tripleActive), against the sessions
    // that asked for the same thing at this weight.
    if (policy === 'triple') {
      const run = []
      for (let j = i - 1; j >= 0 && sessions[j].weight === sessions[i].weight && sameRows(sessions[j], sessions[i]); j--) run.push(tripleActive(sessions[j]))
      if (run.length && tripleActive(sessions[i]) > Math.max(...run)) break
    }
    n++ // increment stall count when no escape conditions were met
  }
  return n
}

// --- undulating (daily undulating periodisation) --------------------------------------------
//
// Three kinds of day in turn, medium → heavy → light → medium …: the plan's reps, about 60 % of
// them, and about 150 % of them. The day a session was is stamped on its target (`target.dup`,
// 0..2), so the next one is simply the one after it. It reads the exercise's whole history, not
// one routine's: undulating is usually one lift spread over the week's different days, and three
// routines would otherwise each run their own rotation.
// The weight is never stored either. It comes from the best estimated max (Epley, on the weakest
// set) of the last three loaded sessions, at about two reps in reserve for the day's reps, on the
// load grid. More reps at the same weight raise that estimate, so the weights climb with you, and
// one bad day does not drag the next ones down.
// Idea and first version of the extra progression templates by giulioleuci (#823 to #825).
export const DUP_DAYS = ['medium', 'heavy', 'light']
const DUP_RIR = 2
const DUP_LOOKBACK = 3
/** The reps of one undulating day, from the plan's reps; per-side work stays even. */
export function dupReps(cfg, day) {
  const stride = repStep(cfg || {})
  const base = Math.max(stride, Math.round(Number(cfg?.reps)) || 8)
  const f = day === 'heavy' ? 0.6 : day === 'light' ? 1.5 : 1
  return Math.max(stride, Math.round((base * f) / stride) * stride)
}
/** Which undulating day comes next: the one after the last stamped session, else the medium day. */
export function dupDayIndex(sessions) {
  for (let i = sessions.length - 1; i >= 0; i--) {
    const d = sessions[i]?.target?.dup
    if (Number.isInteger(d) && d >= 0 && d < DUP_DAYS.length) return (d + 1) % DUP_DAYS.length
  }
  return 0
}
/** The best estimated max of the last few loaded sessions, or null. */
export function recentEstimatedMax(sessions, perSide = false, lookback = DUP_LOOKBACK) {
  const loaded = sessions.filter(s => s.mode === 'reps' && s.weight > 0 && s.low > 0).slice(-lookback)
  const est = loaded.map(s => epley1RM(s.weight, perSide ? s.low / 2 : s.low)).filter(v => v > 0)
  return est.length ? Math.max(...est) : null
}

// --- shorter rests (density) ------------------------------------------------------------------
// Same weight and reps, rest a step shorter after every clean session down to a floor; a clean
// session at the floor earns the next weight and the rest starts over. The rest a session was
// given is the one stamped on its target (target.restSec), which the rest timer runs on too.
// The rest you actually took is not measured: the timer is the honest part, skipping it is on you.
export const DENSITY_STEP = 15
export const DENSITY_FLOOR = 45
export function densityRestOf(S, cfg) {
  const start = cfg?.restSec > 0 ? cfg.restSec : S?.restSec > 0 ? S.restSec : 90
  const floor = Math.min(start, cfg?.restMin > 0 ? cfg.restMin : DENSITY_FLOOR)
  return { start, floor }
}

function bodyweightPrescription(cfg, last, policy) {
  const goal = last.goal || cfg.reps || 0
  // The set count this has reached: the plan's, or more once the ceiling below added sets.
  // Read off the last session's target, or the added set lasted one session and the next
  // clean one dropped back to the plan's count (issue #33 means it to stay). Only a session
  // that stamped its plan can say so — this plan, or it would have restarted above. An older
  // one's target may hold a set count from a plan cut since, and it would be kept for good.
  const planSets = Math.max(1, cfg.sets || 1)
  const reached = last.planned ? Math.max(planSets, (last.target && last.target.sets) || 0) : planSets
  const keep = reached > planSets ? { sets: reached } : {}
  if (!last.ok || goal <= 0) return { policy, kind: 'hold', weight: 0, reps: goal || undefined, ...keep, why: ['Bodyweight: same target again until every set is clean.'] }
  // A ceiling turns "+1 rep forever" into a plan (issue #33). Past the top of the range the
  // reps go back to the bottom and a set is added instead, which is how bodyweight work
  // actually progresses once a set of 30 push-ups stops being a strength stimulus.
  const top = cfg.repsMax > 0 ? cfg.repsMax : 0
  if (top > 0 && goal >= top) {
    const sets = reached + 1
    const bottom = Math.max(1, Math.min(cfg.reps || top, top))
    if (sets <= MAX_BW_SETS) return { policy, kind: 'up', weight: 0, reps: bottom, sets, why: ['{0} reps in every set! Add a set and go back to {1}.', goal, bottom] }
    // Out of sets worth adding: more volume is no longer the answer, load or a harder
    // variation is — and that is a decision for a person, not a policy.
    return { policy, kind: 'hold', weight: 0, reps: goal, ...keep, why: ['{0} sets of {1}. Time to add weight or try a harder variation.', sets - 1, goal] }
  }
  // Unilateral work steps by two, so the total stays even and both sides get the rep.
  const next = goal + repStep(cfg)
  return { policy, kind: 'up', weight: 0, reps: next, ...keep, why: ['Bodyweight: every rep last time, so go for {0} this time.', next] }
}

// The caller has a valid assisted anchor and a legal minimum-assistance next load.
// Only the prescribed rows at that floor may earn a rep/sets increase, using the
// same native bodyweight ceiling.
export function adpZeroClimb(cfg, last, firstReps, allAtZero, minimum = 0, configured = false) {
  const stride = repStep(cfg)
  const { repsMin, reps } = normalizeRepRange(cfg.reps, cfg.repsMin, stride)
  if (!isAssisted(cfg) || !Number.isFinite(firstReps) || firstReps <= 0 || (!configured && firstReps < repsMin / stride)) return null
  if (last.target?.weight !== minimum || !last.planned || !(last.goal >= repsMin && last.goal <= reps) || last.goal % stride !== 0) {
    return { policy: 'adp', kind: 'hold', weight: minimum, reps: repsMin, sets: Math.max(1, cfg.sets || 1) }
  }
  return { ...bodyweightPrescription({ ...cfg, reps: repsMin, repsMax: reps }, {
    ...last, ok: last.ok && allAtZero === true && firstReps >= last.goal / stride,
  }, 'adp'), weight: minimum }
}

/**
 * The next prescription for one exercise.
 *
 * Returns `{ weight, reps, sec, why, kind }` — `kind` being one of
 * first | up | hold | deload | off, and `why` a translatable template + args so the app can
 * always answer "why this number?". A field the policy has no opinion on comes back
 * undefined and the caller keeps whatever the plan said — for reps, unless the profile starts
 * planned sessions from the last session, in which case the rows keep last time's (see
 * startsFromLast in session-start.js).
 */
export function nextPrescription(S, cfg, routine, options = {}) {
  const p = nativePrescription(S, cfg, routine, options)
  if (p.policy === 'adp' || p.weight == null) return p
  const list = assistanceWeights(S, cfg, adpOpeningLimit(S, cfg))
  if (list == null) return p
  const weight = ownedCeil(list, p.weight)
  if (weight != null) return { ...p, weight }
  const { weight: _, ...manual } = p
  return { ...manual, kind: 'hold', why: ['No suitable weight is available.'] }
}

function nativePrescription(S, cfg, routine, { planned = null, useForecast = true } = {}) {
  const mode = modeOf(cfg)
  const policy = policyFor(cfg, routine, mode, profileRule(S))
  if (policy === 'adp') {
    if (!adpSupported(S, cfg)) return { policy: 'off', kind: 'off' }
    return nextAdpPrescription(S, cfg, routine, planned, useForecast) || { policy, kind: 'first' }
  }
  // An exercise kept per gym (#988, lib/gym-split.js) progresses from this gym's (or brand's)
  // sessions only: 15 kg on one cable stack says nothing about the next weight on another.
  S = gymSplitView(S, cfg?.id)
  const unit = S.unit || 'kg'
  const inc = mode === 'time'
    ? (cfg.inc > 0 ? cfg.inc : DEFAULT_SEC_INCREMENT)
    : weightIncrement(cfg, unit)
  if (policy === 'off') return { policy, kind: 'off' }
  // An assistance machine progresses downwards: the stack carries part of your weight, so the
  // reward for a clean session is less help, and a stall means taking more (issue #232). Only
  // the direction changes — the step, the grid and the stall counting are the same.
  const assisted = isAssisted(cfg)
  // The dumbbells you own (issue #376, lib/dumbbells.js), when the profile has listed them and
  // this is a dumbbell lift: a raise goes to the next bell up (a double jump two up), a deload
  // to the owned bell nearest the deload target, and at the heaviest bell the weight holds.
  // Without a list, null, and the increment's grid decides as it always did. A machine with its
  // own stack listed (#688) walks that list the same way.
  const owned = mode === 'reps' && !assisted ? ownedWeightsFor(S, cfg) : null
  const assistance = mode === 'reps' ? assistanceWeights(S, cfg, adpOpeningLimit(S, cfg)) : null
  const harder = (weight, step) => (assisted ? assistance
    ? ownedDown(assistance, weight, step > inc ? 2 : 1) ?? weight
    : Math.max(0, addStep(weight, -step, inc))
    : owned ? ownedUp(owned, weight, step > inc ? 2 : 1) ?? weight
      : addStep(weight, step, inc))
  const easier = weight => (assisted ? assistance ? ownedUp(assistance, weight) ?? weight : addStep(weight, inc, inc) : owned ? ownedDeload(owned, weight, DELOAD_FACTOR) : deloadTo(weight, inc))
  // At the heaviest bell there is nothing to raise to: the weight holds and the line says why.
  const topped = weight => assistance ? ownedDown(assistance, weight) == null : !!owned && ownedUp(owned, weight) == null
  // A machine's own stack (#688) walks the same way; only the line at the top says which it is.
  const onStack = !!owned && ownedKindFor(S, cfg) === 'stack'
  const toppedOut = (weight, extra = {}) => ({ policy, kind: 'hold', weight, ...extra, why: assistance ? ['No lighter weight is available.'] : onStack
    ? ['That’s the whole stack: {0} {1} is the heaviest it goes, so the weight stays.', weight, unit]
    : ['You’ve outgrown the rack: {0} {1} is your heaviest dumbbell, so the weight stays.', weight, unit] })


  // The routine's own sessions of this exercise, or the exercise's whole history when the
  // routine has none yet (issue #216) — see sessionsFor.
  const sessions = sessionsFor(S, cfg.id, cfg, routine?.id).filter(s => s.mode === mode)
  const last = sessions[sessions.length - 1]
  // Triple progression starts a cycle at the base sets and the bottom of the range, so its first
  // session does too; the weight is still the plan's.
  const triple = policy === 'triple' && mode === 'reps'
  const range3 = triple ? normalizeRepRange(cfg.reps || 10, cfg.repsMin, repStep(cfg)) : null
  const sets3 = triple ? tripleSetsOf(cfg) : null
  const startRows = reps => Array(sets3.setsMin).fill(reps)
  // Steady double progression starts a range at its bottom, every set together.
  const steady = policy === 'steady' && mode === 'reps'
  const rangeS = steady ? normalizeRepRange(cfg.reps || last?.goal || 10, cfg.repsMin, repStep(cfg)) : null
  if (policy === 'ladder' && mode === 'reps') return ladderPrescription(S, cfg, last, policy)
  if (policy === 'undulating' && mode === 'reps') {
    const out = undulatingPrescription(S, cfg, { policy, inc, unit, owned, assisted })
    if (out) return out
  }
  if (!last) {
    if (steady) return { policy, kind: 'first', reps: rangeS.repsMin, rowReps: Array(Math.max(1, cfg.sets || 1)).fill(rangeS.repsMin), why: ['Nothing logged yet, so this session sets the baseline.'] }
    if (triple) return { policy, kind: 'first', reps: range3.repsMin, sets: sets3.setsMin, rowReps: startRows(range3.repsMin), why: ['Nothing logged yet, so this session sets the baseline.'] }
    return { policy, kind: 'first', why: ['Nothing logged yet, so this session sets the baseline.'] }
  }

  // A configured assistance machine can climb at zero only from actual zero proof.
  if (assistance != null && last.weight <= 0) {
    const actual = lastEntryFor(S, cfg.id, routine?.id)?.sets || []
    if (!actual.length || !actual.every(row => adpFirstSetFacts(row, isPerSide(cfg), true)?.weight === 0)) {
      return { policy, kind: 'hold', ...(cfg.weight > 0 ? { weight: cfg.weight } : {}),
        why: ['No weight logged last time. Enter what you lift and progression takes it from there.'] }
    }
  }

  // Start again from the plan (issue #275) when the last session was built from a different one:
  // the routine's sets or reps were edited since, or the session is borrowed from another routine
  // (this one has none of its own yet, see sessionsFor) whose plan was not this one's. Its
  // numbers were judged against the old target, so they cannot say where the new one stands —
  // a bodyweight goal climbing from the old count, or a deload aimed at reps and sets the
  // routine no longer asks for. The sets and reps are the routine's own (double progression aims
  // inside its new range, from what you managed).
  // A borrowed session saved before plans were stamped is taken as a different plan.
  // With "Last time means → Any workout" (#770) another routine's session is not borrowed, it is
  // simply the last one: one line of progress across routines, so only an edit of this routine's
  // own plan restarts it. Held against the other routine's plan, Monday's 3 × 5 would restart
  // Thursday's 3 × 8 every single week.
  const across = lastAcrossRoutines(S)
  const borrowed = !!routine?.id && !across && last.rid !== routine.id
  const ownPlan = !across || !routine?.id || last.rid === routine.id
  // Under double and steady progression the sets are not part of the plan (samePlan), except for a
  // bodyweight climb: there the sets are what progression adds, so a count edited away from the
  // one it reached has to start again.
  const setsPolicy = mode === 'reps' && !(last.weight <= 0 && climbsReps(cfg)) ? policy : undefined
  if (last.planned && ownPlan ? planChanged(last.planned, cfg, setsPolicy) : borrowed) {
    const why = borrowed ? ['First time in this routine, so starting from its own target.'] : ['Plan changed, so starting from your new target.']
    // The weight holds at what was last lifted, unless the plan's own weight is not the one the
    // session was built from: the same edit that turned 3 × 5 @ 100 into 3 × 10 @ 70 set 70,
    // and 102.5 × 10 is a load never lifted for those reps. A routine whose weight nobody
    // touched still carries the one it was created with, so there the history decides.
    const set = cfg.weight > 0 && last.planned && (last.planned.weight ?? null) !== cfg.weight ? { weight: cfg.weight } : null
    if (mode === 'time') return { policy, kind: 'hold', ...set, sec: cfg.sec || last.goal || undefined, why }
    if (!set && last.weight <= 0 && climbsReps(cfg)) return { policy, kind: 'hold', weight: 0, reps: cfg.reps || undefined, why }
    // A loaded lift logged at 0 had no weight typed in (see below): the plan's, if it has one.
    const held = set || (last.weight > 0 ? { weight: last.weight } : cfg.weight > 0 ? { weight: cfg.weight } : {})
    if (triple) {
      // The base sets, at the reps managed (as double progression aims), or the bottom with a
      // new weight. Sets added under the old plan say nothing about the new set range.
      const aim = set ? range3.repsMin : Math.min(range3.reps, Math.max(range3.repsMin, last.low + repStep(cfg)))
      return { policy, kind: 'hold', ...held, reps: aim, sets: sets3.setsMin, rowReps: startRows(aim), why }
    }
    if (policy === 'double' || steady) {
      const range = normalizeRepRange(cfg.reps || last.goal || 10, cfg.repsMin, repStep(cfg))
      // A new weight starts at the bottom of the range, the way a raise does: the reps managed
      // were managed at another load.
      const aim = set ? range.repsMin : Math.min(range.reps, Math.max(range.repsMin, last.low + repStep(cfg)))
      return { policy, kind: 'hold', ...held, reps: aim, why }
    }
    return { policy, kind: 'hold', ...held, reps: cfg.reps || undefined, why }
  }

  const stalls = stallCount(sessions, policy)
  const deloadAt = DELOAD_AFTER[policy] || 3

  if (mode === 'time') {
    if (last.ok) {
      const sec = (last.goal || cfg.sec || 0) + inc
      return { policy, kind: 'up', sec, why: ['Held every set for the full time. Target goes up by {0}s.', inc] }
    }
    if (stalls >= deloadAt) {
      const sec = deloadTo(last.goal || cfg.sec || 0, 5)
      return { policy, kind: 'deload', sec, why: ['Short {0} sessions in a row. Back off to {1}s and build up again.', stalls, sec] }
    }
    return { policy, kind: 'hold', sec: last.goal || cfg.sec, why: ['Came up short last time. Same target again.'] }
  }

  const w = last.weight
  // Bodyweight work carries no external load, so there is nothing to add or take away —
  // "deload your push-ups to 2.5 kg" is not advice. Progress in reps instead. This runs ahead
  // of the individual policies because it is true for all of them. The trigger is work with no
  // load to enter logged without one (climbsReps): a dip done with a belt has a load to progress
  // and belongs on the normal policies.
  if (w <= 0 && climbsReps(cfg) && (!assistance || assistance.includes(0))) return bodyweightPrescription(cfg, last, policy)
  // A loaded lift logged at 0 had its weight never typed in — a quick-added exercise starts at
  // 0 kg. Climbing its reps as though it were a push-up turned a 2 × 10 bench into 2 × 11, 12…
  // There is nothing to progress from, so it asks for the weight: the plan's, when it has one.
  // Only a bar, a bell, a stack or a sled gets here; an ab wheel at 0 climbed reps above.
  if (w <= 0) return { policy, kind: 'hold', ...(cfg.weight > 0 ? { weight: cfg.weight } : {}), why: ['No weight logged last time. Enter what you lift and progression takes it from there.'] }

  // Epley deloads apply only to externally loaded rep work. Keep the prescribed target from the
  // session that stalled (falling back field-by-field to the current config), while the logged
  // weight remains the hard upper bound for the selected candidate.
  const epleyDeload = () => {
    // Epley reads load as the work done; on an assistance machine it is the work taken away.
    if (assisted) return null
    if (mode !== 'reps' || (policy !== 'linear' && policy !== 'double' && policy !== 'steady')) return null
    const previous = last.target || {}
    const target = {
      ...cfg,
      ...previous,
      weight: previous.weight ?? cfg.weight,
      reps: previous.reps ?? cfg.reps,
      repsMin: previous.repsMin ?? cfg.repsMin,
      // The sets are always the plan's: a loaded lift never gets a set count from progression,
      // so an older one here can only be a plan since edited — and would grow the session back.
      sets: cfg.sets ?? previous.sets,
      bodyweight: previous.bodyweight ?? cfg.bodyweight,
      side: previous.side ?? cfg.side,
      intensifier: previous.intensifier ?? cfg.intensifier
    }
    // Rest-pause rows have burst reps rather than an independent rep prescription. Warm-up rows
    // are already removed by readSession; bodyweight (including added-weight bodyweight) stays
    // on the ordinary non-load progression path.
    if (isBw(target) || target.intensifier?.type === 'restpause') return null
    const candidate = selectDeloadCandidate({
      currentWeight: w,
      targetWeight: target.weight,
      targetReps: target.reps,
      step: inc,
      factor: deloadFactorOf(cfg),
      reps: target.reps,
      repsMin: policy === 'double' || policy === 'steady' ? target.repsMin : undefined,
      perSide: isPerSide(target),
      owned
    })
    if (!candidate) return null
    const held = candidate.weight >= w
    return {
      policy,
      kind: 'deload',
      weight: candidate.weight,
      reps: candidate.reps,
      sets: target.sets,
      target1RM: candidate.target1RM,
      deloadFactor: candidate.factor,
      why: held
        ? ['Stuck for {0} sessions. Hold {1} {2} and use {3} reps.', stalls, candidate.weight, unit, candidate.reps]
        : ['Stuck for {0} sessions. Epley deload to {1} {2} for {3} reps.', stalls, candidate.weight, unit, candidate.reps]
    }
  }

  if (triple) {
    const top = range3.reps
    const bottom = range3.repsMin
    const { setsMin, setsMax } = sets3
    const step = repStep(cfg)
    const rows = tripleRowsOf(last, setsMin, setsMax, range3)
    const out = (kind, weight, next, why) => ({ policy, kind, weight, reps: next[0], sets: next.length, rowReps: next, why })
    if (stalls >= deloadAt) {
      // Back to the start of a cycle at a lighter load. Epley picks it: the estimated max from
      // the stalled session's top aim, less the deload factor, at the bottom of the range, on
      // the weight grid and below what was lifted. An assistance machine takes more help instead.
      let dw = null
      if (!assisted) {
        const perSide = isPerSide(cfg)
        const target1RM = deloadTarget1RM(w, Math.max(...rows), deloadFactorOf(cfg), perSide)
        const ideal = target1RM == null ? null : target1RM / (1 + (perSide ? bottom / 2 : bottom) / 30)
        const grid = ideal == null ? [] : positiveGridAround(ideal, inc, w, true)
        if (grid.length) dw = grid.reduce((a, b) => (Math.abs(b - ideal) < Math.abs(a - ideal) ? b : a))
      }
      if (dw == null) dw = easier(w)
      return out('deload', dw, startRows(bottom), assisted
        ? ['Stuck for {0} sessions. Back to {1} {2} of help, start again at {3} sets of {4}.', stalls, dw, unit, setsMin, bottom]
        : ['Stuck for {0} sessions. Deload to {1} {2} and start again at {3} sets of {4}.', stalls, dw, unit, setsMin, bottom])
    }
    // Short of the aims: the same sets and reps again. Unlike double progression nothing is cut,
    // and an added set is not taken away; more reps than before still counts (stallCount).
    if (!last.ok) return out('hold', w, rows, stalls === 0
      ? ['Short of the target, but more reps than before. Same sets and reps again.']
      : ['Missed reps last time. Same sets and reps again ({0} of {1} to go).', deloadAt - stalls, deloadAt])
    // Hit: read on from what was lifted, capped at the top, so reps beyond the aim count.
    const got = rows.map((r, k) => Math.min(top, Math.max(r, last.reps[k] || 0)))
    const climb = v => Math.min(top, Math.max(bottom, v + step))
    const n = got.length
    const baseLow = Math.min(...got.slice(0, Math.min(n, setsMin)))
    if (n <= setsMin && baseLow < top) {
      const aim = climb(baseLow)
      return out('hold', w, Array(Math.max(n, setsMin)).fill(aim), ['Same weight, aim for {0} reps in every set.', aim])
    }
    const active = got[n - 1]
    if (n > setsMin && active < top) {
      const aim = climb(active)
      return out('hold', w, [...got.slice(0, n - 1).map(() => top), aim], ['Same weight, aim for {0} reps on the last set.', aim])
    }
    if (n < setsMax) return out('up', w, [...got.map(() => top), bottom], ['{0} reps in every set! Add a set at {1} reps.', top, bottom])
    if (assistance && topped(w)) return out('hold', w, got, ['No lighter weight is available.'])
    return out('up', harder(w, inc), startRows(bottom), assisted
      ? ['Top of the range on all {0} sets. {1} {2} less help, back to {3} sets of {4}.', n, inc, unit, setsMin, bottom]
      : ['Top of the range on all {0} sets. {1} {2} more, back to {3} sets of {4}.', n, inc, unit, setsMin, bottom])
  }

  if (steady) {
    const top = rangeS.reps
    const bottom = rangeS.repsMin
    const step = repStep(cfg)
    // The target the last session was held to, inside today's range: a session from before the
    // switch to this rule held to the top of the range starts where it stands.
    const aim = Math.min(top, Math.max(bottom, last.goal || bottom))
    if (last.ok && aim >= top) {
      if (topped(w)) return toppedOut(w, { reps: top })
      const up = harder(w, inc)
      const by = owned || assistance ? Math.round(Math.abs(up - w) * 100) / 100 : inc
      return {
        policy, kind: 'up', weight: up, reps: bottom,
        why: assisted
          ? ['Top of the rep range in every set. {0} {1} less help, back to {2} reps.', by, unit, bottom]
          : ['Top of the rep range in every set. {0} {1} more, back to {2} reps.', by, unit, bottom]
      }
    }
    if (last.ok) {
      const next = Math.min(top, aim + step)
      return { policy, kind: 'hold', weight: w, reps: next, why: ['Every set hit {0}. Same weight, {1} reps this time.', aim, next] }
    }
    if (stalls >= deloadAt) {
      const selected = epleyDeload()
      if (selected) return selected
      const dw = easier(w)
      return {
        policy, kind: 'deload', weight: dw, reps: bottom,
        why: assisted
          ? ['Stuck for {0} sessions. Back to {1} {2} of help, then build up again.', stalls, dw, unit]
          : ['Stuck for {0} sessions. Deload to {1} {2}.', stalls, dw, unit]
      }
    }
    return { policy, kind: 'hold', weight: w, reps: aim, why: ['Not every set reached {0} yet. Same weight and target again ({1} of {2} to go).', aim, deloadAt - stalls, deloadAt] }
  }

  if (policy === 'density') {
    const { start, floor } = densityRestOf(S, cfg)
    const had = last.target && last.target.restSec > 0 ? last.target.restSec : start
    const rest = Math.min(start, Math.max(floor, had))
    if (last.ok && rest - DENSITY_STEP >= floor) {
      const next = rest - DENSITY_STEP
      return { policy, kind: 'hold', weight: w, rest: next, why: ['Every set clean. Same weight with {0}s less rest: {1}s.', DENSITY_STEP, next] }
    }
    if (last.ok) {
      if (topped(w)) return toppedOut(w, { rest })
      const up = harder(w, inc)
      const by = owned || assistance ? Math.round(Math.abs(up - w) * 100) / 100 : inc
      return { policy, kind: 'up', weight: up, rest: start, why: assisted
        ? ['Clean at your shortest rest. {0} {1} less help, rest back to {2}s.', by, unit, start]
        : ['Clean at your shortest rest. {0} {1} more, rest back to {2}s.', by, unit, start] }
    }
    // Missing reps on short rest is the rest talking, so a stall gives the rest back, not the weight.
    if (stalls >= deloadAt && rest < start) {
      const back = Math.min(start, rest + 2 * DENSITY_STEP)
      return { policy, kind: 'deload', weight: w, rest: back, why: ['Stuck for {0} sessions. Same weight with more rest: {1}s.', stalls, back] }
    }
    if (stalls >= deloadAt) {
      const dw = easier(w)
      return { policy, kind: 'deload', weight: dw, rest: start, why: assisted
        ? ['Stuck for {0} sessions. Back to {1} {2} of help, then build up again.', stalls, dw, unit]
        : ['Stuck for {0} sessions. Deload to {1} {2}.', stalls, dw, unit] }
    }
    return { policy, kind: 'hold', weight: w, rest, why: ['Missed reps last time. Same weight and rest again ({0} of {1} to go).', deloadAt - stalls, deloadAt] }
  }

  if (policy === 'double') {
    const range = normalizeRepRange(cfg.reps || last.goal || 10, cfg.repsMin, repStep(cfg))
    const top = range.reps
    const bottom = range.repsMin
    // `last.ok` only means "matched whatever was recorded as this session's target" - and that
    // target can sit below the top of the range: the bottom stamped after a raise, or a count
    // from before the exercise moved to double progression. Hitting it is compliance with that
    // session, not "reached the top". Double progression must not add weight until every set
    // actually reaches the top of the range (issue #278).
    if (last.ok && last.low >= top) {
      if (topped(w)) return toppedOut(w, { reps: top })
      const up = harder(w, inc)
      // Over owned bells the step is whatever the next one is: 9 → 11 is 2 kg, 18 → 19 is 1.
      const by = owned || assistance ? Math.round(Math.abs(up - w) * 100) / 100 : inc
      return {
        policy, kind: 'up', weight: up, reps: bottom,
        why: assisted
          ? ['Top of the rep range in every set. {0} {1} less help, back to {2} reps.', by, unit, bottom]
          : ['Top of the rep range in every set. {0} {1} more, back to {2} reps.', by, unit, bottom]
      }
    }
    if (stalls >= deloadAt) {
      const selected = epleyDeload()
      if (selected) return selected
      const dw = easier(w)
      return {
        policy, kind: 'deload', weight: dw, reps: bottom,
        why: assisted
          ? ['Stuck for {0} sessions. Back to {1} {2} of help, then build up again.', stalls, dw, unit]
          : ['Stuck for {0} sessions. Deload to {1} {2}.', stalls, dw, unit]
      }
    }
    const aim = Math.min(top, Math.max(bottom, last.low + repStep(cfg)))
    return { policy, kind: 'hold', weight: w, reps: aim, why: ['Same weight, aim for {0} reps this time.', aim] }
  }

  // linear + greyskull
  if (last.ok) {
    // Greyskull's final set is taken to failure: double the target reps there and you have
    // earned a double jump.
    const dbl = policy === 'greyskull' && last.goal > 0 && last.amrap >= last.goal * 2
    if (topped(w)) return toppedOut(w)
    const up = harder(w, dbl ? inc * 2 : inc)
    // Over owned bells the jump is the distance to the bell it lands on.
    const step = owned || assistance ? Math.round(Math.abs(up - w) * 100) / 100 : dbl ? inc * 2 : inc
    return {
      policy, kind: 'up', weight: up,
      why: dbl
        ? ['Last set hit {0} reps, twice the target! Take a double jump of {1} {2}.', last.amrap, step, unit]
        : assisted
          ? ['Every rep last time. {0} {1} less help.', step, unit]
          : ['Every rep last time. {0} {1} more.', step, unit]
    }
  }
  if (stalls >= deloadAt) {
    const selected = epleyDeload()
    if (selected) return selected
    const dw = easier(w)
    return {
      policy, kind: 'deload', weight: dw,
      why: assisted
        ? ['Missed reps. {0} {1} of help while you build back up.', dw, unit]
        : stalls > 1
          ? ['Missed reps {0} sessions running. Reset to {1} {2} and work back up.', stalls, dw, unit]
          : ['Missed reps. Reset to {0} {1} and work back up.', dw, unit]
    }
  }
  return { policy, kind: 'hold', weight: w, why: ['Missed reps last time. Same weight again ({0} of {1} to go).', deloadAt - stalls, deloadAt] }
}

// The undulating day's prescription, or null to fall back to the shared rules: nothing loaded yet
// (a bodyweight lift climbs reps, a first session sets the baseline) or an assistance machine,
// whose "max" would be the help it gives.
// The skill ladder (lib/ladders.js): reps climb one at a time while every set is clean, at the
// top of the range every set has to hit it, and then the plan names the next rung (`next`, an
// exercise id) for the workout to offer. The reps start at the bottom on the new rung (a new
// exercise has its own history). No deload: a missed session just repeats. A weighted rung
// (a belt, a vest) keeps its weight; nothing here ever adds any.
export const LADDER_TOP = 12
export const LADDER_BOTTOM = 5
function ladderPrescription(S, cfg, last, policy) {
  // Per-side work steps by two, so the total stays even and each side gets whole reps.
  const k = repStep(cfg)
  const range = normalizeRepRange(cfg.reps || LADDER_TOP, cfg.repsMin ?? Math.min(LADDER_BOTTOM, Math.max(1, (cfg.reps || LADDER_TOP) - 1)), k)
  const weight = last && last.weight > 0 ? { weight: last.weight } : {}
  if (!last) return { policy, kind: 'first', reps: range.repsMin, rowReps: Array(Math.max(1, cfg.sets || 1)).fill(range.repsMin), why: ['Nothing logged yet, so this session sets the baseline.'] }
  // An odd goal (stamped before this step, or from a plain range) rounds down to a whole pair.
  const goal = Math.max(range.repsMin, Math.min(range.reps, Math.floor((last.goal || range.repsMin) / k) * k))
  if (!last.ok) return { policy, kind: 'hold', ...weight, reps: goal, why: ['Not every set made {0} yet. Same again.', goal] }
  if (goal >= range.reps) {
    const next = nextRung(S, cfg.id)
    return next
      ? { policy, kind: 'ladder', ...weight, reps: range.reps, next, why: ['Every set at {0}. You’re ready for the next rung.', range.reps] }
      : { policy, kind: 'hold', ...weight, reps: range.reps, why: ['Top of the ladder. Add weight, slow the tempo or make your own next rung.'] }
  }
  return { policy, kind: 'up', ...weight, reps: goal + k, why: ['Every set hit {0}. One more rep each.', goal] }
}

function undulatingPrescription(S, cfg, { policy, inc, unit, owned, assisted }) {
  if (assisted) return null
  const all = sessionsFor(S, cfg.id, cfg, null).filter(s => s.mode === 'reps')
  const day = dupDayIndex(all)
  const reps = dupReps(cfg, DUP_DAYS[day])
  const perSide = isPerSide(cfg)
  const max = recentEstimatedMax(all, perSide)
  if (!(max > 0)) {
    const lastW = all.length ? all[all.length - 1].weight : 0
    if (all.length && !(lastW > 0)) return null
    return { policy, kind: 'first', dup: day, reps, why: ['Nothing logged yet, so this session sets the baseline.'] }
  }
  const ideal = max / (1 + ((perSide ? reps / 2 : reps) + DUP_RIR) / 30)
  let weight
  if (owned) {
    const near = ownedAround(ideal, owned, Math.max(...owned))
    weight = near.length ? near.reduce((a, b) => (Math.abs(b - ideal) < Math.abs(a - ideal) ? b : a)) : owned[0]
  } else weight = Math.max(inc, snapWeight(ideal, inc))
  // Compared with the last session of the same kind of day: that is what "up" means here.
  const prev = [...all].reverse().find(s => s.target && s.target.dup === day && s.weight > 0)
  const kind = prev && weight > prev.weight + 1e-9 ? 'up' : 'hold'
  const why = day === 1 ? ['Heavy day: {0} reps at {1} {2}, from your estimated max of {3} {2}.', reps, weight, unit, round1(max)]
    : day === 2 ? ['Light day: {0} reps at {1} {2}, from your estimated max of {3} {2}.', reps, weight, unit, round1(max)]
      : ['Medium day: {0} reps at {1} {2}, from your estimated max of {3} {2}.', reps, weight, unit, round1(max)]
  return { policy, kind, dup: day, weight, reps, why }
}

/**
 * Apply a prescription to freshly built sets. Only the fields the policy actually decided
 * are touched, and only on sets that have not been logged yet. `floor` is the lift's bar
 * (history.js barFloor), which the re-ramped warm-ups never go under. `assisted` (exercises.js
 * isAssisted): an assistance machine, whose warm-ups ramp down from more help instead.
 */
export function applyPrescription(sets, p, step = 2.5, floor = 0, assisted = false) {
  // A first session has nothing to prescribe from, except triple progression's start of a cycle
  // and an ADP baseline's explicit starting load.
  if (!p || p.kind === 'off'
    || (p.kind === 'first' && !p.rowReps && !(p.policy === 'adp' && p.weight != null))) return sets
  const provenZero = (p.policy === 'adp' || (assisted && Array.isArray(step) && step.includes(0))) && ['first', 'up', 'hold', 'deloadweek'].includes(p.kind)
  const prescribeWeight = row => {
    const w = p.weight
    if (w == null) return row
    const next = { ...row, w }
    if (provenZero && w === 0) next.adpZero = true
    else delete next.adpZero
    return next
  }
  const out = sets.map(s => {
    // Never rewrite a logged set (a ticked warm-up falling through here would be the data-loss
    // the cascade fix removed, two files over). The prescription speaks to the work rows; an
    // open warm-up only follows the reps or the hold it settled on, because insertWarmupRow
    // copied those from the work row before the policy had spoken. Its weight is re-ramped last.
    if (s.done) return s
    if (isWarmupRow(s)) {
      if (p.reps != null && s.r != null) return { ...s, r: p.reps }
      if (p.sec != null && s.sec != null) return { ...s, sec: p.sec }
      return s
    }
    if (isSideSet(s)) {
      const sides = Object.fromEntries(['L', 'R'].map(side => {
        const row = s.sides[side]
        return [side, row.done ? row : { ...prescribeWeight(row),
          ...(p.reps != null ? { r: p.reps / 2 } : {}),
        }]
      }))
      return syncSideAggregate({ ...s, sides })
    }
    const o = { ...prescribeWeight(s) }
    if (p.reps != null) o.r = p.reps
    if (p.sec != null) o.sec = p.sec
    return o
  })
  // A policy that decided on a set count gets to grow the list — bodyweight progression adds
  // a set where a barbell would have added a plate. Only ever upwards, and only by copying a
  // row that is already there: a session in progress must not lose a set it has logged.
  const workRows = out.filter(s => !isWarmupRow(s))
  if (p.sets > workRows.length) {
    // An all-warm-up entry has no work row to seed growth from - growing warm-up copies
    // would both invent work and never terminate the loop. Leave the entry untouched.
    if (!workRows.length) return rerampWarmups(out, step, floor, assisted)
    const seed = workRows[workRows.length - 1]
    while (out.filter(s => !isWarmupRow(s)).length < p.sets) {
      if (isSideSet(seed)) {
        const row = makeSideSet({ w: p.weight ?? seed.w, r: p.reps ?? seed.r })
        out.push(syncSideAggregate({ ...row, sides: { L: prescribeWeight(row.sides.L), R: prescribeWeight(row.sides.R) } }))
      } else out.push(prescribeWeight(freshSetSeed(seed)))
    }
  }
  // Triple progression's per-set aims, one per open work row in order (the rows grown above
  // included). A logged row keeps what it logged.
  if (Array.isArray(p.rowReps)) {
    let k = -1
    for (let i = 0; i < out.length; i++) {
      if (isWarmupRow(out[i])) continue
      k++
      const r = p.rowReps[k]
      if (out[i].done || !(r > 0)) continue
      out[i] = isSideSet(out[i])
        ? syncSideAggregate({ ...out[i], sides: Object.fromEntries(['L', 'R'].map(side => [side, out[i].sides[side].done ? out[i].sides[side] : { ...out[i].sides[side], r: r / 2 }])) })
        : { ...out[i], r }
    }
  }
  // Last, because the work rows now carry their final weight: the warm-up block ramps toward
  // what you are actually about to lift, not toward what you lifted last time.
  return rerampWarmups(out, step, floor, assisted)
}
