// @vitest-environment happy-dom
// An exercise in a weight unit of its own (#657) on the Apple Watch and the Lock Screen: sent in
// that unit with the unit named, and what the watch logs is stored in the profile's.
import { beforeEach, describe, expect, it } from 'vitest'
import { applyEvents, bindWatchAppActions, buildSnapshot, patchSetIn, _resetWatchSync } from './watch-sync.js'
import { buildLiveActivity } from './live-activity.js'
import { withExUnit } from './ex-unit.js'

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
