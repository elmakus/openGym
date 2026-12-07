// @vitest-environment happy-dom
// An exercise in a weight unit of its own (#657) on the Apple Watch and the Lock Screen: sent in
// that unit with the unit named, and what the watch logs is stored in the profile's.
import { beforeEach, describe, expect, it } from 'vitest'
import { applyEvents, bindWatchActions, bindWatchAppActions, addWatchSet, buildSnapshot, patchSetIn, ensureWatchSet, _resetWatchSync } from './watch-sync.js'
import { buildLiveActivity } from './live-activity.js'
import { withExUnit } from './ex-unit.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { deleteEditedWorkout, editCompletedSession, saveWorkoutEdit, editChangesNothing } from './session-edit.js'
import { nextAdpPrescription } from './progression.js'
import { convertStateUnit, convertStoredLoad } from './units.js'
import { deferActiveAdpEntry } from './workout-model.js'
import { swapActiveExercise } from './active-exercise-swap.js'
import { mergeStates, stampChange, stampWorkout } from './sync-merge.js'
import { buildPlannedEntry, buildSessionEntry } from './session-start.js'
import { pickedExerciseConfig } from './history.js'

const BENCH = '0025'   // barbell bench press
const SQUAT = '0043'   // barbell squat

const state = () => ({
  unit: 'kg', restSec: 90, routines: [], exUnit: withExUnit({}, BENCH, 'lb', 1),
  workouts: [{ id: 'old', d: '2026-10-01', start: 1, entries: [{ id: BENCH, target: { sets: 1, reps: 5 }, sets: [{ w: 61.235, r: 5, done: true }] }] }],
  active: {
    id: 'w-1', name: 'Push day', cur: 0, d: '2026-10-13', start: 2,
    entries: [
      { id: BENCH, target: { sets: 2, reps: 5, weight: 63.5029, mode: 'reps' }, sets: [{ w: 63.5029, r: 5, done: false }, { w: 63.5029, r: 5, done: false }] },
      { id: SQUAT, target: { sets: 1, reps: 5, weight: 100, mode: 'reps' }, sets: [{ w: 100, r: 5, done: false }] },
    ],
  },
})

beforeEach(() => { localStorage.clear(); _resetWatchSync() })

describe('the watch', () => {
  it('gets a pinned exercise in its unit, the unit named, and the rest as before', () => {
    const snap = buildSnapshot(state())
    const [bench, squat] = snap.active.entries
    expect(snap.active.unit).toBe('kg')
    expect(bench.unit).toBe('lb')
    expect(bench.sets.map(s => s.w)).toEqual([140, 140])
    expect(bench.step).toBe(2.5)  // the lb default (5), at most 2.5 lb on the watch
    expect(bench.last).toBe('135×5')
    expect(bench.best.w).toBe(135)
    expect('unit' in squat).toBe(false)
    expect(squat.sets[0].w).toBe(100)
    expect(squat.step).toBe(1.25) // a heavy lift's kg default (5), at most 1.25 kg on the watch
  })

  it('a weight the watch logged in lb is stored as the exact kg, and an unchanged one as it was', () => {
    const s = state()
    s.workouts.push({ ...s.active, id: 'w-2', active: undefined })
    patchSetIn(s, { wid: 'w-2', exId: BENCH, entryIdx: 0, setIdx: 0 }, { w: 145, r: 5, done: true }, () => {})
    expect(s.workouts[1].entries[0].sets[0].w).toBe(65.7709)
    patchSetIn(s, { wid: 'w-2', exId: BENCH, entryIdx: 0, setIdx: 1 }, { w: 140, r: 4, done: true }, () => {})
    expect(s.workouts[1].entries[0].sets[1].w).toBe(63.5029)
    patchSetIn(s, { wid: 'w-2', exId: SQUAT, entryIdx: 1, setIdx: 0 }, { w: 102.5, r: 5, done: true }, () => {})
    expect(s.workouts[1].entries[1].sets[0].w).toBe(102.5)
  })
})

describe('the Lock Screen', () => {
  it('names the set in the exercise’s unit', () => {
    const live = buildLiveActivity(state())
    expect(live.state.cur.target).toBe('140×5 (lb)')
    expect(live.state.unitStarts[0].target).toBe('100×5')
  })
})

describe('captured watch units', () => {
  const where = { wid: 'w-1', exId: BENCH, entryIdx: 0, setIdx: 0 }
  const adp = () => {
    const s = state()
    s.active.entries[0].planned = { policy: 'adp' }
    return s
  }
  it('uses the captured lb even after the exercise pin was removed', () => {
    const s = adp()
    s.exUnit = {}
    patchSetIn(s, where, { done: true, w: 145, r: 5, unit: 'lb' })
    expect(s.active.entries[0].sets[0]).toMatchObject({ w: 65.75, r: 5, done: true })
    expect(s.active.entries[0].sets[0]).not.toHaveProperty('unit')
  })
  it('keeps an unlabelled positive ADP load out of the factual anchor', () => {
    const s = adp()
    patchSetIn(s, where, { done: true, w: 100, r: 5 })
    expect(s.active.entries[0].sets[0]).toMatchObject({ w: 63.5029, r: 5, done: true, adpUnverified: true })
  })
  it('does not overwrite the load with an invalid explicitly supplied unit', () => {
    const s = adp()
    patchSetIn(s, where, { done: true, w: 100, r: 5, unit: 'unknown' })
    expect(s.active.entries[0].sets[0]).toMatchObject({ w: 63.5029, r: 5, done: true, adpUnverified: true })
    expect(s.active.entries[0].sets[0]).not.toHaveProperty('unit')
  })
  it('leaves legacy ordinary watch ticks in the exercise unit', () => {
    const s = state()
    patchSetIn(s, where, { done: true, w: 145, r: 5 })
    expect(s.active.entries[0].sets[0]).toMatchObject({ w: 65.7709, r: 5, done: true })
  })
  it('uses the saved tick original unit through the queue, not the new pin', () => {
    const s = adp()
    s.workouts = [{ ...s.active, id: 'saved' }]
    s.active = null
    s.exUnit = {}
    bindWatchAppActions({ patchSet: (loc, fields, opts) => patchSetIn(s, loc, fields, null, opts) })
    const ev = { ...where, wid: 'saved', id: 'late-unit', type: 'setDone', w: 145, r: 5, unit: 'lb' }
    applyEvents([ev], () => ({ S: s }))
    expect(s.workouts[0].entries[0].sets[0]).toMatchObject({ w: 65.75, r: 5, done: true })
    expect(s.workouts[0].entries[0].sets[0]).not.toHaveProperty('unit')
  })
  it('does not invent an ADP plan when a saved exercise is absent', () => {
    const s = adp()
    s.workouts = [{ id: 'saved', entries: [] }]
    s.active = null
    patchSetIn(s, { ...where, wid: 'saved', sid: 'late' }, { done: true, w: 50, r: 8, unit: 'kg' })
    const entry = s.workouts[0].entries[0]
    expect(entry).not.toHaveProperty('planned')
    expect(entry.sets[0]).toMatchObject({ r: 8, done: true, sid: 'late' })
    expect(entry.sets[0].w).toBeCloseTo(50, 3)
    expect(entry.sets[0]).not.toHaveProperty('adpAnchor')
  })
  it('rejects scalar and malformed side events on ADP limb rows', () => {
    const s = adp()
    s.active.entries[0].sets[0] = { w: 20, r: 16, done: false, sides: {
      L: { w: 20, r: 8, done: true }, R: { w: 20, r: 8, done: false }
    } }
    const before = structuredClone(s.active.entries[0])
    expect(patchSetIn(s, where, { done: true, w: 50, r: 8, unit: 'kg' })).toBe(false)
    expect(patchSetIn(s, { ...where, side: 'X' }, { done: true, w: 50, r: 8, unit: 'kg' })).toBe(false)
    expect(s.active.entries[0]).toEqual(before)
  })
  it('does not turn a rounded positive load into a zero fact', () => {
    const s = adp()
    s.exUnit = {}
    s.active.entries[0].sets[0] = { w: 0, r: 5, done: false, adpZero: true }
    patchSetIn(s, where, { done: true, w: 0.01, r: 5, unit: 'lb', zeroEntered: true })
    expect(s.active.entries[0].sets[0]).toMatchObject({ w: 0, r: 5, done: true, adpUnverified: true })
    expect(s.active.entries[0].sets[0]).not.toHaveProperty('adpZero')
  })
  it('keeps an explicit zero independent of a missing legacy unit', () => {
    const s = adp()
    patchSetIn(s, where, { done: true, w: 0, r: 5, zeroEntered: true })
    expect(s.active.entries[0].sets[0]).toMatchObject({ w: 0, r: 5, done: true, adpZero: true })
    expect(s.active.entries[0].sets[0]).not.toHaveProperty('adpUnverified')
  })
})

