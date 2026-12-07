// Which optional control groups the workout screen shows besides the sets themselves
// (Settings → During a workout → Workout controls). The lean default keeps the sets and one
// "more" button per exercise; each flag brings one of the old always-visible groups back.
// Lives in its own module so views can read it without the store — the store's DEF only
// references it.
import { isWarmupRow, isRestPauseSet, isSideSet, setSideField, uniqueRowBySid } from './workout-model.js'
import { numberInputValue } from './number-input.js'

export const WC_DEFAULT = Object.freeze({
  hideSuggestedReps: false,
  steppers: true,         // +/- buttons on every weight/reps/effort field
  setShortcuts: false,    // "+ Drop" / "+ Burst" chips on every set and the warm-up/remove/add row
  pairButtons: false,     // "Make superset with previous/next" in the exercise header
  exerciseButtons: false, // Move up/down, Swap, Remove exercise below the exercise
  exerciseChips: true,    // the numbered chip per exercise at the top of the workout (#323); one row
                          // of fixed height that replaces the "Exercise 2 / 5" line in Cards and Focus
  muscleMap: true,        // the tiny body in the workout header that fills in as sets are ticked (#670);
                          // no taller than the header's buttons, so it costs no height
  swipeSets: true,        // swipe actions: a set row (start deletes with Undo, end copies) and, despite the
                          // name, Plan's routines, loop and routine exercises too (Settings: "Swipe actions")
})

export function workoutControls(S) {
  return { ...WC_DEFAULT, ...((S && S.wc) || {}) }
}

// null: no lock control. Older planned sessions have only their routine identity.
export function structureLocked(active) {
  if (!active || active.editingWorkoutId || active.backfill || active.tour || active.structureUnlocked === null) return null
  if (typeof active.structureUnlocked === 'boolean') return !active.structureUnlocked
  return (active.routineIds?.length ?? active.routineId) ? true : null
}

export function sameWorkoutSession(opened, live) {
  if (!opened || !live) return false
  if (opened === live) return true
  // The editor of an old record may have only its native editing key.
  return !!(opened.id || opened.editingWorkoutId) && opened.id === live.id && opened.editingWorkoutId === live.editingWorkoutId
    && !!opened.backfill === !!live.backfill && !!opened.tour === !!live.tour
}

// A menu/confirmation holds the workout it was opened for. A cloned duplicate with
// no occurrence or row identity cannot safely be distinguished from its neighbour.
export function sameWorkoutTarget(opened, live, idx, i) {
  if (!sameWorkoutSession(opened, live)) return false
  if (idx == null) return true
  const before = opened.entries?.[idx], now = live.entries?.[idx]
  if (!before || !now || before.id !== now.id || before.rid !== now.rid || before.sg !== now.sg
    || before.occurrenceId !== now.occurrenceId) return false
  if (i != null && (!now.sets?.[i] || !before.sets?.[i])) return false
  if (before === now) return true
  const sid = i == null ? before.sets?.[0]?.sid : before.sets[i].sid
  // A missing or repeated SID in the displayed plan cannot identify a later occurrence at this index.
  if (structureLocked(opened) != null && uniqueRowBySid(opened, sid, before.id)?.[0] !== idx) return false
  if (sid != null) {
    const hit = uniqueRowBySid(live, sid, before.id)
    return hit?.[0] === idx && (i == null || hit[1] === i)
  }
  if (i != null) return false
  return !!before.occurrenceId || (opened.entries.filter(e => e.id === before.id).length === 1
    && live.entries.filter(e => e.id === before.id).length === 1)
}

// The browser may not have delivered the other tab's storage event yet.
export function currentWorkout(getState) {
  const state = getState()
  if (state?.ready === false) return null
  state?.syncFromSaved?.()
  return getState()?.S?.active
}

export function canEditStructure(getState, opened, idx, i) {
  const live = currentWorkout(getState)
  return !structureLocked(live) && sameWorkoutTarget(opened, live, idx, i)
}

// A rest-pause or cluster row's reps are a total across its bursts, not a suggestion.
export function hasSuggestedReps(row, side) {
  const value = side ? row?.sides?.[side] : row
  return !!(value && !value.done && !isWarmupRow(row) && !isRestPauseSet(value)
    && !row.repEntered?.[side || 'set'])
}

// The live controls still capture the selected limbs when a deload makes their counts visible.
export function hideSuggestedRepsEnabled(S) {
  return !!S?.wc?.hideSuggestedReps && !S.active?.editingWorkoutId && !S.active?.backfill
}

export function hideSuggestedRepsFor(S, entry) {
  return hideSuggestedRepsEnabled(S) && entry.plan?.kind !== 'deloadweek'
}

export function hidesSuggestedReps(S, entry, row, side) {
  return hideSuggestedRepsFor(S, entry) && hasSuggestedReps(row, side)
}

// Keep actual entries distinct even if hiding is enabled later in the session.
export function tracksRepEntry(S) {
  return !!S?.active && !S.active.editingWorkoutId && !S.active.backfill
}

export function blankRepKeys(S, entry, row) {
  if (!hideSuggestedRepsFor(S, entry)) return []
  return (isSideSet(row) ? ['L', 'R'] : ['set'])
    .filter(key => hasSuggestedReps(row, key === 'set' ? null : key))
}

export function withEnteredReps(row, side) {
  return { ...row, repEntered: { ...row.repEntered, [side || 'set']: true } }
}

// Typing over a completed blank (even with the same zero) makes it an actual entry.
export function canEnterReps(S, row, side) {
  return tracksRepEntry(S) && (hasSuggestedReps(row, side) || row?.repEntered?.[side || 'set']?.beforeBlank != null)
}

export function withUndoneReps(row, side, hide) {
  const key = side || 'set'
  const seed = row.repEntered?.[key]?.beforeBlank
  if (!hide || seed == null) return withEnteredReps(row, side)
  const next = side ? setSideField(row, side, 'r', seed) : { ...row, r: seed }
  const { [key]: _, ...entered } = row.repEntered
  if (Object.keys(entered).length) next.repEntered = entered
  else delete next.repEntered
  return next
}

// A queued blank tick must not erase reps entered on another surface in the meantime.
export function withBlankReps(row, keys) {
  if (!Array.isArray(keys)) return row
  for (const key of keys) {
    const side = key === 'set' && !isSideSet(row) ? null : key === 'L' || key === 'R' ? key : undefined
    if (side === undefined || !hasSuggestedReps(row, side)) continue
    const r = numberInputValue('')
    // A blank tick and a typed zero log the same number; only the blank has a seed to restore.
    const beforeBlank = (side ? row.sides[side].r : row.r) ?? 0
    row = side ? setSideField(row, side, 'r', r) : { ...row, r }
    row.repEntered = { ...row.repEntered, [key]: { beforeBlank } }
  }
  return row
}
