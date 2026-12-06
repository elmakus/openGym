// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../lib/api.js', () => ({ api: vi.fn() }))
import { DEF, useStore } from './useStore.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { nextAdpPrescription } from '../lib/progression.js'
import { EXDB, isAssisted } from '../lib/exercises.js'

const lift = EXDB.find(e => e.eq === 'barbell' && !isAssisted(e.id)).id
const update = fn => useStore.getState().update(fn, false)
const state = () => useStore.getState().S
beforeEach(() => {
  localStorage.clear()
  useStore.setState({ S: { ...structuredClone(DEF), workouts: [], active: null, effort: 'rir' } })
})

describe('ADP evidence from logging through the next exposure', () => {
  it.each([{}, { rir: 0 }, { rpe: 9.5 }])('grades only reps and preserves the actual rating %j when effort is turned off', rating => {
    const target = { sets: 2, reps: 12, repsMin: 8, weight: 50 }
    const entry = { id: lift, target, planned: { ...target, policy: 'adp' },
      sets: [0, 1].map(() => ({ w: 50, r: 12, done: false })) }
    update(s => { s.active = { id: 'w', d: '2026-12-03', start: 1000, entries: [entry] } })
    update(s => { Object.assign(s.active.entries[0].sets[0], { r: 8, done: true, failure: true, ...rating }); s.effort = 'none' })
    expect(state().active.entries[0].sets[1].w).toBe(50)
    const completed = structuredClone(buildCompletedWorkout(state().active))
    const logged = completed.entries[0].sets[0]
    expect(logged).toMatchObject({ done: true, w: 50, r: 8, failure: true, adpAnchor: true })
    expect([logged.rir, logged.rpe]).toEqual([rating.rir, rating.rpe])
    // An older full-mode workout carries extra plan metadata beside its actual facts.
    completed.entries[0].planned.adpGoal = { rirMin: 1, rirMax: 4 }
    const cfg = { ...target, id: lift, prog: 'adp' }
    update(s => { s.active = null; s.workouts = [completed] })
    const before = structuredClone(state().workouts)
    expect(nextAdpPrescription(state(), cfg, null)).toMatchObject({ kind: 'hold', weight: 50 })
    expect(state().workouts).toEqual(before)
  })
})
