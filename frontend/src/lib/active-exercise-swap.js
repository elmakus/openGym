import { isPerSide, modeOf, pickedExerciseConfig, setsFromRows, supersetUnits, unitOf } from './history.js'
import { deferActiveAdpEntry, hasCompletedWork, isWarmupRow, modeForEntry } from './workout-model.js'
import { structureLocked } from './workout-controls.js'
import { PERSONAL_BUILD } from './personal-build.ts'
import { plannedConfigOf } from './session-start.js'

function hasLoggedSet(entry) {
  return Array.isArray(entry?.sets) && entry.sets.some(hasCompletedWork)
}

export function canSwapActiveExercise(active, index) {
  const entry = active?.entries?.[index]
  return !!entry && (!structureLocked(active) || (PERSONAL_BUILD && !entry.sets.some(row => hasCompletedWork(row) || row.planSec != null)))
}

// Keep the slot's prescription dimensions, but seed the new exercise in its own mode,
// load and side semantics. A paired rep target must divide evenly at both ends.
export function liveReplacementConfig(current, id, state) {
  const seed = pickedExerciseConfig(id, undefined, state)
  const mode = modeOf({ ...seed, id })
  if (mode !== modeForEntry(current, modeOf({ ...current.target, id: current.id }))) return null
  const slot = plannedConfigOf(current)
  const work = current.sets.filter(row => !isWarmupRow(row))
  const sets = slot.sets ?? (setsFromRows({ ...slot, mode, side: slot.side || work.some(row => row.side) }, work.length) || seed.sets)
  const cfg = { ...seed, sets }
  if (mode === 'reps') {
    if (current.planned?.policy != null) cfg.prog = current.planned.policy
    cfg.reps = slot.reps ?? seed.reps
    if (slot.repsMin != null) cfg.repsMin = slot.repsMin
    if (slot.setsMax != null) cfg.setsMax = slot.setsMax
    if (isPerSide(seed) && (cfg.reps % 2 || (cfg.repsMin ?? 0) % 2)) return null
  } else if (mode === 'time') cfg.sec = slot.sec ?? seed.sec
  else if (mode === 'distance') cfg.m = current.planned?.m ?? slot.m ?? seed.m
  else cfg.min = slot.min ?? seed.min
  const { restSec, restOff, sgName, sgRest, sgCircuit } = slot
  if (restSec != null) cfg.restSec = restSec
  if (restOff) cfg.restOff = restOff
  return current.sg ? { ...cfg, sg: current.sg, sgName, sgRest, sgCircuit } : cfg
}

/**
 * Swap one exact active-workout occurrence.
 *
 * Unlogged occurrences are replaced in place. Logged results are never relabelled: after explicit
 * confirmation, the replacement is inserted beside the original. A logged group member also
 * requires an explicit choice to keep the replacement in the group or detach it after the group.
 */
export function swapActiveExercise(active, index, replacement, {
  loggedConfirmed = false,
  groupDisposition,
  profileUnit
} = {}) {
  if (!active || !Array.isArray(active.entries) || !replacement || index < 0 || index >= active.entries.length) return null

  const current = active.entries[index]
  if (!hasLoggedSet(current)) {
    deferActiveAdpEntry(active, current, profileUnit)
    const metadata = Object.fromEntries(Object.entries(current).filter(([key]) => (
      !['id', 'target', 'plan', 'planned', 'carried', 'sets', 'sg', 'adpFirstSid'].includes(key)
    )))
    active.entries[index] = { ...metadata, ...replacement, ...(current.sg ? { sg: current.sg } : {}) }
    active.cur = index
    return { inserted: false, index }
  }

  if (!loggedConfirmed) return { needsConfirmation: true, grouped: !!current.sg, index }
  if (current.sg && !['keep', 'detach'].includes(groupDisposition)) {
    return { needsConfirmation: true, grouped: true, index }
  }

  const unit = unitOf(supersetUnits(active.entries), index)
  const keepGroup = current.sg && groupDisposition === 'keep'
  const insertAt = keepGroup ? index + 1 : (unit.length > 1 ? unit.at(-1) + 1 : index + 1)
  active.entries.splice(insertAt, 0, {
    ...replacement,
    // A swap does not change which routine the slot belongs to — carry its `rid` the same
    // way `sg` is carried, so a combined session's WorkoutDetail groups stay contiguous.
    ...(current.rid ? { rid: current.rid } : {}),
    ...(keepGroup ? { sg: current.sg } : {})
  })
  active.cur = insertAt
  return { inserted: true, index: insertAt }
}