describe('ADP saved replay audit', () => {
  const saved = () => {
    const s = state()
    s.exUnit = {}
    const e = s.active.entries[0]
    e.planned = { policy: 'adp' }
    e.sets = [{ sid: 'first', done: true, w: 50, r: 12, at: 1, rir: 0, adpAnchor: true }]
    s.workouts = [{ id: 'saved', entries: [e, { ...structuredClone(e), rid: 'second', sets: [{ sid: 'second', done: true, w: 60, r: 8 }] }] }]
    s.active = null
    return s
  }
  const where = { wid: 'saved', exId: BENCH, entryIdx: 1, setIdx: 1, sid: 'late' }
  it('refuses a late new sid when duplicate saved ADP occurrences make its place ambiguous', () => {
    const s = saved()
    const before = structuredClone(s)
    expect(patchSetIn(s, where, { done: true, w: 55, r: 8, unit: 'kg', at: 2 })).toBe(false)
    expect(s).toEqual(before)
  })
  it('routes a late new sid to the only saved occurrence', () => {
    const s = saved()
    s.workouts[0].entries = [s.workouts[0].entries[1]]
    const second = s.workouts[0].entries[0]
    expect(patchSetIn(s, { ...where, entryIdx: 0 }, { done: true, w: 55, r: 8, unit: 'kg', at: 2 })).toBe(true)
    expect(second.sets[1]).toMatchObject({ sid: 'late', w: 55, r: 8, done: true })
  })
  it('does not guess among ambiguous shifted ADP occurrences', () => {
    const s = saved()
    const before = structuredClone(s)
    expect(patchSetIn(s, { ...where, entryIdx: 4 }, { done: true, w: 55, r: 8, unit: 'kg', at: 2 })).toBe(false)
    expect(s).toEqual(before)
  })
  it('replaces the former rating scale on a new accepted saved tick', () => {
    const s = saved()
    const row = s.workouts[0].entries[0].sets[0]
    const loc = { ...where, entryIdx: 0, setIdx: 0, sid: 'first' }
    patchSetIn(s, loc, { done: true, w: 50, r: 12, unit: 'kg', at: 2, rpe: 8 })
    expect(row).toMatchObject({ rpe: 8, w: 50, r: 12 })
    expect(row).not.toHaveProperty('rir')
    patchSetIn(s, loc, { done: true, w: 50, r: 12, unit: 'kg', at: 3, rir: 0 })
    expect(row.rir).toBe(0)
    expect(row).not.toHaveProperty('rpe')
  })
})


it.each([
  ['double', null, { blankR: true }, 10],
  ['adp', null, { blankR: true }, 10],
  ['adp', 'L', { blankR: true }, 10],
  ['adp', 'L', {}, 0],
])('records a late watch rep count with and without the history editor (%s, side %s, %j)', (policy, side, intent, reps) => {
  const actual = { w: 50, r: 10, done: true, at: 2 }
  const row = { sid: 'logged', ...actual }
  if (side) {
    row.r = 20
    row.sides = { L: { ...actual }, R: { ...actual } }
  }
  const other = { sid: 'other', w: 40, r: 8, done: false }
  const planned = { policy }
  const entry = { id: BENCH, planned, sets: [row, { ...other }] }
  const workout = buildCompletedWorkout({ id: 'w', start: 1, entries: [entry] }, { end: 3 })
  const S = { unit: 'kg', workouts: [structuredClone(workout)] }
  bindWatchAppActions({ patchSet: (where, fields, opts) => patchSetIn(S, where, fields, null, opts) })
  // The watch's old position now points at the other row.
  const event = { type: 'setDone', wid: 'w', exId: BENCH, sid: 'logged', entryIdx: 0, setIdx: 1,
    ...(side ? { side } : {}), w: 50, unit: 'kg', r: 0, at: 5, ...intent }
  const tick = id => applyEvents([{ ...event, id }], () => ({ S }), 6)

  tick('saved')
  const control = S.workouts[0]
  const sets = control.entries[0].sets
  expect(sets).toMatchObject([{ ...actual, sid: 'logged', at: 5, r: side ? reps + 10 : reps }, other])
  if (side) expect(sets[0].sides).toEqual({ L: { ...actual, at: 5, r: reps }, R: actual })

  S.workouts = [workout]
  editCompletedSession(S, 'w')
  tick('editing')
  expect([S.workouts[0].entries, S.active.entries]).toEqual([control.entries, control.entries])
  expect(saveWorkoutEdit(S, 6)).toBe(workout)
  expect(editCompletedSession(S, 'w').entries).toEqual(control.entries)
})

