import { isBackoff } from './backoff.js'
import { isPyramid } from './pyramid.js'
import { bodyLoadOf, bodyweightForAdp, recordedAdpBw } from './bw-load.js'
import { profileUnit } from './ex-unit.js'
import { usesBands, setBandsOf } from './bands.js'
import { dbLoadFor, entryAs, entryDbLoad, isBellEx } from './dumbbells.js'
import { canonicalExId, exerciseOf, isAssisted, isBuiltinEx, isLoadedEq } from './exercises.js'
import { adpOverridden, entryExcluded, isBw, isPerSide, repStep, sideReps, workoutAt } from './history.js'
import { isSideSet, isWarmupRow, modeForSet, adpStructuralFirst } from './workout-model.js'
import { estimateRepsAtLoad, nuzzoFraction } from './nuzzo.ts'
import type { Entry, RoutineSlot, SetRow, State, Workout } from '../types/model.ts'

type Side = 'L' | 'R'
const isSideKey = (k: string): k is Side => k === 'L' || k === 'R'
interface CatalogueEx { eq?: unknown; n?: unknown }
type Exposure = Partial<Pick<Workout, 'id' | 'd' | 'start' | 'pausedMs' | 'bw' | 'adpBw'>>

const DAY = 86400000
const cfgOf = (entry: Entry) => ({ ...entry.target, id: entry.id })
// Only align ordinary work sets. An unchecked row still owns its position.
function ordinaryRows(entry: Entry) {
  const target = entry.target
  if (isPyramid(target) || isBackoff(target) || target?.intensifier) return []
  const rows = (entry.sets || []).filter(row => !isWarmupRow(row))
  const straight = (row: SetRow) => row && (row.type ?? 'straight') === 'straight' && !row.cluster &&
    !row.drops?.length && !row.clusters?.length && modeForSet(row, target) === 'reps'
  for (const row of rows) {
    if (!straight(row)) return []
    if (row.sides && (!isSideSet(row) || !straight(row.sides.L) || !straight(row.sides.R))) return []
  }
  return rows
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
export function forecastStart(workout: Exposure): number {
  const paused = typeof workout.pausedMs === 'number' && Number.isFinite(workout.pausedMs) ? Math.max(0, workout.pausedMs) : 0
  return workoutAt(workout) - paused
}

// Reuse the native prior-only lookup; frozen ADP evidence (including unknown) wins.
export function priorBodyweight(S: State, workout: Exposure): number | null {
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

function uniqueEntry(workout: Workout, id: string) {
  const matches = workout.entries?.filter(e => canonicalExId(e?.id) === id)
  return matches?.length === 1 ? matches[0] : undefined
}

const hasBands = (S: unknown, entry: Entry, row: SetRow, value: SetRow) =>
  usesBands(S, entry.id, cfgOf(entry)) || setBandsOf(row).length > 0 || setBandsOf(value).length > 0

function currentForecastRow(S: State, entryIndex: number, rowIndex: number, side: Side | null) {
  const active = S?.active
  const entry = active?.entries?.[entryIndex]
  const row = entry?.sets?.[rowIndex]
  const ex = exerciseOf(entry?.id)
  if (!active || !entry || !row || !ex?.id || entryExcluded(active, entry) || active.editingWorkoutId || active.backfill) return null
  if (uniqueEntry(active, canonicalExId(entry.id)) !== entry) return null
  const value = side ? row.sides?.[side] : row
  if (!value || value.done || isSideSet(row) !== !!side || hasBands(S, entry, row, value)) return null
  const ordinal = ordinaryRows(entry).indexOf(row)
  const mode = loadMode(entry, ex, value)
  const at = forecastStart(active)
  if (ordinal < 0 || !mode || !Number.isFinite(at)) return null
  // An open zero may be intended load, or just an empty assistance/added-weight field.
  if ((mode === 'assisted' || mode === 'weighted-body') && value.w === 0 &&
    (value.adpUnverified === true || (value.adpZero !== true && value.adpZeroIntent !== true))) return null
  const load = effectiveLoad(S, active, value, mode)
  const meaning = entryDbLoad(entry)
  if (load === null || (meaning !== 'as' && !isBellEx(ex))) return null
  return { active, entry, ex, id: canonicalExId(entry.id), value, ordinal, mode, at, load, meaning }
}

// History selected the count at the tap. Only the current row and captured load matter on replay.
export function canReplayRepForecast(S: State, entryIndex: number, rowIndex: number, keys: (Side | 'set')[], load: number) {
  return Number.isFinite(load) && keys.length > 0 && keys.every(key =>
    currentForecastRow(S, entryIndex, rowIndex, key === 'set' ? null : key)?.value.w === load)
}

interface ForecastHistory {
  active: Exposure
  ex: CatalogueEx
  id: string
  ordinal: number
  mode: string
  at: number
  meaning: string
}

function observations(S: State, { active, ex, id, ordinal, mode, at, meaning }: ForecastHistory,
  side: Side | 'pair' | null, forOpening = false) {
  const sessions = (S.workouts || []).filter(w => (active.id == null || w.id !== active.id) &&
    workoutAt(w) < at && workoutAt(w) >= at - 42 * DAY).sort((a, b) => workoutAt(b) - workoutAt(a))
  const out: { reps: number; load: number }[] = []
  for (const w of sessions) {
    const old = uniqueEntry(w, id)
    if (!old || entryExcluded(w, old)) continue
    if (forOpening && adpOverridden(old)) continue
    const oldMeaning = entryDbLoad(old)
    if (oldMeaning !== meaning && (oldMeaning === 'as' || meaning === 'as')) continue
    const rows = ordinaryRows(entryAs(old, meaning))
    const prior = forOpening && Object.hasOwn(old, 'adpFirstSid')
      ? adpStructuralFirst({ ...old, sets: rows })
      : (forOpening && rows.find(row => row.adpAnchor === true && row.done === true)) || rows[ordinal]
    if (!prior || isSideSet(prior) !== !!side) continue
    if (typeof w.end === 'number' && w.end > at) continue
    const sides = prior.sides
    const values = side === 'pair' ? [sides?.L, sides?.R] : [side ? sides?.[side] : prior]
    const actual = values[0]
    if (!actual || (side === 'pair' && sides?.L.w !== sides?.R.w)) continue
    const valid = values.every((value): value is SetRow & { r: number } => {
      if (!value || value.done !== true || value.adpUnverified === true || typeof value.r !== 'number' ||
        !Number.isFinite(value.r) || value.r <= 0 || hasBands({}, old, prior, value) || loadMode(old, ex, value) !== mode) return false
      const completedAt = Number.isFinite(value.at) ? value.at : prior.at
      if (typeof completedAt === 'number' && completedAt > at) return false
      // Legacy reveal estimates tolerate unmarked zero; an opening load needs proof.
      return value.w !== 0 || value.adpZero === true || (!forOpening && old.planned?.policy !== 'adp')
    })
    if (!valid) continue
    const combined = !side && isPerSide(old.target)
    if (combined && forOpening) continue
    const reps = combined ? sideReps(actual.r) : Math.min(...values.map(value => value.r))
    if (combined && !Number.isInteger(reps)) continue
    const load = effectiveLoad(S, w, actual, mode)
    if (load === null) continue
    out.push({ reps, load })
    if (out.length === 3) break
  }
  return out
}

function forecastMedian(estimates: (number | null)[]) {
  const [low, middle, high] = estimates.filter((v): v is number => Number.isFinite(v)).sort((a, b) => a - b)
  if (low === undefined || middle === undefined) return null
  return high === undefined ? (low + middle) / 2 : middle
}

// Read-only estimate for one unfinished ordinary row, in the profile's stored weight unit.
// Callers keep the existing seed when the result is null.
export function estimatedRepsForRow(S: State, entryIndex: number, rowIndex: number, side: Side | null = null): number | null {
  const current = currentForecastRow(S, entryIndex, rowIndex, side)
  if (!current) return null
  const { entry, ex, mode, load } = current
  const curve = curveFor(ex)
  const capacity = forecastMedian(observations(S, current, side).map(old =>
    mode === 'bodyweight' ? old.reps + 2 : estimateRepsAtLoad(old.reps, old.load, load, curve)))
  if (capacity === null || capacity <= 2) return null
  // The inverse and forward interpolations can undershoot a half by 6.7e-15 reps.
  const count = Math.round(capacity - 2 + 32 * Number.EPSILON)
  return count > 0 ? count * (side ? 1 : repStep(entry.target)) : null
}

/** Unrounded opening load for the first ordinary set, in the unit the plan is being built in. */
export function estimatedOpeningLoad(S: State, target: RoutineSlot, targetReps: number): number | null {
  const active = S.active ?? { start: Date.now() }
  const at = forecastStart(active)
  const id = canonicalExId(target.id)
  const ex = exerciseOf(id)
  if (!ex || !Number.isFinite(at)) return null
  const meaning = dbLoadFor(S, target)
  if (meaning !== 'as' && !isBellEx(ex)) return null
  const mode = loadMode({ id: target.id, target, sets: [] }, ex, {})
  if (!mode || mode === 'bodyweight') return null
  const bw = mode === 'external' ? null : priorBodyweight(S, active)
  if (mode !== 'external' && bw === null) return null
  const curve = curveFor(ex)
  const fraction = nuzzoFraction(targetReps + 2, curve)
  if (fraction === null) return null
  const load = forecastMedian(observations(S, { active, ex, id, ordinal: 0, mode, at, meaning }, isPerSide(target) ? 'pair' : null, true)
    .map(old => {
      const previous = nuzzoFraction(old.reps + 2, curve)
      return previous === null ? null : old.load * (fraction / previous)
    }))
  if (load === null || !Number.isFinite(load) || load <= 0) return null
  return bw === null ? load : mode === 'assisted' ? bw - load : load - bw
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
