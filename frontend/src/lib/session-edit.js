// Editing a workout that is already in history (#143): its exercises, sets and notes.
//
// The editor is the ordinary workout screen working on a copy in S.active (`editingWorkoutId`
// says whose), so a reload, a closed tab or an offline spell keeps the draft, and the saved
// record stays exactly as it was until Save. When the session happened — its day, start and
// length — is not edited here: WorkoutDetail has its own rows for that (lib/workout-date.js).
//
// Save replaces the record by id. Getting that replacement onto every device is the sync's job,
// not this file's: the record is stamped with the time of the edit (stampWorkout), and a conflict
// between two copies keeps the version edited last (lib/sync-merge.js). So the edit replaces the
// old copy wherever it is, is never joined by it as a duplicate, and an older copy cannot come
// back over it on a 409.
import { buildCompletedWorkout } from './finish-workout.js'
import { recordedAdpBw } from './bw-load.js'
import { beatsWeight } from './exercises.js'
import { bestWeightForEntry, workoutVolume } from './history.js'
import { hasCompletedWork, deferredAdpEntry, ensureSetIds, isSideSet, sidOk, syncSideAggregate, uniqueRowBySid } from './workout-model.js'
import { stampAdpAnchor } from './progression.js'
import { stampWorkout } from './sync-merge.js'
import { legacySyncKey, rebuildPrHistory } from './workout-date.js'
import { restCompletions, validTick } from './rest-history.ts'

const clone = value => structuredClone(value)
const list = v => (Array.isArray(v) ? v : [])
const rowIds = entries => new Set(entries.flatMap(entry => list(entry?.sets).map(row => row?.sid)))

// Which record the editor works on. A workout logged before ids existed is keyed by its day and
// start, the way the sync keys it; Save freezes that key as its id (as a date move does), so the
// other device's untouched copy is still recognised as the same record.
const keyOf = w => (w?.id != null ? w.id : legacySyncKey(w))

// The fields of the whole workout the editor can change — its note, its name (renamed, or derived
// again when a routine is added) and the body weight it was logged with — which the history can
// change too while the editor is open: WorkoutDetail writes the note, and a sync brings in what
// another device wrote. Save takes the draft's value only where the editor changed it, so an
// editor opened on an old note does not write that old note back over a newer one, or delete a
// note written meanwhile. The note is compared as the finish writes it, trimmed.
const SESSION_FIELDS = ['note', 'name', 'bw']
const sessionField = (w, k) => (k === 'note' ? (w?.note || '').trim() : (w?.[k] ?? null))

// The same data whatever order its keys were written in. A key holding undefined is no key, as it
// is once the record is stored.
function sameData(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = o => Object.keys(o).filter(k => o[k] !== undefined)
  const ka = keys(a)
  return ka.length === keys(b).length && ka.every(k => sameData(a[k], b[k]))
}

export const editEntriesUnchanged = active =>
  Array.isArray(active?.editBase?.entries) && sameData(active.entries, active.editBase.entries)

