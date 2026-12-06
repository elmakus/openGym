import { isBackoff } from './backoff.js'
import { isPyramid, pyramidTargetAt } from './pyramid.js'
import { bodyLoadOf, bodyweightForAdp, recordedAdpBw } from './bw-load.js'
import { profileUnit } from './ex-unit.js'
import { usesBands, setBandsOf } from './bands.js'
import { entryAs, entryDbLoad, isBellEx } from './dumbbells.js'
import { exerciseOf, isAssisted, isBuiltinEx, isLoadedEq } from './exercises.js'
import { contextOf, entryContext, gymSplitView, isGymSplit, matchesContext } from './gym-split.js'
import { entriesForExercise, entryExcluded, entryRoutineId, isBw, isPerSide, repStep, sideReps, workoutAt } from './history.js'
import { isSideSet, isWarmupRow, modeForSet, setType } from './workout-model.js'
import { estimateRepsAtLoad } from './nuzzo.ts'
import type { Entry, SetRow, State, Workout } from '../types/model.ts'

type Side = 'L' | 'R'
const isSideKey = (k: string): k is Side => k === 'L' || k === 'R'
interface CatalogueEx { eq?: unknown; n?: unknown }

const DAY = 86400000
const cfgOf = (entry: Entry) => ({ ...entry.target, id: entry.id })
function shapeRow(row: SetRow, side: Side | null) {
  // syncSideAggregate mirrors either limb's intensifier. Keep an unattributed parent marker.
  if (side && row.sides?.[side] && (setType(row.sides.L) !== 'straight' || setType(row.sides.R) !== 'straight')) return row.sides[side]
  return row
}
const ordinaryRows = (entry: Entry, side: Side | null) => (entry.sets || []).filter(row =>
  !isWarmupRow(row) && setType(shapeRow(row, side)) === 'straight' && modeForSet(row, entry.target) === 'reps')

// Compare the sequence through this ordinary row; added later sets do not affect it.
function workShape(entry: Entry, ordinal: number, side: Side | null) {
  const rows = entry.sets || []
  const wanted = ordinaryRows(entry, side)[ordinal]
  const stop = wanted ? rows.indexOf(wanted) : -1
  const target = entry.target
  const pyramid = target && isPyramid(target) ? Array.from({ length: ordinal + 1 }, (_, i) => pyramidTargetAt(target.pyramid, i)) : null
  return [pyramid, ...rows.slice(0, stop + 1).filter(row => !isWarmupRow(row))
    .map(row => {
      const shape = shapeRow(row, side)
      return [modeForSet(row, entry.target), setType(shape), !!shape.cluster, isSideSet(row)]
    })]
}

export function curveFor(ex: CatalogueEx) {
  if (isBuiltinEx(ex) && ex.eq === 'barbell' && ex.n === 'barbell bench press') return 'bench'
  if (isBuiltinEx(ex) && (ex.eq === 'leverage machine' || ex.eq === 'sled machine') && typeof ex.n === 'string') {
    const name = ex.n.replace(/^(sled 45° leg press) \((?:side|back) pov\)$/, '$1')
    if (/\bleg press$/.test(name) && !/\b(?:one leg|single|alternate|assisted|calf|side)\b/.test(name)) return 'leg'
  }
  return 'general'
}

export function loadMode(entry: Entry, ex: CatalogueEx, value: SetRow) {
  const assisted = isAssisted(entry)
  const model = bodyLoadOf({ ...ex, assisted })
  if (assisted) return model?.share === 1 ? 'assisted' : null
  if (isBw(cfgOf(entry)) && (value.w == null || value.w === 0)) return 'bodyweight'
  if (model?.share === 1) return 'weighted-body'
  if (model || isBw(cfgOf(entry)) || ex.eq === 'weighted') return null
  return isLoadedEq(ex) || ex.eq === 'weight plate' ? 'external' : null
}

// The native workout clock advances start by the accumulated pause time.
export function forecastStart(workout: Workout): number {
  const paused = typeof workout.pausedMs === 'number' && Number.isFinite(workout.pausedMs) ? Math.max(0, workout.pausedMs) : 0
  return workoutAt(workout) - paused
}

// Reuse the native prior-only lookup; frozen ADP evidence (including unknown) wins.
export function priorBodyweight(S: State, workout: Workout): number | null {
  const bw = Object.hasOwn(workout, 'adpBw')
    ? recordedAdpBw(workout, profileUnit(S))
    : bodyweightForAdp(Number.isFinite(workout.start) ? { ...workout, start: forecastStart(workout) } : workout, S)
  return bw > 0 ? bw : null
}

