// Which optional control groups the workout screen shows besides the sets themselves
// (Settings → During a workout → Workout controls). The lean default keeps the sets and one
// "more" button per exercise; each flag brings one of the old always-visible groups back.
// Lives in its own module so views can read it without the store — the store's DEF only
// references it.
import { isWarmupRow, isRestPauseSet } from './workout-model.js'

export const WC_DEFAULT = Object.freeze({
  hideSuggestedReps: false, // start work-set rep fields empty in the workout view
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

// The prescription stays on the row until the phone actually logs a value. A rest-pause
// or cluster row's reps are a total across its bursts, not an independent suggested count.
export function hidesSuggestedReps(S, row, side) {
  const value = side ? row?.sides?.[side] : row
  return !!(S?.wc?.hideSuggestedReps && !S.active?.editingWorkoutId && !S.active?.backfill
    && value && !value.done && !isWarmupRow(row) && !isRestPauseSet(value)
    && !row.repEntered?.[side || 'set'])
}

export function withEnteredReps(row, side) {
  return { ...row, repEntered: { ...row.repEntered, [side || 'set']: true } }
}