export function wristRowForEdit(row, original, saved, side) {
  const { adpAnchor: _derived, ...fact } = row
  const { adpAnchor: _original, ...opened } = original
  if (sameData(fact, opened)) return saved
  if (!side || !isSideSet(row) || !isSideSet(original) || !isSideSet(saved)) return null
  const before = original.sides[side], draft = row.sides[side]
  if (!sameData(draft, before)) {
    // Editing the partner projects an empty limb into the form; a manual zero or effort edit changes that projection.
    if (before.w != null && before.r != null) return null
    if (!sameData(draft, syncSideAggregate(original).sides[side])) return null
  }

  // The saved limb already passed the wrist's stale/Undo checks. Keep the partner and manual
  // row edits, but take current shared facts (e.g. heart rate and tick time) where untouched.
  const merged = { ...saved }
  for (const key of Object.keys({ ...opened, ...fact })) {
    if (sameData(fact[key], opened[key])) continue
    if (key === 'sides') merged.sides = { ...row.sides, [side]: saved.sides[side] }
    else if (Object.hasOwn(fact, key)) merged[key] = fact[key]
    else delete merged[key]
  }
  return { ...syncSideAggregate(merged), sides: merged.sides }
}
// What Save would write, apart from what it works out again (the volume and the badges), the stamp
// and the id it freezes for a workout from before ids.
const DERIVED = ['id', 'vol', 'prs', '_ts']
const savedData = w => Object.fromEntries(Object.entries(w).filter(([k]) => !DERIVED.includes(k)))
// …compared the way the data reads, for asking whether closing loses anything: a record that never
// had `routineIds` or a `topW` (an import, a workout from an older build) holds nothing a Save
// would add beyond [] / null / the top set its sets already say. (Save itself still writes those.)
const comparable = w => {
  const out = Object.fromEntries(Object.entries(savedData(w)).filter(([, v]) => v !== null && !(Array.isArray(v) && !v.length)))
  if (Array.isArray(out.entries)) out.entries = out.entries.map(e => (e && typeof e === 'object' ? (({ topW, ...rest }) => rest)(e) : e))
  return out
}

// The best load one workout logged for an exercise, across every occurrence of it.
function bestIn(workout, id) {
  let best = 0
  for (const e of list(workout?.entries)) {
    if (e?.id !== id) continue
    const w = bestWeightForEntry(e)
    if (beatsWeight(id, w, best)) best = w
  }
  return best
}

// The kept working weight of an exercise is lowered only when it came from this session and the
// edit took it away — a typed 1000 corrected to 100, or deleted with the rest of the workout. Then
// it is the best set left in history, or gone. One confirmed anywhere else ("Tracked — next time
// starts at…") is left as it is. `saved` is the record after the edit, null once it is deleted.
function lowerKeptWeights(state, ids, current, saved) {
  for (const id of ids) {
    const kept = state.exWeights?.[id]
    const before = bestIn(current, id)
    if (!kept || !(kept.w > 0) || kept.w !== before || !beatsWeight(id, before, bestIn(saved, id))) continue
    let best = null
    for (const w of state.workouts) {
      const top = bestIn(w, id)
      if (beatsWeight(id, top, best?.w || 0)) best = { w: top, d: w.d }
    }
    if (best) state.exWeights[id] = best
    else delete state.exWeights[id]
  }
}

/**
 * Whether the editor holds nothing Save could keep: not one set ticked done. Save drops an
 * exercise without one (buildCompletedWorkout), so this draft would save as a workout with no
 * exercises in it — an empty row in the history that counts as a training day.
 */
export const editLeftEmpty = active => !list(active?.entries).some(entry => list(entry?.sets).some(hasCompletedWork))

/**
 * Opens the editor on a saved workout: a copy of it becomes S.active. `ref` is the workout or its
 * id. Throws while another session is running, or when the workout is gone.
 */
export function editCompletedSession(state, ref) {
  if (state.active) throw new Error('Finish the current workout first.')
  const key = ref && typeof ref === 'object' ? keyOf(ref) : ref
  const original = key == null ? null : list(state.workouts).find(w => keyOf(w) === key)
  if (!original) throw new Error('Workout deleted')
  const active = clone(original)
  active.cur = 0
  active.editingWorkoutId = key
  active.editBase = Object.fromEntries(SESSION_FIELDS.map(k => [k, sessionField(original, k)]))
  // A workout saved before exclusion moved onto the entries (ENG-11) carries only the whole-workout
  // flag. The editor rebuilds that flag from the entries (buildCompletedWorkout), so it is written
  // onto each of them here, the way a session starts since: the edited workout stays out of
  // progression, and a swap in the editor keeps its replacement out too. A workout out as a whole
  // opens with the header's "Don't count for progression" on (lib/session-noprog.js), so it can
  // be switched off there, and an exercise added in the editor stays out with the rest.
  if (original.excludeFromProgression === true) {
    for (const entry of list(active.entries)) if (entry && entry.noProg !== true) entry.noProg = true
    active.noProg = true
  }
  // Worked out again on Save, from the edited sets.
  for (const k of ['vol', 'prs', '_ts']) delete active[k]
  // The workout's photos and videos are not the editor's: they stay on the saved record, which
  // Save spreads under the edit, and the detail sheet adds or removes them there meanwhile.
  delete active.media
  if (list(active.entries).some(e => e?.planned?.policy === 'adp') || list(active.adpDeferred).length) {
    ensureSetIds(active)
    const bw = recordedAdpBw(original, state.unit)
    for (const entry of list(active.entries)) stampAdpAnchor(entry, bw)
    active.editBase.entries = clone(active.entries)
    if (active.adpDeferred?.length) active.editBase.deferredIds = deferredIds(active)
  }
  state.active = active
  return active
}

