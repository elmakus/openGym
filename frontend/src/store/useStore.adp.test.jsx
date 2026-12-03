// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api.js', () => ({ api: vi.fn() }))

import { DEF, useStore } from './useStore.js'
import { copyRowAt } from '../lib/history.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { patchSetIn } from '../lib/watch-sync.js'

const row = (extra = {}) => ({ w: 50, r: 12, done: false, ...extra })
const entry = (extra = {}) => ({
  id: '0025', target: { reps: 12, repsMin: 8 }, planned: { policy: 'adp', reps: 12, repsMin: 8 },
  sets: [row(), row(), row()], ...extra,
})
const update = fn => useStore.getState().update(fn, false)
const state = () => useStore.getState().S
const active = () => state().active
const anchors = e => e.sets.map((r, i) => r.adpAnchor ? i : -1).filter(i => i >= 0)
const start = entries => update(s => { s.active = { id: 'w', d: '2026-12-03', start: 1000, entries } })

beforeEach(() => {
  localStorage.clear()
  useStore.setState({ S: { ...structuredClone(DEF), workouts: [], active: null, targetRirEnabled: true } })
})

describe('ADP exposure and anchor at the real store boundary', () => {
  it('freezes the mode even for exercises added later and keeps the configured pair separate', () => {
    start([entry({ planned: { policy: 'adp', rirMin: 1, rirMax: 4 } })])
    expect(active().adpTargetRirEnabled).toBe(true)
    expect(active().entries[0].planned.adpGoal).toEqual({ rirMin: 1, rirMax: 4 })
    update(s => { s.targetRirEnabled = false; s.active.entries.push(entry()) })
    expect(active().entries[1].planned.adpGoal).toEqual({ rirMin: 0, rirMax: 2 })
    update(s => { s.active = null })
    start([entry({ planned: { policy: 'adp', rirMin: 1, rirMax: 4 } })])
    expect(active().adpTargetRirEnabled).toBe(false)
    expect(active().entries[0].planned).toMatchObject({ rirMin: 1, rirMax: 4, adpGoal: null })
  })

  it('captures the start mode even when no ADP exercise is initially present', () => {
    start([entry({ planned: { policy: 'double' } })])
    update(s => { s.targetRirEnabled = false; s.active.entries.push(entry()) })
    expect(active().entries[1].planned.adpGoal).toEqual({ rirMin: 0, rirMax: 2 })
  })

  it('keeps the first completed work row over later completions and late watch writes across reload', () => {
    start([entry({ sets: [row({ warmup: true }), row(), row(), row()] })])
    update(s => { Object.assign(s.active.entries[0].sets[2], { done: true, at: 2000, r: 10 }) })
    expect(anchors(active().entries[0])).toEqual([2])
    update(s => { Object.assign(s.active.entries[0].sets[0], { done: true, at: 1000 }) })
    const before = state()
    // Reload the stored profile, then deliver an older watch event to a skipped row.
    useStore.setState({ S: JSON.parse(localStorage.getItem('gym_state_v1')) })
    update(s => { patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 1 }, { done: true, w: 50, r: 14, at: 1500 }) })
    update(s => { Object.assign(s.active.entries[0].sets[3], { done: true, at: 3000, r: 15 }) })
    expect(anchors(active().entries[0])).toEqual([2])
    expect(before.active.entries[0].sets[1].done).toBe(false)
    expect(active().entries[0].sets.map(r => r.r)).toEqual([12, 14, 10, 15])
    const completed = buildCompletedWorkout(active(), { end: 4000 })
    expect(completed.entries[0].planned.adpGoal).toEqual({ rirMin: 0, rirMax: 2 })
    expect(anchors(completed.entries[0])).toEqual([2])
    update(s => { s.workouts = [completed]; s.active = null })
    update(s => { patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 1 }, { r: 16, at: 5000 }) })
    expect(anchors(state().workouts[0].entries[0])).toEqual([2])
    expect(state().workouts[0].entries[0].sets[1].r).toBe(16)
  })

  it('replaces an undone or removed anchor, not a merely invalid edit, and copies no marker', () => {
    start([entry()])
    update(s => { Object.assign(s.active.entries[0].sets[1], { done: true, at: 2000 }) })
    update(s => { Object.assign(s.active.entries[0].sets[0], { done: true, at: 1000 }) })
    update(s => { s.active.entries[0].sets[1].r = 0 })
    expect(anchors(active().entries[0])).toEqual([1])
    update(s => { s.active.entries[0].sets[1].done = false })
    expect(anchors(active().entries[0])).toEqual([0])
    update(s => { s.active.entries[0].sets = copyRowAt(s.active.entries[0].sets, 0) })
    expect(anchors(active().entries[0])).toEqual([0])
    expect(active().entries[0].sets[1]).not.toHaveProperty('adpAnchor')
    update(s => { s.active.entries[0].sets.splice(0, 1) })
    expect(anchors(active().entries[0])).toEqual([])
    update(s => { Object.assign(s.active.entries[0].sets[0], { done: true, at: 5000 }) })
    expect(anchors(active().entries[0])).toEqual([0])
  })

  it('does not infer historical ADP goals or mark other policies', () => {
    const e = entry({ planned: { policy: 'double' }, sets: [row({ done: true })] })
    start([e])
    expect(active().entries[0]).toEqual(e)
    update(s => { s.active = null })
    update(s => { s.active = { id: 'old', editingWorkoutId: 'old', entries: [entry({ sets: [row({ done: true })] })] } })
    expect(active()).not.toHaveProperty('adpTargetRirEnabled')
    expect(active().entries[0].planned).not.toHaveProperty('adpGoal')
    expect(anchors(active().entries[0])).toEqual([])
  })
})