it('preserves a verified saved ADP tuple when a newer correction lacks a load unit', () => {
  const s = state()
  s.exUnit = {}
  const e = s.active.entries[0]
  e.planned = { policy: 'adp' }
  e.sets = [{ sid: 'first', done: true, w: 50, r: 12, at: 1, rir: 0, adpAnchor: true }]
  s.workouts = [{ id: 'saved', entries: [e] }]
  s.active = null
  const where = { wid: 'saved', exId: BENCH, entryIdx: 0, setIdx: 0, sid: 'first' }
  const before = structuredClone(e.sets[0])
  patchSetIn(s, where, { done: true, w: 110, r: 6, at: 2, rpe: 8, hr: { avg: 120 } })
  expect(e.sets[0]).toEqual({ ...before, hr: { avg: 120 } })
  patchSetIn(s, where, { done: true, w: 55, r: 10, at: 3, unit: 'kg', rpe: 8 })
  expect(e.sets[0]).toMatchObject({ w: 55, r: 10, rpe: 8, done: true })
  expect(e.sets[0]).not.toHaveProperty('adpUnverified')
})

describe('ADP deferred occurrence order through history editing', () => {
  const cfg = { id: BENCH, prog: 'adp', sets: 2, reps: 12, repsMin: 8, weight: 30, inc: 2.5 }
  const exposure = (sid, r, done = false, id = BENCH) => ({
    id, rid: 'r', target: { ...cfg, id }, planned: { ...cfg, id, policy: 'adp', first: false },
    sets: [{ sid, w: 30, r, done }, { sid: sid + 'b', w: 30, r, done: false }],
  })
  const stateFor = entries => ({
    unit: 'kg',
    workouts: [buildCompletedWorkout({ id: 'order', d: '2026-12-01', start: 1, routineIds: ['r'], entries }, { end: 2 })],
  })
  const tick = (S, sid, exId = BENCH, fields = {}) => patchSetIn(S,
    { wid: 'order', exId, sid, entryIdx: 1, setIdx: 0 },
    { w: 30, r: 12, rir: 2, unit: 'kg', done: true, at: 5, ...fields })
  const order = workout => workout.entries.map(e => e.sets[0].sid)
  const nextWeight = S => nextAdpPrescription(S, cfg, { id: 'r' }).weight

  it.each([false, true])('keeps the omitted first occurrence before the later one (tick during edit: %s)', duringEdit => {
    const S = stateFor([
      { id: SQUAT, sets: [{ w: 60, r: 8, done: true }] },
      exposure('first', 12), exposure('later', 6, true),
    ])
    editCompletedSession(S, 'order')
    S.active.entries.shift()
    if (duringEdit) expect(tick(S, 'first')).toBe(true)
    const saved = saveWorkoutEdit(S, 40)
    if (!duringEdit) expect(tick(S, 'first')).toBe(true)
    expect(order(saved)).toEqual(['first', 'later'])
    expect(nextWeight(S)).toBe(32.5)
  })

  it('does not put a later deleted occurrence before an earlier deferred one', () => {
    const S = stateFor([exposure('a', 12, false, SQUAT), exposure('b', 6, true),
      exposure('c', 12), exposure('d', 10, true)])
    editCompletedSession(S, 'order')
    S.active.entries.pop()
    const saved = saveWorkoutEdit(S, 40)
    expect(tick(S, 'c')).toBe(true)
    expect(order(saved)).toEqual(['b', 'c'])
    expect(nextWeight(S)).toBe(27.5)
    expect(tick(S, 'd')).toBe(false)
    expect(tick(S, 'a', SQUAT)).toBe(true)
    expect(order(saved)).toEqual(['a', 'b', 'c'])
  })

  it('preserves an unchanged saved editor and old positional tombstones', () => {
    const S = stateFor([exposure('a', 12, false, SQUAT), exposure('b', 6, true), exposure('c', 12)])
    const w = S.workouts[0]
    // Earlier versions recorded a removed exercise as an extra slot.
    w.adpDeferred.unshift({ ...w.adpDeferred[0], removed: true, position: 0,
      sets: [{ sid: 'old-deleted', done: false }] })
    w.adpDeferred[1].position = 1
    w.adpDeferred[2].position = 3
    w._ts = 10
    const before = structuredClone(w)
    editCompletedSession(S, 'order')
    expect(editChangesNothing(S)).toBe(true)
    expect(saveWorkoutEdit(S, 40)).toEqual(before)
    expect(tick(S, 'c')).toBe(true)
    expect(order(w)).toEqual(['b', 'c'])
    expect(tick(S, 'old-deleted', SQUAT)).toBe(false)
    expect(tick(S, 'a', SQUAT)).toBe(true)
    expect(order(w)).toEqual(['a', 'b', 'c'])
  })

  it('keeps the original deferred occurrence ahead of its surviving neighbour after insertion', () => {
    const S = stateFor([exposure('first', 12), exposure('later', 6, true)])
    editCompletedSession(S, 'order')
    S.active.entries.unshift({ id: SQUAT, sets: [{ sid: 'new', w: 60, r: 8, done: true }] })
    const saved = saveWorkoutEdit(S, 40)
    expect(tick(S, 'first')).toBe(true)
    expect(order(saved)).toEqual(['new', 'first', 'later'])
    expect(nextWeight(S)).toBe(32.5)
  })

  it('does not count a removed row of a surviving occurrence as another exercise', () => {
    const b = exposure('b', 6, true)
    b.sets[1].done = true
    const S = stateFor([b, exposure('c', 12), exposure('d', 10, true)])
    editCompletedSession(S, 'order')
    S.active.entries[0].sets.pop()
    const saved = saveWorkoutEdit(S, 40)
    expect(tick(S, 'c')).toBe(true)
    expect(order(saved)).toEqual(['b', 'c', 'd'])
    expect(nextWeight(S)).toBe(27.5)
    expect(tick(S, 'bb')).toBe(false)
  })

  it.each(['unchanged', 'note', 'sets', 'unit'])('keeps a newer synced recovery on replay with a history edit (%s)', change => {
    const make = () => stateFor([exposure('omitted', 12), exposure('later', 6, true)])
    let S = make()
    editCompletedSession(S, 'order')
    if (change === 'note' || change === 'unit') S.active.note = 'phone note'
    if (change === 'sets') S.active.entries[0].sets[0].r = 7
    const remote = make()
    expect(patchSetIn(remote, { wid: 'order', exId: BENCH, sid: 'omitted', setIdx: 0 },
      { w: 30, r: 6, done: true, unit: 'kg', at: 80 })).toBe(true)
    S.workouts = remote.workouts
    if (change === 'unit') S = convertStateUnit(S, 'lb')
    bindWatchAppActions({ patchSet: (where, fields, opts) => patchSetIn(S, where, fields, stampWorkout, opts) })
    const late = { id: 'late', type: 'setDone', wid: 'order', exId: BENCH, sid: 'omitted', setIdx: 0, w: 30, r: 14, unit: 'kg', at: 40 }
    // A note-only Save also preserves a recovery without another wrist event.
    if (change !== 'note') expect(applyEvents([late], () => ({ S }), 90)).toEqual([late.id])
    expect(editChangesNothing(S)).toBe(change === 'unchanged')
    const saved = saveWorkoutEdit(S, 90)
    expect(order(saved)).toEqual(['omitted', 'later'])
    expect(saved.entries[0].sets[0]).toMatchObject({ r: 6, at: 80, done: true })
    expect(saved.entries[1].sets[0].r).toBe(change === 'sets' ? 7 : 6)
    expect(saved.note).toBe(change === 'note' || change === 'unit' ? 'phone note' : undefined)
    expect(saved).not.toHaveProperty('adpDeferred')
  })

  it('does not copy a wrist tick over an intentional draft untick, and does not restore it after Save', () => {
    const S = stateFor([exposure('first', 12, true), exposure('later', 6, true)])
    editCompletedSession(S, 'order').entries[0].sets[0].done = false
    expect(tick(S, 'first')).toBe(true)
    expect(S.active.entries[0].sets[0].done).toBe(false)
    expect(order(saveWorkoutEdit(S, 40))).toEqual(['later'])
    expect(tick(S, 'first')).toBe(false)
    expect(order(S.workouts[0])).toEqual(['later'])
    expect(patchSetIn(S, { wid: 'order', exId: BENCH, sid: 'first', setIdx: 0 },
      { w: 30, r: 9, done: true, unit: 'kg', at: 50 })).toBe(true)
    expect(order(S.workouts[0])).toEqual(['first', 'later'])
    expect(S.workouts[0].entries[0].sets[0]).toMatchObject({ r: 9, at: 50, done: true })
  })

  it.each(['change reps', 'remove duration'])('mirrors the newer saved limb on stale delivery without undoing manual edits to its partner or tempo (%s)', edit => {
    const entry = exposure('pair', 18, true)
    entry.target.side = true
    const L = { w: 25, r: 8, done: true, at: 20 }, R = { w: 20, r: 10, done: true, at: 30, sec: 4 }
    Object.assign(entry.sets[0], { w: 25, at: 30, tempo: '3-1-2', sides: { L, R } })
    const S = stateFor([entry])
    const row = editCompletedSession(S, 'order').entries[0].sets[0]
    if (edit === 'change reps') row.sides.R.r = 11
    else delete row.sides.R.sec
    delete row.tempo
    const log = (state, side, w, r, at) => patchSetIn(state, { wid: 'order', sid: 'pair', exId: BENCH, side },
      { done: true, w, r, at, unit: 'kg', rir: 0 })
    expect(log({ unit: S.unit, workouts: S.workouts }, 'L', 27.5, 7, 80)).toBe(true)
    expect(log(S, 'L', 40, 14, 40)).toBe(false)
    expect(log(S, 'R', 22.5, 6, 50)).toBe(true)
    const kept = saveWorkoutEdit(S, 90).entries[0].sets[0]
    const right = edit === 'change reps' ? { ...R, r: 11 } : { w: 20, r: 10, done: true, at: 30 }
    expect(kept.sides).toEqual({ L: { ...L, w: 27.5, r: 7, at: 80, rir: 0 }, R: right })
    expect(kept).not.toHaveProperty('tempo')
  })

  it.each([false, true])('keeps a consumed occurrence at its own gap when a stale entries edit wins (another tick: %s)', anotherTick => {
    const S = stateFor([exposure('first', 12), exposure('later', 6, true), exposure('other', 8, true, SQUAT),
      ...(anotherTick ? [exposure('another', 10, false, SQUAT)] : [])])
    const remote = structuredClone(S)
    editCompletedSession(S, 'order').entries[1].sets[0].r = 9
    expect(tick(remote, 'first')).toBe(true)
    S.workouts = remote.workouts
    if (anotherTick) expect(tick(S, 'another', SQUAT)).toBe(true)
    const saved = saveWorkoutEdit(S, 40)
    const tail = anotherTick ? ['other', 'another'] : ['other']
    expect(order(saved)).toEqual(['later', ...tail])
    expect(saved.adpDeferred).toMatchObject([{ position: 0, sets: [{ sid: 'first', done: false }, { sid: 'firstb', done: false }] }])
    expect(tick(S, 'first')).toBe(true)
    expect(order(saved)).toEqual(['first', 'later', ...tail])
    expect(saved.entries.slice(0, 3).map(e => e.sets[0].r)).toEqual([12, 6, 9])
  })

  it('recovers the other synced gap by its own plan and position after a wrist tick and an editor Save', () => {
    const visible = exposure('visible', 8, true, '0001')
    const omitted = exposure('remote', 10)
    const S = stateFor([visible])
    editCompletedSession(S, 'order').entries[0].sets[0].r = 9
    S.workouts = stateFor([omitted, exposure('wrist', 12, false, SQUAT), visible]).workouts
    expect(tick(S, 'wrist', SQUAT)).toBe(true)
    const remote = { unit: S.unit, workouts: structuredClone(S.workouts) }
    expect(tick(remote, 'remote')).toBe(true)
    S.workouts = remote.workouts

    const saved = saveWorkoutEdit(S, 40)
    expect(tick(S, 'remote', BENCH, { r: 7, at: 50 })).toBe(true)
    expect(order(saved)).toEqual(['remote', 'wrist', 'visible'])
    expect(saved.entries[0]).toMatchObject({ rid: omitted.rid, planned: omitted.planned, target: omitted.target })
    expect(saved.entries.map(e => e.sets[0].r)).toEqual([7, 12, 9])
  })

  it('does not revive a recovered row deleted in the editor after sync forgot its gap', () => {
    const visible = exposure('visible', 8, true, SQUAT)
    const S = stateFor([exposure('omitted', 12), visible])
    const draft = editCompletedSession(S, 'order')
    S.workouts = stateFor([visible]).workouts
    expect(tick(S, 'omitted')).toBe(true)
    expect(order(draft)).toEqual(['omitted', 'visible'])
    draft.entries[0].sets.shift()
    draft.entries[1].sets[0].r = 9

    const saved = saveWorkoutEdit(S, 40)
    expect(tick(S, 'omitted', BENCH, { r: 7, at: 50 })).toBe(false)
    expect(order(saved)).toEqual(['visible'])
    expect(saved.entries[0].sets[0].r).toBe(9)
  })

  it('does not reopen a consumed occurrence explicitly deleted in the saved copy', () => {
    const S = stateFor([exposure('first', 12), exposure('later', 6, true)])
    const remote = structuredClone(S)
    const active = editCompletedSession(S, 'order')
    active.entries[0].sets[0].r = 9
    expect(tick(remote, 'first')).toBe(true)
    editCompletedSession(remote, 'order').entries.shift()
    saveWorkoutEdit(remote, 30)
    S.workouts = remote.workouts
    const saved = saveWorkoutEdit(S, 40)
    expect(saved.adpDeferred).toMatchObject([{ removed: true, sets: [{ sid: 'first' }, { sid: 'firstb' }] }])
    expect(tick(S, 'first')).toBe(false)
    expect(order(saved)).toEqual(['later'])
  })

  it.each(['delete', 'untick'])('does not give a visible SID a second owner when a stale Save wins over a remote %s', change => {
    let S = stateFor([exposure('first', 12, true), exposure('omitted', 10), exposure('later', 6, true)])
    const remote = structuredClone(S)
    editCompletedSession(S, 'order').entries[1].sets[0].r = 9
    const remoteDraft = editCompletedSession(remote, 'order')
    if (change === 'delete') remoteDraft.entries.shift()
    else remoteDraft.entries[0].sets[0].done = false
    saveWorkoutEdit(remote, 30)
    S.workouts = remote.workouts
    S = convertStateUnit(S, 'lb')
    const saved = saveWorkoutEdit(S, 40)
    expect(order(saved)).toEqual(['first', 'later'])
    expect(saved.entries.map(e => e.sets[0].r)).toEqual([12, 9])
    expect(saved.adpDeferred.map(e => [e.position, e.sets[0].sid])).toEqual([[1, 'omitted']])
    expect(tick(S, 'first')).toBe(true)
    expect(tick(S, 'omitted')).toBe(true)
    expect(order(saved)).toEqual(['first', 'omitted', 'later'])
  })

  it('keeps a remote-only SID blocked when the stale editor retains the rest of its occurrence', () => {
    const S = stateFor([exposure('first', 12, true), exposure('later', 6, true)])
    const remote = structuredClone(S)
    editCompletedSession(S, 'order').entries[1].sets[0].r = 9
    const remoteDraft = editCompletedSession(remote, 'order')
    remoteDraft.entries[0].sets.push({ sid: 'remote-only', done: false })
    saveWorkoutEdit(remote, 20)
    editCompletedSession(remote, 'order').entries[0].sets[0].done = false
    saveWorkoutEdit(remote, 30)
    S.workouts = remote.workouts
    const saved = saveWorkoutEdit(S, 40)
    expect(saved.adpDeferred).toMatchObject([{ id: BENCH, removed: true, sets: [{ sid: 'remote-only' }] }])
    expect(tick(S, 'first')).toBe(true)
    expect(tick(S, 'remote-only')).toBe(false)
    expect(order(saved)).toEqual(['first', 'later'])
  })

  it('does not guess an owner when a synced copy contains conflicting claims to the consumed SID', () => {
    const S = stateFor([exposure('first', 12), exposure('later', 6, true)])
    const remote = structuredClone(S)
    editCompletedSession(S, 'order').entries[0].sets[0].r = 9
    expect(tick(remote, 'first')).toBe(true)
    remote.workouts[0].entries[1].sets.push({ ...remote.workouts[0].entries[0].sets[0], r: 10 })
    S.workouts = remote.workouts
    const saved = saveWorkoutEdit(S, 40)
    expect(tick(S, 'first')).toBe(false)
    expect(order(saved)).toEqual(['later'])
  })

  it('keeps the remote untick and corrected anchor after mirroring a stale tick and undoing an unrelated edit', () => {
    const S = stateFor([exposure('first', 12, true), exposure('other', 8, true, SQUAT)])
    tick(S, 'first', BENCH, { at: 2 })
    tick(S, 'firstb')
    const remote = structuredClone(S)
    const draft = editCompletedSession(S, 'order')
    draft.entries[1].sets[0].r = 9
    Object.assign(editCompletedSession(remote, 'order').entries[0].sets[0], { done: false, eat: 70 })
    saveWorkoutEdit(remote, 70)
    expect(tick(remote, 'firstb', BENCH, { w: 35, r: 6, at: 80 })).toBe(true)
    S.workouts = remote.workouts

    tick(S, 'firstb')
    expect(draft.entries[0].sets[1]).toMatchObject({ sid: 'firstb', w: 35, r: 6, at: 80, done: true })
    draft.entries[1].sets[0].r = 8
    const unchanged = editChangesNothing(S)
    expect(saveWorkoutEdit(S, 90).entries[0].sets).toMatchObject([
      { sid: 'first', done: false, eat: 70 }, { sid: 'firstb', done: true, w: 35, r: 6, at: 80, adpAnchor: true },
    ])
    expect(unchanged).toBe(true)
  })
})