/**
 * Saves the editor into history and closes it. Returns the saved record.
 *
 * The record is the one history holds now, not the one the editor opened: another device may have
 * moved it or corrected its note meanwhile, and what the editor does not edit stays as that left
 * it. An edited entries array still wins as a whole, as it does between devices. A record deleted meanwhile
 * (the deletion already reached this device) is not brought back behind the person's back: Save
 * throws, and the draft stays open to keep editing or drop.
 */
export function saveWorkoutEdit(state, now = Date.now()) {
  const active = state.active
  const key = active?.editingWorkoutId
  const index = key == null ? -1 : list(state.workouts).findIndex(w => keyOf(w) === key)
  if (index < 0) throw new Error('This workout was deleted on another device. Your edits are still here.')
  // Never saved empty: the editor asks to delete the workout instead (deleteEditedWorkout).
  if (editLeftEmpty(active)) throw new Error('Nothing logged yet')
  const current = state.workouts[index]
  const record = draftRecord(active, current, key, state.unit, now)
  // A Save that changed nothing closes the editor and leaves the record as it is. A new stamp
  // would outrank an edit another device made since and has not synced yet (sets added on the
  // phone), for nothing — the date and duration rows skip an unchanged save the same way.
  if (sameData(savedData(record), savedData(current))) {
    state.active = null
    return current
  }
  record.vol = workoutVolume(record)
  stampWorkout(record, now)
  state.workouts[index] = record

  // Badges are a claim about the sessions before each one. The edited session can earn one it now
  // leads with, and a later one loses its own if the edit raised the bar above it — the same
  // asymmetric rule a date move follows, so imported history never sprouts trophies.
  const touched = [...new Set([...list(current.entries), ...record.entries].map(e => e?.id).filter(id => id != null))]
  state.workouts = rebuildPrHistory(state.workouts, touched, record)
  const saved = state.workouts.find(w => keyOf(w) === key)
  lowerKeptWeights(state, touched, current, saved)
  state.active = null
  return saved
}

/**
 * Whether closing the editor would lose nothing: Save would write the record exactly as history
 * holds it. Closing then just closes — asking "Save workout changes?" about a workout nobody
 * touched (QA 1.3.9) made every look at a past session end in a question. A record deleted
 * meanwhile, or a draft left empty, is a change: those still ask.
 */
export function editChangesNothing(state) {
  const active = state?.active
  const key = active?.editingWorkoutId
  if (key == null || editLeftEmpty(active)) return false
  const current = list(state.workouts).find(w => keyOf(w) === key)
  if (!current) return false
  return sameData(comparable(draftRecord(active, current, key, state.unit)), comparable(current))
}

// A saved omitted occurrence sits in a gap of the visible exercises, not at a
// fixed index of an editor that may have removed (or added) an exercise since.
// Recover that gap from the saved order and carry it to the draft by row id.
const sharesRowId = (a, b) => a?.id === b?.id && list(a?.sets).some(row =>
  sidOk(row?.sid) && list(b?.sets).some(other => other?.sid === row.sid))

