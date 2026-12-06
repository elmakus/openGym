import { isBackoff } from './backoff.js'
import { isPyramid, pyramidTargetAt } from './pyramid.js'
import { bodyLoadOf, bodyweightForAdp, recordedAdpBw } from './bw-load.js'
import { profileUnit } from './ex-unit.js'
import { usesBands, setBandsOf } from './bands.js'
import { entryAs, entryDbLoad, isBellEx } from './dumbbells.js'
import { exerciseOf, isAssisted, isBuiltinEx, isLoadedEq } from './exercises.js'
import { contextOf, entryContext, gymSplitView, isGymSplit, matchesContext } from './gym-split.js'
import { entriesForExercise, entryExcluded, entryRoutineId, isBw, workoutAt } from './history.js'
import { isDropSet, isRestPauseSet, isSideSet, isWarmupRow, modeForSet, setType } from './workout-model.js'
import { estimateRepsAtLoad } from './nuzzo.ts'
import type { Entry, SetRow, State, Workout } from '../types/model.ts'

type Side = 'L' | 'R'
const isSideKey = (k: string): k is Side => k === 'L' || k === 'R'
interface CatalogueEx { eq?: unknown; n?: unknown }

const DAY = 86400000
const cfgOf = (entry: Entry) => ({ ...entry.target, id: entry.id })
const ordinaryRows = (entry: Entry) => (entry.sets || []).filter(row =>
  !isWarmupRow(row) && !isDropSet(row) && !isRestPauseSet(row) && modeForSet(row, entry.target) === 'reps')

// Compare the sequence through this ordinary row; added later sets do not affect it.
function workShape(entry: Entry, ordinal: number) {
  const rows = entry.sets || []
  const wanted = ordinaryRows(entry)[ordinal]
  const stop = wanted ? rows.indexOf(wanted) : -1
  const target = entry.target
  const pyramid = target && isPyramid(target) ? Array.from({ length: ordinal + 1 }, (_, i) => pyramidTargetAt(target.pyramid, i)) : null
  return [pyramid, ...rows.slice(0, stop + 1).filter(row => !isWarmupRow(row))
    .map(row => [modeForSet(row, entry.target), setType(row), !!row.cluster, isSideSet(row)])]
}

function curveFor(ex: CatalogueEx) {
  if (isBuiltinEx(ex) && ex.eq === 'barbell' && ex.n === 'barbell bench press') return 'bench'
  if (isBuiltinEx(ex) && (ex.eq === 'leverage machine' || ex.eq === 'sled machine') && typeof ex.n === 'string' && /\bleg press$/.test(ex.n)
    && !/\b(?:one leg|single|alternate|assisted|calf|side)\b/.test(ex.n)) return 'leg'
  return 'general'
}

function loadMode(entry: Entry, ex: CatalogueEx, value: SetRow) {
  const assisted = isAssisted(entry)
  const model = bodyLoadOf({ ...ex, assisted })
  if (assisted) return model?.share === 1 ? 'assisted' : null
  if (isBw(cfgOf(entry)) && (value.w == null || value.w === 0)) return 'bodyweight'
  if (model?.share === 1) return 'weighted-body'
  if (model || isBw(cfgOf(entry)) || ex.eq === 'weighted') return null
  return isLoadedEq(ex) || ex.eq === 'weight plate' ? 'external' : null
}

// The native workout clock advances start by the accumulated pause time.
function forecastStart(workout: Workout): number {
  const paused = typeof workout.pausedMs === 'number' && Number.isFinite(workout.pausedMs) ? Math.max(0, workout.pausedMs) : 0
  return workoutAt(workout) - paused
}