function effectiveLoad(S: State, workout: Workout, value: SetRow, mode: string) {
  const w = value.w
  if (mode === 'bodyweight') return w == null || w === 0 ? 0 : null
  if (typeof w !== 'number' || !Number.isFinite(w) || w < 0) return null
  if (mode === 'external') return w > 0 ? w : null
  const bw = priorBodyweight(S, workout)
  if (bw === null) return null
  const load = mode === 'assisted' ? bw - w : bw + w
  return load > 0 ? load : null
}

function firstStamp(entry: Entry) {
  const plan = entry.planned
  if (!plan || typeof plan !== 'object' || !('first' in plan)) return undefined
  return typeof plan.first === 'boolean' ? plan.first : undefined
}

function occurrencePosition(S: State, w: Workout, entry: Entry, rid: string | null) {
  const first = firstStamp(entry)
  if (first === true) return 'first'
  const slots = S.routines?.find(r => r.id === rid)?.ex?.filter(slot => slot.id === entry.id)
  // Finish can omit either twin. A saved "later" (or missing stamp) cannot tell them apart.
  if (slots && slots.length > 1) return 'ambiguous'
  // A unique slot can be first on its own day and later after another routine.
  if (slots?.length === 1 && rid && w.routineIds && w.routineIds.indexOf(rid) > 0) return null
  return first === false ? 'later' : null
}

const hasBands = (S: unknown, entry: Entry, row: SetRow, value: SetRow) =>
  usesBands(S, entry.id, cfgOf(entry)) || setBandsOf(row).length > 0 || setBandsOf(value).length > 0

function currentForecastRow(S: State, entryIndex: number, rowIndex: number, side: Side | null) {
  const active = S?.active
  const entry = active?.entries?.[entryIndex]
  const row = entry?.sets?.[rowIndex]
  const ex = exerciseOf(entry?.id)
  if (!active || !entry || !row || !ex || entryExcluded(active, entry) || active.editingWorkoutId || active.backfill) return null
  const value = side ? row.sides?.[side] : row
  if (!value || value.done || isSideSet(row) !== !!side || hasBands(S, entry, row, value)) return null
  const ordinal = ordinaryRows(entry, side).indexOf(row)
  const mode = loadMode(entry, ex, value)
  const at = forecastStart(active)
  if (ordinal < 0 || !mode || !Number.isFinite(at)) return null
  // An open zero may be intended load, or just an empty assistance/added-weight field.
  if ((mode === 'assisted' || mode === 'weighted-body') && value.w === 0 &&
    (value.adpUnverified === true || (value.adpZero !== true && value.adpZeroIntent !== true))) return null
  const load = effectiveLoad(S, active, value, mode)
  if (load === null) return null

  const rid = entryRoutineId(active, entry)
  let peers = entriesForExercise(active, entry.id).filter((e: Entry) => entryRoutineId(active, e) === rid)
  const repeated = peers.length > 1
  if (repeated && rid != null) peers = peers.filter(firstStamp)
  if (peers.length !== 1 || peers[0] !== entry) return null
  return { active, entry, ex, value, ordinal, mode, at, load, rid, repeated }
}

// History selected the count at the tap. Only the current row and captured load matter on replay.
export function canReplayRepForecast(S: State, entryIndex: number, rowIndex: number, keys: (Side | 'set')[], load: number) {
  return Number.isFinite(load) && keys.length > 0 && keys.every(key =>
    currentForecastRow(S, entryIndex, rowIndex, key === 'set' ? null : key)?.value.w === load)
}