export function rebaseDeferredAdp(current, visible) {
  // The editor cannot change hidden contexts directly. Sync may have updated them
  // while the editor was open, so use the current saved record.
  const deferred = list(current.adpDeferred).filter(Boolean)
  if (!deferred.some(e => Number.isInteger(e.position))) return deferred
  const original = list(current.entries)
  const indices = original.map(entry => {
    const matching = visible.flatMap((candidate, i) => sharesRowId(entry, candidate) ? [i] : [])
    if (matching.length === 1) return matching[0]
    // Legacy visible entries without row ids can only name a unique exercise.
    if (!list(entry?.sets).some(row => sidOk(row?.sid)) &&
        original.filter(e => e?.id === entry?.id).length === 1 &&
        visible.filter(e => e?.id === entry?.id).length === 1) return visible.findIndex(e => e?.id === entry?.id)
    return -1
  })
  const gapAt = (context, contexts) => Math.max(0, context.position -
    contexts.filter(e => Number.isInteger(e.position) && e.position < context.position).length)
  const slots = deferred.flatMap((context, i) => {
    if (!Number.isInteger(context.position)) return []
    const gap = gapAt(context, deferred)
    const next = indices.slice(gap).find(index => index >= 0)
    const before = indices.slice(0, gap).filter(index => index >= 0).at(-1)
    return [{ i, gap: next ?? (before == null ? Math.min(gap, visible.length) : before + 1), order: context.position }]
  })
  slots.sort((a, b) => a.gap - b.gap || a.order - b.order)
  for (const [offset, { i, gap }] of slots.entries()) deferred[i] = { ...deferred[i], position: gap + offset }
  return deferred
}

// Remember opening identities even if a different tick updates the draft's gap layout.
function deferredIds(active) {
  return list(active.adpDeferred).filter(e => e && !e.removed).map(({ id, sets }) => ({
    id, sids: list(sets).map(row => row?.sid).filter(sidOk),
  }))
}

// If Save wins over a remote recovery, put the identity back into the gap layout, without the facts.
function withConsumedGaps(active, current, draft, original, unit) {
  const opened = active.editBase?.deferredIds ?? deferredIds(active)
  if (!opened.length) return current
  const deferred = list(current.adpDeferred).filter(Boolean)
  const visible = list(current.entries)
  const visibleIds = rowIds(visible)
  const known = rowIds([...deferred, ...original])
  const openingClaims = new Map()
  for (const { sids } of opened) for (const sid of sids) openingClaims.set(sid, (openingClaims.get(sid) || 0) + 1)
  const claims = new Map()
  const candidates = opened.flatMap(({ id, sids }) => {
    const missing = sids.filter(sid => visibleIds.has(sid) && !draft.has(sid) && !known.has(sid))
    if (!missing.length) return []
    const hits = missing.map(sid => uniqueRowBySid(current, sid, id)?.[0])
    const index = hits[0]
    for (const i of new Set(hits)) if (i != null) claims.set(i, (claims.get(i) || 0) + 1)
    return [{ id, missing, index: hits.every(i => i === index) && missing.every(sid => openingClaims.get(sid) === 1)
      ? index : undefined }]
  })
  if (!candidates.length) return current
  const consumed = new Map()
  for (const { id, missing, index } of candidates) {
    const entry = visible[index]
    const gap = claims.get(index) === 1 &&
      entry.sets.every(row => !sidOk(row?.sid) ||
        (!known.has(row.sid) && !draft.has(row.sid) && uniqueRowBySid(current, row.sid, id)))
      ? deferredAdpEntry(entry, unit) : null
    if (gap) consumed.set(index, gap)
    else {
      // Losing the current entries array must not turn a conflict into an unknown row.
      const sets = [...new Set(missing)].filter(sid => !known.has(sid)).map(sid => ({ sid }))
      if (sets.length) deferred.push({ id, sets, removed: true })
      for (const { sid } of sets) known.add(sid)
    }
  }
  const positions = new Set(deferred.map(e => e.position))
  let position = 0
  const entries = visible.filter((_, index) => {
    while (positions.has(position)) position++
    const gap = consumed.get(index)
    if (gap) deferred.push({ ...gap, position })
    position++
    return !gap
  })
  return { ...current, entries, adpDeferred: deferred }
}