describe('ADP deferred exposure recovery', () => {
  const id = '0017'
  const cfg = { id, prog: 'adp', sets: 2, reps: 12, repsMin: 8, weight: 30, inc: 2.5 }
  const planned = { ...cfg, policy: 'adp', first: false }
  const exposure = (sid, rid = 'r') => ({ id, rid, target: { ...cfg }, planned: { ...planned }, sets: [
    { sid, w: 30, r: 12, done: false }, { sid: sid + 'b', w: 30, r: 12, done: false },
  ] })
  const finished = (entries) => buildCompletedWorkout({
    id: 'late-adp', d: '2026-12-01', start: 1, routineIds: ['r'], adpBw: 80, entries,
  }, { end: 2 })
  const other = { id: SQUAT, sets: [{ w: 60, r: 8, done: true }] }
  const tick = (s, sid, entryIdx = 0, extra = {}) => patchSetIn(s,
    { wid: 'late-adp', exId: id, sid, entryIdx, setIdx: 0 },
    { w: 30, r: 14, rir: 2, unit: 'kg', done: true, at: 3, ...extra })

  it('recovers the known omitted exercise without counting its empty rows as history', () => {
    const w = finished([exposure('first'), other])
    const S = { unit: 'kg', workouts: [w] }
    expect(w.entries.map(e => e.id)).toEqual([SQUAT])
    expect(nextAdpPrescription(S, cfg, { id: 'r' }).weight).toBe(30)
    expect(tick(S, 'first')).toBe(true)
    expect(w.entries.map(e => e.id)).toEqual([id, SQUAT])
    expect(w.entries[0]).toMatchObject({ rid: 'r', planned, target: cfg })
    expect(w.entries[0].sets[0]).toMatchObject({ sid: 'first', w: 30, r: 14, done: true, adpAnchor: true })
    expect(w.adpBw).toBe(80)
    expect(nextAdpPrescription(S, cfg, { id: 'r' }).weight).toBe(25)
    expect(tick(S, 'first')).toBe(true)
    expect(w.entries).toHaveLength(2)
    expect(w).not.toHaveProperty('adpDeferred')
  })

  it('restores the exact occurrence after compaction even with a duplicate exercise id', () => {
    const later = exposure('later', 'other')
    later.sets[0].done = true
    const w = finished([exposure('first'), other, later])
    const S = { unit: 'kg', workouts: [w] }
    const before = structuredClone(w.entries[1])
    expect(tick(S, 'first')).toBe(true)
    expect(w.entries.map(e => e.rid)).toEqual(['r', undefined, 'other'])
    expect(w.entries[2]).toEqual(before)
  })

  it('does not restore an omitted occurrence for a new unknown sid merely by exercise or position', () => {
    const w = finished([exposure('first'), other])
    const S = { unit: 'kg', workouts: [w] }
    expect(tick(S, 'unknown')).toBe(true)
    expect(w.entries.find(e => e.id === id)).not.toHaveProperty('planned')
    expect(w.entries.find(e => e.id === id).sets[0]).not.toHaveProperty('adpAnchor')
  })

  it('restores a known removed active occurrence, not the current freestyle builder', () => {
    const old = exposure('first')
    const S = { unit: 'kg', active: { id: 'late-adp', adpBw: 80, entries: [old, other] } }
    deferActiveAdpEntry(S.active, old)
    S.active.entries.shift()
    const build = () => { throw new Error('historical context must not use current config') }
    expect(ensureWatchSet(S, { exId: id, sid: 'first', entryIdx: 0, setIdx: 0 }, build,
      { w: 30, r: 14, done: true, unit: 'kg' })).toBe(true)
    expect(S.active.entries[1]).toMatchObject({ rid: 'r', planned })
    expect(S.active.entries[1].sets[0]).toMatchObject({ sid: 'first', w: 30, r: 14, done: true })
    expect(S.active).not.toHaveProperty('adpDeferred')
  })

  it('does not recover a late tick from the draft when the workout was deleted', () => {
    const w = finished([exposure('gap'), other])
    const S = { unit: 'kg', workouts: [w] }
    editCompletedSession(S, w.id)
    S.workouts = []
    expect(tick(S, 'gap')).toBe(false)
    expect(S.active.entries.map(e => e.id)).toEqual([SQUAT])
    expect(() => saveWorkoutEdit(S)).toThrow(/deleted/)
    expect(deleteEditedWorkout(S)).toBe(false)
    expect(S.workouts).toEqual([])
  })

  it('rejects a sid shared between a visible and deferred occurrence', () => {
    const first = exposure('collision')
    first.sets[0].done = true
    const w = finished([first, exposure('collision', 'other')])
    const S = { unit: 'kg', workouts: [w] }
    const before = structuredClone(w)
    expect(tick(S, 'collision')).toBe(false)
    expect(w).toEqual(before)
  })

  it('does not dispatch a mounted tick with a conflicting exact sid', () => {
    const active = { id: 'late-adp', entries: [exposure('first'), other] }
    const S = { unit: 'kg', active }
    const calls = []
    const unbind = bindWatchActions({ setDone: (...args) => calls.push(args) })
    const unbindApp = bindWatchAppActions({ ensureSet: (...args) => calls.push(args) })
    try {
      const event = { id: 'conflict', type: 'setDone', wid: active.id, exId: SQUAT, sid: 'first', entryIdx: 1, setIdx: 0, w: 30, r: 14, unit: 'kg', at: 30 }
      expect(applyEvents([event], () => ({ S }), 40)).toEqual([event.id])
      expect(calls).toEqual([])
    } finally { unbindApp(); unbind() }
  })

  it('uses an exact after sid instead of a shifted duplicate position for a watch add', () => {
    const active = { id: 'late-adp', entries: [exposure('first'), exposure('second', 'other')] }
    const S = { unit: 'kg', active }
    expect(addWatchSet(S, { exId: id, sid: 'unknown', entryIdx: 1 })).toBe(false)
    expect(addWatchSet(S, { exId: id, sid: 'added', entryIdx: 1, after: 'first' })).toBe(true)
    expect(active.entries[0].sets.map(s => s.sid)).toEqual(['first', 'added', 'firstb'])
    expect(active.entries[1].sets.map(s => s.sid)).toEqual(['second', 'secondb'])
  })

  it('rejects a new active sid when duplicate ADP occurrences make its place ambiguous', () => {
    const active = { id: 'late-adp', entries: [exposure('first'), exposure('second', 'other')] }
    const S = { unit: 'kg', active }
    const before = structuredClone(S)
    expect(ensureWatchSet(S, { exId: id, sid: 'watch-added', entryIdx: 1, setIdx: 0 }, null,
      { w: 30, r: 14, done: true, unit: 'kg', at: 30 })).toBe(false)
    expect(S).toEqual(before)
  })

  it('keeps an omitted exact sid and frozen bodyweight through an ordinary editor save', () => {
    const w = finished([exposure('later'), other])
    const S = { unit: 'kg', workouts: [w] }
    editCompletedSession(S, w.id)
    S.active.note = 'edited'
    const saved = saveWorkoutEdit(S, 40)
    expect(saved.entries.map(e => e.id)).toEqual([SQUAT])
    expect(saved.adpDeferred).toMatchObject([{ id, planned }])
    expect(saved.adpBw).toBe(80)
    expect(tick(S, 'later')).toBe(true)
    expect(S.workouts[0].entries.map(e => e.id)).toEqual([id, SQUAT])
    expect(S.workouts[0]).not.toHaveProperty('adpDeferred')
  })

  it('does not rebuild a saved occurrence the editor explicitly deleted', () => {
    const w = finished([exposure('first'), other])
    const S = { unit: 'kg', workouts: [w] }
    expect(tick(S, 'first')).toBe(true)
    editCompletedSession(S, w.id)
    S.active.entries.shift()
    const saved = saveWorkoutEdit(S, 40)
    expect(saved.entries.map(e => e.id)).toEqual([SQUAT])
    expect(saved.adpDeferred).toMatchObject([{ id, removed: true }])
    expect(tick(S, 'first')).toBe(false)
    expect(S.workouts[0].entries.map(e => e.id)).toEqual([SQUAT])
  })

  it('keeps the remaining order when an explicit deletion precedes a deferred restore', () => {
    const first = exposure('first')
    first.sets[0].done = true
    const w = finished([first, exposure('later'), other])
    const S = { unit: 'kg', workouts: [w] }
    editCompletedSession(S, w.id)
    S.active.entries.shift()
    const saved = saveWorkoutEdit(S, 40)
    expect(saved.entries.map(e => e.id)).toEqual([SQUAT])
    expect(saved.adpDeferred).toHaveLength(2)
    expect(saved.adpDeferred[1]).toMatchObject({ id, removed: true })
    expect(tick(S, 'later', 1)).toBe(true)
    expect(S.workouts[0].entries.map(e => e.id)).toEqual([id, SQUAT])
  })

  it('refuses a new sid when duplicate saved ADP occurrences hide a compacted slot', () => {
    const first = exposure('first')
    first.sets[0].done = true
    const later = exposure('later', 'other')
    later.sets[0].done = true
    const unchecked = { ...other, sets: other.sets.map(set => ({ ...set, done: false })) }
    const w = finished([unchecked, first, later])
    const S = { unit: 'kg', workouts: [w] }
    expect(w.entries.map(e => e.rid)).toEqual(['r', 'other'])
    const before = structuredClone(w)
    expect(tick(S, 'watch-added-for-a', 1, { r: 14 })).toBe(false)
    expect(w).toEqual(before)
  })

  it('refuses a repeated sid inside one deferred occurrence', () => {
    const e = exposure('dup')
    e.sets = [{ sid: 'dup', w: 30, r: 12, done: false }, { sid: 'dup', w: 30, r: 12, done: false }]
    const w = finished([e, other])
    const S = { unit: 'kg', workouts: [w] }
    const before = structuredClone(w)
    expect(tick(S, 'dup')).toBe(false)
    expect(w).toEqual(before)
  })

  it('refuses a sid repeated across saved rows', () => {
    const e = exposure('first')
    e.sets[0].done = true
    e.sets[1].sid = 'first'
    const w = finished([e, other])
    const S = { unit: 'kg', workouts: [w] }
    const before = structuredClone(w)
    expect(tick(S, 'first')).toBe(false)
    expect(w).toEqual(before)
  })

  it('refuses a sid that contradicts the event exercise', () => {
    const named = { ...other, sets: other.sets.map(set => ({ ...set, sid: 'other' })) }
    const w = finished([exposure('first'), named])
    const S = { unit: 'kg', workouts: [w] }
    const before = structuredClone(w)
    expect(patchSetIn(S, { wid: w.id, exId: id, sid: 'other', entryIdx: 0, setIdx: 0 },
      { w: 30, r: 14, done: true, unit: 'kg', at: 3 })).toBe(false)
    expect(w).toEqual(before)
  })

  it('keeps an unlogged swapped occurrence available by its old sid, not the replacement', () => {
    const old = exposure('first')
    const active = { id: 'late-adp', adpBw: 80, entries: [old, other] }
    swapActiveExercise(active, 0, { id: SQUAT, sets: [{ sid: 'new', done: false }] })
    const S = { unit: 'kg', active }
    const before = structuredClone(active.entries[0])
    expect(ensureWatchSet(S, { exId: id, sid: 'first', entryIdx: 0, setIdx: 0 }, null,
      { w: 30, r: 14, done: true, unit: 'kg' })).toBe(true)
    expect(active.entries[0]).toEqual(before)
    expect(active.entries[2]).toMatchObject({ id, rid: 'r', planned })
  })

  it('rejects a legacy positional tick when an omitted duplicate makes it ambiguous', () => {
    const later = exposure('later', 'other')
    later.sets[0].done = true
    const w = finished([exposure('first'), later])
    const S = { unit: 'kg', workouts: [w] }
    const before = structuredClone(w)
    expect(tick(S, null)).toBe(false)
    expect(w).toEqual(before)
  })

  it('restores multiple omitted entries in original order regardless of delivery order', () => {
    const w = finished([exposure('first'), other, exposure('last', 'other')])
    const S = { unit: 'kg', workouts: [w] }
    expect(tick(S, 'last', 2)).toBe(true)
    expect(tick(S, 'first')).toBe(true)
    expect(w.entries.map(e => e.rid)).toEqual(['r', undefined, 'other'])
    expect(w).not.toHaveProperty('adpDeferred')
  })

  it('does not consume a known side occurrence for a scalar or mismatched exercise tick', () => {
    const e = exposure('first')
    const side = () => ({ w: null, r: null, done: false })
    e.target.side = true
    e.sets[0].sides = { L: side(), R: side() }
    const w = finished([e, other])
    const S = { unit: 'kg', workouts: [w] }
    editCompletedSession(S, w.id)
    const before = structuredClone(S)
    expect(tick(S, 'first')).toBe(false)
    expect(patchSetIn(S, { wid: w.id, exId: SQUAT, sid: 'first', setIdx: 0 }, { w: 30, r: 8, done: true, unit: 'kg' })).toBe(false)
    expect(S).toEqual(before)
    expect(patchSetIn(S, { wid: w.id, exId: id, sid: 'first', side: 'L', setIdx: 0 }, { w: 30, r: 8, done: true, unit: 'kg' })).toBe(true)
    S.active.entries[0].sets[0].sides.L.r = 7
    expect(w.entries[0].sets[0].sides.L).toMatchObject({ w: 30, r: 8, done: true })
    expect(w.entries[0].sets[0].done).toBe(false)
  })

  it('preserves per-entry exclusions without excluding a known eligible late occurrence', () => {
    const w = finished([exposure('first'), { ...other, noProg: true }])
    const S = { unit: 'kg', workouts: [w] }
    expect(w).not.toHaveProperty('excludeFromProgression')
    expect(tick(S, 'first')).toBe(true)
    expect(w.entries[1].noProg).toBe(true)
    expect(nextAdpPrescription(S, cfg, { id: 'r' }).weight).toBe(25)
  })

  it('keeps a formerly removed occurrence out when the whole active session is excluded', () => {
    const old = exposure('first')
    const active = { id: 'late-adp', d: '2026-12-01', adpBw: 80, noProg: true, entries: [{ ...other, noProg: true }] }
    deferActiveAdpEntry(active, old)
    const w = buildCompletedWorkout(active, { end: 2 })
    const S = { unit: 'kg', workouts: [w] }
    expect(w.excludeFromProgression).toBe(true)
    expect(tick(S, 'first')).toBe(true)
    expect(w.entries.find(e => e.id === id).noProg).toBe(true)
    expect(nextAdpPrescription(S, cfg, { id: 'r' }).weight).toBe(30)
  })

  it('refuses to append a watch set to the wrong visible duplicate', () => {
    const first = exposure('first')
    const active = { id: 'late-adp', entries: [first, exposure('later')] }
    deferActiveAdpEntry(active, first)
    active.entries.shift()
    const S = { unit: 'kg', active }
    expect(addWatchSet(S, { exId: id, sid: 'wrong', entryIdx: 0, after: 'first' })).toBe(false)
    expect(addWatchSet(S, { exId: id, sid: 'right', entryIdx: 0, after: 'later' })).toBe(true)
    expect(active.entries[0].sets.map(s => s.sid)).toEqual(['later', 'right', 'laterb'])
  })

  it('keeps deferred context added by sync while the history editor is open', () => {
    const w = finished([other])
    const S = { unit: 'kg', workouts: [w] }
    editCompletedSession(S, w.id)
    S.active.note = 'edited'
    S.workouts[0].adpDeferred = finished([exposure('remote'), other]).adpDeferred
    const saved = saveWorkoutEdit(S, 40)
    expect(saved.adpDeferred[0].sets[0].sid).toBe('remote')
    expect(tick(S, 'remote')).toBe(true)
    expect(saved.entries[0].sets[0]).toMatchObject({ sid: 'remote', done: true })
  })

  it.each([false, true])('keeps deferred context with the entries that win a concurrent merge (delete wins %s)', deleteWins => {
    const first = exposure('first')
    first.sets[0].done = true
    const w = finished([first, other])
    const prior = { unit: 'kg', workouts: [w], _ts: 1 }
    const A = structuredClone(prior), B = structuredClone(prior)
    editCompletedSession(A, w.id)
    A.active.entries.shift()
    saveWorkoutEdit(A, deleteWins ? 4 : 2)
    A._ts = stampChange(prior, A, deleteWins ? 4 : 2)
    B.workouts[0].entries[1].sets[0].r = 9
    stampWorkout(B.workouts[0], 3)
    B._ts = stampChange(prior, B, 3)
    const merged = mergeStates(A, B)
    expect(mergeStates(B, A).workouts).toEqual(merged.workouts)
    expect(merged.workouts[0].entries.some(e => e.id === id)).toBe(!deleteWins)
    expect(tick(merged, 'first', 0, { at: 50 })).toBe(!deleteWins)
  })

  it('keeps the consumed context out when a stale copy syncs back', () => {
    const w = finished([exposure('first'), other])
    const prior = { unit: 'kg', workouts: [w], _ts: 1 }
    const S = JSON.parse(JSON.stringify(prior))
    expect(tick(S, 'first')).toBe(true)
    stampWorkout(S.workouts[0], 2)
    S._ts = stampChange(prior, S, 2)
    const merged = mergeStates(S, { ...prior, _ts: 3 })
    expect(merged.workouts[0]).not.toHaveProperty('adpDeferred')
    expect(merged.workouts[0].entries[0].sets[0]).toMatchObject({ sid: 'first', w: 30, r: 14, done: true })
    expect(tick(merged, 'first')).toBe(true)
    expect(merged.workouts[0].entries).toHaveLength(2)
  })

  it('uses the recovered reps and frozen bodyweight despite a later weigh-in', () => {
    const e = exposure('first')
    const w = finished([e, other])
    const S = { unit: 'kg', workouts: [w], bodyweight: [{ d: '2026-12-02', w: 110 }] }
    expect(tick(S, 'first', 0, { r: 12, rir: 0 })).toBe(true)
    expect(w.entries[0].sets[0]).toMatchObject({ r: 12, rir: 0 })
    expect(w.adpBw).toBe(80)
    expect(buildPlannedEntry(S, cfg, { id: 'r' }).target.weight).toBe(27.5)
  })

  it('does not create a frozen ADP plan from a current freestyle builder for an unknown active occurrence', () => {
    const S = { unit: 'kg', active: { id: 'late-adp', entries: [other], adpBw: 80 }, routines: [{ id: 'r', ex: [cfg] }] }
    expect(ensureWatchSet(S, { exId: id, sid: 'unknown', entryIdx: 0, setIdx: 0 },
      exId => buildSessionEntry(S, exId, pickedExerciseConfig(exId, undefined, S), null, null),
      { w: 30, r: 14, done: true, unit: 'kg' })).toBe(true)
    expect(S.active.entries[1]).not.toHaveProperty('planned')
    expect(S.active.entries[1].sets.find(r => r.sid === 'unknown')).toMatchObject({ w: 30, r: 14, done: true })
  })

  it('keeps original planned load and bodyweight consistent across a profile unit change', () => {
    const w = finished([exposure('first'), other])
    const S = convertStateUnit({ unit: 'kg', workouts: [w] }, 'lb')
    expect(tick(S, 'first')).toBe(true)
    const restored = S.workouts[0].entries.find(e => e.id === id)
    expect(restored.planned.weight).toBe(convertStoredLoad({ unit: 'kg' }, id, 30, 'kg', 'lb'))
    expect(restored.sets[0].w).toBe(restored.planned.weight)
    expect(S.workouts[0].adpBw).toBeCloseTo(176.37, 1)
  })

  it.each([
    ['kg', 'lb', 80, 30, 66.1387, 2.5, 5, 25],
    ['lb', 'kg', 176.4, 30, 13.6078, 5, 2.5, 20],
  ])('restores tagged %s evidence on a %s profile and reads it on the pinned grid',
    (from, to, bw, load, storedLoad, inc, storedInc, next) => {
      const plan = { ...planned, weight: load, inc }
      const w = buildCompletedWorkout({ id: 'w', d: '2026-12-01',
        adpBw: { value: bw, unit: from }, entries: [{ ...exposure('first'), target: plan, planned: plan }, other],
      }, { unit: from })
      const S = { unit: to, exUnit: { [id]: { unit: from } }, workouts: [w],
        bodyweight: [{ d: '2026-12-01', w: 200 }] }
      expect(w.adpDeferred[0].adpUnit).toBe(from)
      expect(patchSetIn(S, { wid: 'w', exId: id, sid: 'first' },
        { w: load, unit: from, r: 14, rir: 2, done: true, at: 3 })).toBe(true)
      const entry = w.entries[0]
      expect(entry.planned).toMatchObject({ weight: storedLoad, inc: storedInc })
      expect(entry.sets[0]).toMatchObject({ sid: 'first', w: storedLoad, r: 14, rir: 2, adpAnchor: true })
      expect(entry).not.toHaveProperty('adpUnit')
      expect(w).not.toHaveProperty('adpDeferred')
      expect(nextAdpPrescription(S, { ...cfg, weight: storedLoad, inc: storedInc }, { id: 'r' }).weight).toBe(next)
    })
})