// Read-only estimate for one unfinished ordinary row, in the profile's stored weight unit.
// Callers keep the existing seed when the result is null.
export function estimatedRepsForRow(S: State, entryIndex: number, rowIndex: number, side: Side | null = null): number | null {
  const current = currentForecastRow(S, entryIndex, rowIndex, side)
  if (!current) return null
  const { active, entry, ex, ordinal, mode, at, load } = current
  const id = entry.id
  let rid = current.rid
  let selected = rid != null
  let position = occurrencePosition(S, active, entry, rid)
  if (position === 'ambiguous') return null
  const knownFirst = rid != null && position === 'first'
  const curve = curveFor(ex)
  const meaning = isBellEx(ex) ? entryDbLoad(entry) : 'as'
  const shape = JSON.stringify(workShape(entry, ordinal, side))
  const history: Workout[] = gymSplitView(S, id).workouts || []
  // gymSplitView preserves workout order but can remove entries carrying routine IDs.
  const sessions = history.map((w, i) => ({ w, original: S.workouts[i]! }))
    .filter(({ w }) => (active.id == null || w.id !== active.id) &&
      workoutAt(w) < at && workoutAt(w) >= at - 42 * DAY).sort((a, b) => workoutAt(b.w) - workoutAt(a.w))
  const estimates: (number | null)[] = []
  const here = isGymSplit(S, id) ? null : contextOf(S, id)
  let samplePlace = here
  for (const { w, original } of sessions) {
    let candidates = entriesForExercise(w, id).filter((e: Entry) => !selected || entryRoutineId(original, e) === rid)
    // Finish can omit the first twin. A repeat today still needs a first stamp on a lone saved entry.
    if (knownFirst && (current.repeated || candidates.length > 1)) candidates = candidates.filter(firstStamp)
    if (candidates.length !== 1) continue
    const old = candidates[0]
    if (entryExcluded(w, old)) continue
    const there = entryContext(w, old)
    if (here && (here.gym !== there.gym || ((here.brand || there.brand) && !matchesContext(there, here)))) continue
    const oldRid = entryRoutineId(original, old)
    const oldPosition = occurrencePosition(S, original, old, oldRid)
    if (oldPosition === 'ambiguous' || (position != null && oldPosition != null && position !== oldPosition)) continue
    const oldMeaning = entryDbLoad(old)
    if (oldMeaning !== meaning && (oldMeaning === 'as' || meaning === 'as')) continue
    if (isBackoff(entry.target) !== isBackoff(old.target) || shape !== JSON.stringify(workShape(old, ordinal, side))) continue
    const prior = ordinaryRows(entryAs(old, meaning), side)[ordinal]
    if (!prior || isSideSet(prior) !== !!side) continue
    const actual = side ? prior.sides?.[side] : prior
    if (!actual) continue
    // Native ADP proof (progression.js validLoad): an unverified log is never factual, and an ADP
    // zero without its explicit-edit stamp is a missing load, not a measured one. Legacy rows from
    // before ADP carry no plan and stay valid.
    const completedAt = Number.isFinite(actual.at) ? actual.at : prior.at
    if (actual.adpUnverified === true || (typeof completedAt === 'number' && completedAt > at) || (typeof w.end === 'number' && w.end > at)) continue
    if (actual.w === 0 && actual.adpZero !== true && old?.planned?.policy === 'adp') continue
    if (actual.done !== true || typeof actual.r !== 'number' || !Number.isFinite(actual.r) || actual.r <= 0 || hasBands({}, old, prior, actual) || loadMode(old, ex, actual) !== mode) continue
    const combined = !side && isPerSide(old.target)
    const reps = combined ? sideReps(actual.r) : actual.r
    if (combined && !Number.isInteger(reps)) continue
    const oldLoad = effectiveLoad(S, w, actual, mode)
    if (oldLoad === null) continue
    // Never pool distinct routine slots when the current workout has no known slot.
    if (!selected) { rid = oldRid; selected = true }
    position ??= oldPosition
    // A blank at this gym can match either machine on its own, but cannot connect the two.
    if (samplePlace && there.brand) {
      if (samplePlace.brand && !matchesContext(there, samplePlace)) return null
      samplePlace = there
    }
    const estimate = mode === 'bodyweight' ? reps + 2 : estimateRepsAtLoad(reps, oldLoad, load, curve)
    estimates.push(estimate)
    if (estimates.length === 3) break
  }
  const valid = estimates.filter((v): v is number => Number.isFinite(v)).sort((a, b) => a - b)
  const [low, middle, high] = valid
  if (low === undefined || middle === undefined) return null
  const median = high === undefined ? (low + middle) / 2 : middle
  // The inverse and forward interpolations can undershoot a half by 6.7e-15 reps.
  const count = Math.round(median + 32 * Number.EPSILON)
  return side ? count : count * repStep(entry.target)
}

// A widget has only one count and one load. Do not invent a split it cannot represent.
export function estimatedRepsForKeys(S: State, entryIndex: number, rowIndex: number, keys: (Side | 'set')[], load: number): number | null {
  const row = S?.active?.entries?.[entryIndex]?.sets?.[rowIndex]
  if (!row || !Number.isFinite(load)) return null
  if (keys.length === 1 && keys[0] === 'set' && row.w === load)
    return estimatedRepsForRow(S, entryIndex, rowIndex)
  if (!isSideSet(row) || !keys.length || keys.some(k => !isSideKey(k) || row.sides?.[k]?.w !== load)) return null
  const counts = keys.map(k => estimatedRepsForRow(S, entryIndex, rowIndex, isSideKey(k) ? k : null))
  if (counts.some(v => v == null || !Number.isInteger(v) || v <= 0)) return null
  if (keys.length === 1) return counts[0] ?? null
  const a = counts[0], b = counts[1]
  if (typeof a !== 'number' || typeof b !== 'number') return null
  const total = a + b
  return keys.length === 2 && keys[0] === 'L' && keys[1] === 'R' && Math.ceil(total / 2) === a && Math.floor(total / 2) === b ? total : null
}
