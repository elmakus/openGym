// Which optional control groups the workout screen shows besides the sets themselves
// (Settings → During a workout → Workout controls). The lean default keeps the sets and one
// "more" button per exercise; each flag brings one of the old always-visible groups back.
// Lives in its own module so views can read it without the store — the store's DEF only
// references it.
import { isWarmupRow, isRestPauseSet, isSideSet, setSideField, uniqueRowBySid, isLiveSession, isSetDone, setType, modeForSet, WEIGHT_ORIGIN_MANUAL, stampAdpZero, syncSideAggregate, markWarmupEdited } from './workout-model.js'
import { modeOf, setSpanAt, sharedWeightPair, cascadeWeight, liveReramp, barFloor } from './history.js'
import { cleanCircuit } from './circuit.js'
import { PERSONAL_BUILD } from './personal-build.ts'
import { exView, inEntryUnit } from './ex-unit.js'
import { dropGrid } from './plates.js'
import { assistanceWeights } from './dumbbells.js'
import { adpOpeningLimit } from './progression.js'
import { isAssisted } from './exercises.js'
import { isBackoff } from './backoff.js'
import { isPyramid } from './pyramid.js'
import { setBandsOf } from './bands.js'
import { t } from './i18n.js'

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

// Restored live workouts stay locked regardless of the old unlock field.
export function structureLocked(active) {
  if (PERSONAL_BUILD) return isLiveSession(active) && !active.tour ? true : null
  if (!active || active.editingWorkoutId || active.backfill || active.tour || active.structureUnlocked === null) return null
  if (typeof active.structureUnlocked === 'boolean') return !active.structureUnlocked
  return (active.routineIds?.length ?? active.routineId) ? true : null
}

export function liveWeightPair(active, idx, i) {
  const entry = active?.entries?.[idx]
  return PERSONAL_BUILD && structureLocked(active) && entry && !cleanCircuit(entry.target?.sgCircuit)
    ? sharedWeightPair(entry.sets, i) : null
}

export function setWeightLocked(active, idx, i) {
  return liveWeightPair(active, idx, i)?.some(limb => limb.done === true) ?? false
}

// Keep the existing ramp in the exercise's unit, like the working weight that drives it.
export function rerampOpen(s, e, i, shared = false) {
  if (i <= 0 || e.sets.findIndex(row => !isWarmupRow(row)) !== i) return
  const cfg = { ...e.target, id: e.id }
  if (modeOf(cfg) !== 'reps') return
  const V = exView(s, e.id, false)
  const grid = assistanceWeights(V, cfg, adpOpeningLimit(V, cfg)) ?? dropGrid(V, cfg)
  e.sets = liveReramp(e.sets, grid, barFloor(V, e.id), isAssisted(cfg), shared)
}

// A deliberate load edit, shared by the workout fields and the live card. A recorded tick
// writes its own frozen fact through the native snapshot path instead.
export function editPairWeight(s, idx, i, side, w, meta) {
  const pair = liveWeightPair(s.active, idx, i)
  if (!pair || pair.some(limb => limb.done === true) || setRowBlocked(s.active, idx, i, side)) return false
  const stored = s.active.entries[idx]
  const [start, count] = setSpanAt(stored.sets, i)
  const source = side === 'R' || i !== start ? 1 : 0
  inEntryUnit(s, idx, e => {
    const row = e.sets[i]
    const old = sharedWeightPair(e.sets, i)
    const prev = old[source].w
    const configured = assistanceWeights(exView(s, e.id, false), { ...e.target, id: e.id }) != null
    const entered = meta?.blank === true ? false
      : meta?.blank === false || meta?.zeroEntered === true || (meta?.zeroEntered !== false && w === 0 && prev > 0) ? true
        : meta?.zeroEntered
    const [L, R] = old.map(limb => {
      const { adpWeight, ...next } = limb
      next.w = w
      next.weightOrigin = WEIGHT_ORIGIN_MANUAL
      return stampAdpZero(next, limb.w, e.planned?.policy === 'adp' || configured, entered)
    })
    if (count === 1) e.sets[i] = markWarmupEdited(syncSideAggregate({ ...row, sides: { L, R } }), 'w')
    else {
      e.sets[start] = markWarmupEdited(L, 'w')
      e.sets[start + 1] = markWarmupEdited(R, 'w')
    }
    if (pair[0].w === pair[1].w) e.sets = cascadeWeight(e.sets, start + count - 1, w, undefined, e.target?.backoffStep, { prev, shared: true, assistanceZero: configured && w === 0 && entered === true })
    rerampOpen(s, e, start, true)
  })
  // Pinned-unit round trips can retain two old stored values that display as the same number.
  const e = s.active.entries[idx]
  const [L, R] = sharedWeightPair(e.sets, i)
  if (L.w !== R.w) {
    L.w = R.w = source === 0 ? L.w : R.w
    if (count === 1) e.sets[i] = syncSideAggregate(e.sets[i])
  }
  return true
}

