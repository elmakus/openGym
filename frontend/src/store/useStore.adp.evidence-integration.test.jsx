// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../lib/api.js', () => ({ api: vi.fn() }))
import { DEF, useStore } from './useStore.js'
import { liveActionEvent } from '../lib/live-activity.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { adpEffectiveReps, nextAdpPrescription } from '../lib/progression.js'
import { EXDB, isAssisted } from '../lib/exercises.js'

const goal = { rirMin: 0, rirMax: 2 }
const lift = EXDB.find(e => e.eq === 'barbell' && !isAssisted(e.id)).id
const row = extra => ({ w: 50, r: 12, done: false, ...extra })
const entry = (id = '0017', policy = 'adp', sets = [row(), row()]) => ({
  id, target: { reps: 12, repsMin: 8, weight: 50, sets: 2 },
  planned: { policy, reps: 12, repsMin: 8, weight: 50, sets: 2, adpGoal: goal }, sets
})
const update = fn => useStore.getState().update(fn, false)
const state = () => useStore.getState().S
const start = e => update(s => { s.active = { id: 'w', d: '2026-12-03', start: 1000, entries: [e] } })
const activeRow = (i = 0) => state().active.entries[0].sets[i]
beforeEach(() => {
  localStorage.clear()
  useStore.setState({ S: { ...structuredClone(DEF), workouts: [], active: null, targetRirEnabled: true, effort: 'rir' } })
})

describe('ADP evidence through independent store and bridge paths', () => {
  it('uses the recorded logging-time effort even after the current setting changes', () => {
    start(entry(lift))
    expect(adpEffectiveReps({ r: 12, failure: true, adpEffort: true }, goal, false)).toBe(10)
    expect(adpEffectiveReps({ r: 12, failure: true, adpEffort: false }, goal, true)).toBe(12)
    expect(adpEffectiveReps({ r: 12, failure: true, rir: 2, adpEffort: true }, goal, false)).toBe(12)
    update(s => { Object.assign(s.active.entries[0].sets[0], { r: 8, done: true, failure: true, adpEffort: true }); s.effort = 'none' })
    expect(activeRow(1).w).toBe(45)
    const completed = buildCompletedWorkout(state().active)
    expect(completed.entries[0].sets[0].adpEffort).toBe(true)
    expect(completed.entries[0].sets[0]).not.toHaveProperty('rir')
    const cfg = { id: lift, prog: 'adp', sets: 2, reps: 12, repsMin: 8, weight: 50 }
    update(s => { s.active = null; s.workouts = [completed] })
    expect(nextAdpPrescription(state(), cfg, null).weight).toBe(45)
  })

  it('reports a known logging-time effort setting from the in-app live action, not from legacy native events', () => {
    start(entry(lift))
    expect(liveActionEvent('log', state())).toMatchObject({ effort: true })
    update(s => { s.effort = 'none' })
    expect(liveActionEvent('log', state())).toMatchObject({ effort: false })
  })
})