// When the draft wins, a deferred copy of one of its opening rows cannot own that SID too.
function withoutVisibleClaims(deferred, current, original, visible, kept) {
  const closedPositions = []
  const contexts = deferred.flatMap(context => {
    const { id, position, ...rest } = context
    const rows = list(context.sets)
    const sets = rows.filter(row => {
      const sid = row?.sid
      return !(kept.has(sid)
        && uniqueRowBySid({ entries: original }, sid, id)
        && uniqueRowBySid({ entries: visible }, sid, id)
        && uniqueRowBySid(current, sid, id) === null)
    })
    if (sets.length === rows.length) return [context]
    if (Number.isInteger(position)) closedPositions.push(position)
    // Any remaining IDs still block replay, but cannot restore another copy of this occurrence.
    return sets.length ? [{ ...rest, id, sets, removed: true, rowRemoval: true }] : []
  })
  return contexts.map(context => Number.isInteger(context.position) && closedPositions.length
    ? { ...context, position: context.position - closedPositions.filter(p => p < context.position).length }
    : context)
}

// An occurrence the editor took out stays explicitly deleted: keep its known row ids as
// tombstones so a delayed exact-SID tick cannot rebuild it as an unknown freestyle exercise.
function deferredEditContext(active, current, visible, now, unit) {
  const kept = rowIds(visible)
  const draft = rowIds(list(active.entries))
  const original = list(active.editBase?.entries ?? current?.entries)
  const completed = new Map(original.flatMap(entry => entry?.planned?.policy === 'adp'
    ? list(entry.sets).filter(row => sidOk(row?.sid) && hasCompletedWork(row)).map(row => [row.sid, row]) : []))
  // An unticked but retained occurrence is still a known gap, not a deleted exercise.
  const unticked = new Map()
  for (const entry of list(active.entries)) {
    if (entry.planned?.policy !== 'adp' || entry.sets.some(hasCompletedWork)
      || !entry.sets.some(row => completed.has(row.sid))) continue
    const open = (row, old) => old?.done ? { ...row, eat: row.eat ?? now } : row
    const sets = entry.sets.map(row => {
      const old = completed.get(row.sid)
      return isSideSet(row) ? { ...row, sides: {
        L: open(row.sides.L, old?.sides?.L), R: open(row.sides.R, old?.sides?.R),
      } } : open(row, old)
    })
    const context = deferredAdpEntry({ ...entry, sets }, unit)
    if (context) unticked.set(entry, context)
  }
  const projected = unticked.size ? active.entries.filter(e => unticked.has(e) || e.sets.some(hasCompletedWork)) : visible
  const rebased = rebaseDeferredAdp(withConsumedGaps(active, current, draft, original, unit), projected)
  const deferred = withoutVisibleClaims(rebased, current, original, visible, kept)
  const known = new Set()
  for (const context of deferred) for (const row of list(context?.sets)) if (sidOk(row?.sid)) known.add(row.sid)
  if (unticked.size) {
    const positions = new Set(deferred.map(e => e.position))
    let position = 0
    for (const entry of projected) {
      while (positions.has(position)) position++
      const context = unticked.get(entry)
      if (context) {
        const sets = context.sets.filter(row => !known.has(row.sid))
        if (sets.length) deferred.push({ ...context, position, sets })
        for (const row of sets) known.add(row.sid)
      }
      position++
    }
  }
  for (const entry of original) {
    if (entry?.planned?.policy !== 'adp') continue
    const context = deferredAdpEntry(entry, unit)
    if (!context) continue
    const sets = context.sets.filter(row => sidOk(row?.sid) && !kept.has(row.sid) && !known.has(row.sid)
      && (!draft.has(row.sid) || completed.has(row.sid)))
    if (!sets.length) continue
    for (const row of sets) known.add(row.sid)
    // A tombstone never restores, so it occupies no gap in the saved order.
    deferred.push({ ...context, sets, removed: true })
  }
  return deferred
}