const ordinary = (row, target) => row && !isWarmupRow(row) && modeForSet(row, target) !== 'cardio'
  && setType(row) === 'straight'
  && (!isSideSet(row) || (setType(row.sides.L) === 'straight' && setType(row.sides.R) === 'straight'))

// A timed left/right pair already occupies one native set span. A reps pair occupies one row
// with two facts; a completed limb remains correctable even when its open partner is blocked.
export function setRowBlocked(active, idx, i, side) {
  if (!PERSONAL_BUILD || !structureLocked(active)) return false
  const entry = active.entries?.[idx], row = entry?.sets?.[i]
  if (!row || (side ? row.sides?.[side]?.done : isSetDone(row))) return false
  const target = entry.target
  if (modeOf({ ...target, id: entry.id }) === 'cardio' || cleanCircuit(target?.sgCircuit) || !ordinary(row, target)) return false
  const [start] = setSpanAt(entry.sets, i)
  return entry.sets.some((prior, j) => j < start && ordinary(prior, target) && !isSetDone(prior))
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
  if ((structureLocked(opened) || sid != null) && uniqueRowBySid(opened, sid, before.id)?.[0] !== idx) return false
  if (sid != null) {
    const hit = uniqueRowBySid(live, sid, before.id)
    return hit?.[0] === idx && (i == null || hit[1] === i)
  }
  if (i != null) return false
  return !!before.occurrenceId || (opened.entries.filter(e => e.id === before.id).length === 1
    && live.entries.filter(e => e.id === before.id).length === 1)
}

// The browser may not have delivered the other tab's storage event yet.
export function currentWorkout(getState, { readyOnly = true } = {}) {
  const state = getState()
  if (state?.ready === false) return readyOnly ? null : state.S?.active
  state?.syncFromSaved?.()
  return getState()?.S?.active
}

export function canEditStructure(getState, opened, idx, i) {
  const live = currentWorkout(getState)
  return !structureLocked(live) && sameWorkoutTarget(opened, live, idx, i)
}

export function editableSetTarget(getState, opened, idx, i, side) {
  const live = currentWorkout(getState, { readyOnly: false })
  if (!structureLocked(opened) && sameWorkoutSession(opened, live)) {
    const before = opened.entries?.[idx], now = live.entries?.[idx]
    if (before && now?.id === before.id && now.sets?.[i] && before.sets.length === now.sets.length &&
      before.sets[i]?.sid == null && now.sets[i].sid == null) return live
  }
  return sameWorkoutTarget(opened, live, idx, i) && !setRowBlocked(live, idx, i, side) ? live : null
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
  return isLiveSession(S?.active)
}

export function blankRepKeys(S, entry, row) {
  if (!hideSuggestedRepsFor(S, entry)) return []
  return (isSideSet(row) ? ['L', 'R'] : ['set'])
    .filter(key => hasSuggestedReps(row, key === 'set' ? null : key))
}

// A warm-up has no work ordinal; an intervening incompatible work row breaks the chain.
export function previousRepRow(entry, i) {
  const { sets, target } = entry
  const row = sets[i]
  if (isPyramid(target) || isBackoff(target) || cleanCircuit(target?.sgCircuit)) return null
  const plain = r => modeForSet(r, target) === 'reps' && !setBandsOf(r).length
  const reps = r => ordinary(r, target) && plain(r) && (!isSideSet(r) || (plain(r.sides.L) && plain(r.sides.R)))
  if (!reps(row)) return null
  const prior = sets.slice(0, i).reverse().find(r => !isWarmupRow(r))
  return reps(prior) && isSideSet(row) === isSideSet(prior) && (row.side ?? null) === (prior.side ?? null) ? prior : null
}

export const positiveReps = r => Number.isFinite(r) && r > 0
const repFact = (row, side) => side ? row?.sides?.[side] : row

export function repeatedReps(prior, side) {
  const fact = repFact(prior, side)
  return fact?.done === true && positiveReps(fact.r) ? fact.r : null
}

export function completionReps(entry, i, side, blank, logR) {
  const row = entry.sets[i]
  const key = side || 'set'
  if (logR && !positiveReps(logR[key])) return logR[key]
  if (row.repEntered?.[key] === true) return repFact(row, side)?.r
  if (!blank) return logR ? logR[key] : repFact(row, side)?.r
  return logR ? null : repeatedReps(previousRepRow(entry, i), side)
}

export function repCompletionMessage(r) {
  return r === 0
    ? t('You cannot complete a set with 0 repetitions. If you did not perform any repetitions, leave the set incomplete.')
    : t('Enter repetitions before completing the set.')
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
export function withBlankReps(row, keys, r = 0) {
  if (!Array.isArray(keys)) return row
  for (const key of keys) {
    const side = key === 'set' && !isSideSet(row) ? null : key === 'L' || key === 'R' ? key : undefined
    if (side === undefined || !hasSuggestedReps(row, side)) continue
    // Only a tick from an untouched blank has a seed to restore.
    const beforeBlank = (side ? row.sides[side].r : row.r) ?? 0
    row = side ? setSideField(row, side, 'r', r) : { ...row, r }
    row.repEntered = { ...row.repEntered, [key]: { beforeBlank } }
  }
  return row
}
