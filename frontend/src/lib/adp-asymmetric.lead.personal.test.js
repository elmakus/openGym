import { describe, it, expect } from 'vitest'
import { EXDB, isAssisted } from './exercises.js'
import { applyAdpLiveWeights, nextAdpPrescription, stampAdpExposure } from './progression.js'
import { buildCompletedWorkout } from './finish-workout.js'

const id = EXDB.find(e => e.eq === 'cable' && !isAssisted(e.id)).id
const cfg = { id, prog: 'adp', sets: 3, reps: 12, repsMin: 8, weight: 50, inc: 2.5 }
const done = (w, r, at) => ({ w, r, done: true, at })
const open = (w = 50, patch = {}) => ({ w, r: 10, done: false, ...patch })
function state(rows) {
  return { unit: 'kg', lastFrom: 'compatible', workouts: [], active: { id: 'asymmetric', start: 1000,
    entries: [{ id, target: { ...cfg }, planned: { ...cfg, policy: 'adp', first: false }, sets: rows }] } }
}
function live(s) {
  stampAdpExposure(s.active, s.active, s)
  applyAdpLiveWeights(s)
  return s.active.entries[0].sets
}
function next(s) {
  const saved = buildCompletedWorkout(s.active, { end: 5000, unit: 'kg' })
  return nextAdpPrescription({ ...s, active: null, workouts: [saved] }, cfg, null, { first: false })?.weight
}
describe('H lead acceptance: real live and saved next prescription', () => {
  it.each([[14,47.5],[15,50]])('recovers first regression with later 45 × %s', (reps, expected) => {
    const s = state([done(50,6,2000), done(45,reps,3000), open()])
    expect(live(s)[2].w).toBe(expected)
    expect(next(s)).toBe(expected)
  })
  it('later exact MAX earns a next-only increase', () => {
    const s = state([done(50,10,2000), done(50,12,3000), open()])
    expect(live(s)[2].w).toBe(50)
    expect(next(s)).toBe(52.5)
  })
  it('later fatigue cannot regress, even at a lower actual load', () => {
    const s = state([done(50,10,2000), done(45,6,3000), open()])
    expect(live(s)[2].w).toBe(50)
    expect(next(s)).toBe(50)
  })
  it('later higher actual in-range load confirms live and next', () => {
    const s = state([done(50,10,2000), done(60,10,3000), open()])
    expect(live(s)[2].w).toBe(60)
    expect(next(s)).toBe(60)
  })
  it('Undo the first row removes the new correction without promoting later completed work', () => {
    const s = state([done(50,6,2000), done(45,14,3000), open()])
    live(s)
    const e = s.active.entries[0]
    e.sets[0] = { ...e.sets[0], done: false }
    const rows = live(s)
    expect(rows[1]).toMatchObject({ w: 45, r: 14, done: true })
    expect(rows[1].adpAnchor).not.toBe(true)
    expect(rows[2].w).toBe(50)
  })
  it('manual open load is unchanged by any correction', () => {
    const s = state([done(50,6,2000), done(45,14,3000), open(62.5, { weightOrigin: 'manual' })])
    expect(live(s)[2].w).toBe(62.5)
  })
  it('does not compound identical actual results and recomputes after Undo of a later raise', () => {
    const s = state([done(50,10,2000), done(50,14,3000), done(50,14,4000), open()])
    expect(live(s)[3].w).toBe(55)
    expect(live(s)[3].w).toBe(55)
    expect(next(s)).toBe(55)
    s.active.entries[0].sets[2].done = false
    expect(live(s)[3].w).toBe(55)
    s.active.entries[0].sets[1].done = false
    expect(live(s)[3].w).toBe(50)
  })
  it('preserves the missing first authority after Finish and falls back to earlier compatible history', () => {
    const old = state([done(50,10,2000)])
    live(old)
    const previous = buildCompletedWorkout(old.active, { end: 2500, unit: 'kg' })
    const s = state([open(), done(60,14,3000), open()])
    s.workouts = [previous]
    s.active.id = 'later'
    s.active.start = 2600
    live(s)
    const saved = buildCompletedWorkout(s.active, { end: 5000, unit: 'kg' })
    expect(saved.entries[0].sets[0].done).toBe(false)
    expect(saved.entries[0].sets[1]).toMatchObject({ w: 60, r: 14, done: true })
    expect(nextAdpPrescription({ ...s, active: null, workouts: [previous, saved] }, cfg, null, { first: false })?.weight).toBe(50)
  })
  it('preserves original authority after saved reordering, even when later work missed MIN', () => {
    const s = state([done(50,6,2000), done(60,6,3000), open()])
    live(s)
    const saved = buildCompletedWorkout(s.active, { end: 5000, unit: 'kg' })
    const rows = saved.entries[0].sets
    const nextFrom = () => nextAdpPrescription({ ...s, active: null, workouts: [saved] }, cfg, null, { first: false })?.weight
    expect(nextFrom()).toBe(45)
    rows.splice(0, 2, rows[1], rows[0])
    expect(nextFrom()).toBe(45)
  })
  it('keeps later earned resistance after saved reordering', () => {
    const s = state([done(50,10,2000), done(60,10,3000), open()])
    live(s)
    const saved = buildCompletedWorkout(s.active, { end: 5000, unit: 'kg' })
    const rows = saved.entries[0].sets
    rows.splice(0, 2, rows[1], rows[0])
    expect(nextAdpPrescription({ ...s, active: null, workouts: [saved] }, cfg, null, { first: false })?.weight).toBe(60)
  })
  it('deleting the original first row cannot promote the later completed row', () => {
    const old = state([done(50,10,2000)])
    live(old)
    const previous = buildCompletedWorkout(old.active, { end: 2500, unit: 'kg' })
    const s = state([done(50,6,2800), done(60,14,3000), open()])
    s.active.id = 'later'
    s.active.start = 2600
    live(s)
    const saved = buildCompletedWorkout(s.active, { end: 5000, unit: 'kg' })
    saved.entries[0].sets.shift()
    expect(nextAdpPrescription({ ...s, active: null, workouts: [previous,saved] }, cfg, null, { first: false })?.weight).toBe(50)
  })
})