// The record Save would write for this draft over `current`, before its volume and stamp.
function draftRecord(active, current, key, unit = 'kg', now = Date.now()) {
  const updated = buildCompletedWorkout(active, {
    end: current.end,
    prs: current.prs || [],
    snapshotFor: entry => entry.muscleSnapshot,
  })
  // Carry occurrence metadata opaquely, by order rather than exercise id: the same exercise may
  // appear twice. Canonical completed-entry fields win, while live-only prescription data (the
  // plan's explanation, the "carried over" marker) stays out of history as it does after an
  // ordinary workout.
  const logged = active.entries.filter(entry => entry.sets.some(hasCompletedWork))
  updated.entries = updated.entries.map((entry, i) => {
    const merged = { ...clone(logged[i]), ...entry }
    delete merged.plan
    delete merged.carried
    for (const k of ['note', 'notePin', 'noProg', 'muscleSnapshot', 'rid', 'planned']) if (!(k in entry)) delete merged[k]
    return merged
  })
  const record = { ...current, ...updated, id: key, d: current.d, start: current.start, end: current.end }
  if (editEntriesUnchanged(active)) {
    for (const k of ['entries', 'adpDeferred', 'excludeFromProgression']) {
      if (Object.hasOwn(current, k)) record[k] = current[k]
      else delete record[k]
    }
  } else {
    const before = restCompletions(current)
    if (before.some(tick => tick.plan != null)) {
      const after = new Set(restCompletions(updated).map(tick => tick.at))
      const removed = before.map(tick => tick.at).filter(at => validTick(at) && !after.has(at))
      if (removed.length) record.restUndos = [...new Set([...list(current.restUndos), ...removed])]
    }
    const deferred = deferredEditContext(active, current, updated.entries, now, unit)
    if (deferred.length) record.adpDeferred = deferred
    else delete record.adpDeferred
    if (!updated.excludeFromProgression || (active.noProg !== true && deferred.some(e => !e.removed && !e.noProg)))
      delete record.excludeFromProgression
  }
  const base = active.editBase
  for (const k of SESSION_FIELDS) {
    // A draft from before `editBase` existed has nothing to compare with, and keeps the editor's.
    const edited = !base || sessionField(updated, k) !== base[k]
    const value = edited ? sessionField(updated, k) : current[k]
    if (value == null || value === '') delete record[k]
    else record[k] = value
  }
  // Preserve the selected evidence if the editor changes a legacy check-in.
  // Current frozen evidence also wins over a stale editor copy.
  if (Object.hasOwn(current, 'adpBw')) record.adpBw = current.adpBw
  else if (sessionField(current, 'bw') !== sessionField(record, 'bw')
    && [...list(current.entries), ...list(current.adpDeferred)].some(e => e?.planned?.policy === 'adp'))
    record.adpBw = { value: recordedAdpBw(current, unit), unit }
  return record
}

/** The saved record the editor is open on, as history holds it now — or null (none open, or it
 *  was deleted meanwhile). */
export function editedRecord(state) {
  const key = state?.active?.editingWorkoutId
  return key == null ? null : list(state.workouts).find(w => keyOf(w) === key) || null
}

/**
 * Deletes the workout the editor is open on and closes the editor: what an edit that took out
 * every set gets instead of Save (editLeftEmpty). The record is found the way Save finds it, and
 * goes the way History's Delete takes it out; a kept working weight that came from it is lowered
 * the way Save lowers one an edit took away. A record another device deleted meanwhile is already
 * gone, and the editor just closes. Returns whether a record was removed.
 */
export function deleteEditedWorkout(state) {
  if (!state.active?.editingWorkoutId) return false
  const current = editedRecord(state)
  state.active = null
  if (!current) return false
  state.workouts = state.workouts.filter(w => w !== current)
  lowerKeptWeights(state, [...new Set(list(current.entries).map(e => e?.id).filter(id => id != null))], current, null)
  return true
}