// Reuse the native prior-only lookup; frozen ADP evidence (including unknown) wins.
function priorBodyweight(S: State, workout: Workout): number | null {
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

function comparablePlace(S: State, w: Workout, e: Entry, id: string) {
  if (isGymSplit(S, id)) return true // already filtered by the native gymSplitView
  const here = contextOf(S, id)
  const there = entryContext(w, e)
  return here.gym === there.gym && (matchesContext(there, here) || (!here.brand && !there.brand))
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
  if (side && (isDropSet(value) || isRestPauseSet(value))) return null
  const ordinal = ordinaryRows(entry).indexOf(row)
  const mode = loadMode(entry, ex, value)
  const at = forecastStart(active)
  if (ordinal < 0 || !mode || !Number.isFinite(at)) return null
  // An open zero may be intended load, or just an empty assistance/added-weight field.
  if ((mode === 'assisted' || mode === 'weighted-body') && value.w === 0 &&
    (value.adpUnverified === true || (value.adpZero !== true && value.adpZeroIntent !== true))) return null
  const load = effectiveLoad(S, active, value, mode)
  if (load === null) return null

  const rid = entryRoutineId(active, entry)
  if (entriesForExercise(active, entry.id).filter((e: Entry) => entryRoutineId(active, e) === rid).length !== 1) return null
  return { active, entry, ex, value, ordinal, mode, at, load, rid }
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
  const curve = curveFor(ex)
  const meaning = isBellEx(ex) ? entryDbLoad(entry) : 'as'
  const shape = JSON.stringify(workShape(entry, ordinal))
  const history: Workout[] = gymSplitView(S, id).workouts || []
  // gymSplitView preserves workout order but can remove entries carrying routine IDs.
  const sessions = history.map((w, i) => ({ w, original: S.workouts[i] }))
    .filter(({ w }) => (active.id == null || w.id !== active.id) &&
      workoutAt(w) < at && workoutAt(w) >= at - 42 * DAY).sort((a, b) => workoutAt(b.w) - workoutAt(a.w))
  const estimates: (number | null)[] = []
  for (const { w, original } of sessions) {
    const candidates = entriesForExercise(w, id).filter((e: Entry) => !selected || entryRoutineId(original, e) === rid)
    if (candidates.length !== 1) continue
    const old = candidates[0]
    if (entryExcluded(w, old) || !comparablePlace(S, w, old, id)) continue
    const oldMeaning = entryDbLoad(old)
    if (oldMeaning !== meaning && (oldMeaning === 'as' || meaning === 'as')) continue
    if (isBackoff(entry.target) !== isBackoff(old.target) || shape !== JSON.stringify(workShape(old, ordinal))) continue
    const prior = ordinaryRows(entryAs(old, meaning))[ordinal]
    if (!prior || isSideSet(prior) !== !!side) continue
    const actual = side ? prior.sides?.[side] : prior
    if (!actual) continue
    if (side && (isDropSet(actual) || isRestPauseSet(actual))) continue
    // Native ADP proof (progression.js validLoad): an unverified log is never factual, and an ADP
    // zero without its explicit-edit stamp is a missing load, not a measured one. Legacy rows from
    // before ADP carry no plan and stay valid.
    const completedAt = Number.isFinite(actual.at) ? actual.at : prior.at
    if (actual.adpUnverified === true || (typeof completedAt === 'number' && completedAt > at) || (typeof w.end === 'number' && w.end > at)) continue
    if (actual.w === 0 && actual.adpZero !== true && old?.planned?.policy === 'adp') continue
    if (actual.done !== true || typeof actual.r !== 'number' || !Number.isFinite(actual.r) || actual.r <= 0 || hasBands({}, old, prior, actual) || loadMode(old, ex, actual) !== mode) continue
    const oldLoad = effectiveLoad(S, w, actual, mode)
    if (oldLoad === null) continue
    // Never pool distinct routine slots when the current workout has no known slot.
    if (!selected) { rid = entryRoutineId(original, old); selected = true }
    const estimate = mode === 'bodyweight' ? actual.r + 2 : estimateRepsAtLoad(actual.r, oldLoad, load, curve)
    estimates.push(estimate)
    if (estimates.length === 3) break
  }
  const valid = estimates.filter((v): v is number => Number.isFinite(v)).sort((a, b) => a - b)
  if (valid.length < 2) return null
  const middle = Math.floor(valid.length / 2)
  const mid = valid[middle]
  if (mid === undefined) return null
  if (valid.length % 2) return Math.round(mid)
  const prev = valid[middle - 1]
  if (prev === undefined) return null
  return Math.round((prev + mid) / 2)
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
