import { isBackoff } from './backoff.js'
import { isPyramid } from './pyramid.js'
import { bodyLoadOf, bodyweightForAdp, recordedAdpBw } from './bw-load.js'
import { profileUnit } from './ex-unit.js'
import { usesBands, setBandsOf } from './bands.js'
import { entryAs, entryDbLoad, isBellEx } from './dumbbells.js'
import { exerciseOf, isAssisted, isBuiltinEx, isLoadedEq } from './exercises.js'
import { entryExcluded, isBw, isPerSide, repStep, sideReps, workoutAt } from './history.js'
import { isSideSet, isWarmupRow, modeForSet } from './workout-model.js'
import { estimateRepsAtLoad } from './nuzzo.ts'
import type { Entry, SetRow, State, Workout } from '../types/model.ts'

type Side = 'L' | 'R'
const isSideKey = (k: string): k is Side => k === 'L' || k === 'R'
interface CatalogueEx { eq?: unknown; n?: unknown }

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

function uniqueEntry(workout: Workout, id: string) {
  const matches = workout.entries?.filter(e => exerciseOf(e?.id)?.id === id)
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
  if (uniqueEntry(active, ex.id) !== entry) return null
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
  return { active, entry, ex, value, ordinal, mode, at, load, meaning }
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
  const { active, entry, ex, ordinal, mode, at, load, meaning } = current
  const curve = curveFor(ex)
  const sessions = (S.workouts || []).filter(w => (active.id == null || w.id !== active.id) &&
    workoutAt(w) < at && workoutAt(w) >= at - 42 * DAY).sort((a, b) => workoutAt(b) - workoutAt(a))
  const estimates: (number | null)[] = []
  for (const w of sessions) {
    const old = uniqueEntry(w, ex.id)
    if (!old || entryExcluded(w, old)) continue
    const oldMeaning = entryDbLoad(old)
    if (oldMeaning !== meaning && (oldMeaning === 'as' || meaning === 'as')) continue
    const prior = ordinaryRows(entryAs(old, meaning))[ordinal]
    if (!prior || isSideSet(prior) !== !!side) continue
    const actual = side ? prior.sides?.[side] : prior
    if (!actual) continue
    // Native ADP proof (progression.js validLoad): an unverified log is never factual, and an ADP
    // zero without its explicit-edit stamp is a missing load, not a measured one. Legacy rows from
    // before ADP carry no plan and stay valid.
    const completedAt = Number.isFinite(actual.at) ? actual.at : prior.at
    if (actual.adpUnverified === true || (typeof completedAt === 'number' && completedAt > at) || (typeof w.end === 'number' && w.end > at)) continue
    if (actual.w === 0 && actual.adpZero !== true && old.planned?.policy === 'adp') continue
    if (actual.done !== true || typeof actual.r !== 'number' || !Number.isFinite(actual.r) || actual.r <= 0 || hasBands({}, old, prior, actual) || loadMode(old, ex, actual) !== mode) continue
    const combined = !side && isPerSide(old.target)
    const reps = combined ? sideReps(actual.r) : actual.r
    if (combined && !Number.isInteger(reps)) continue
    const oldLoad = effectiveLoad(S, w, actual, mode)
    if (oldLoad === null) continue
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
