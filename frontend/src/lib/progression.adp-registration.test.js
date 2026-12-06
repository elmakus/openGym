import { describe, expect, it } from 'vitest'
import {
  POLICIES, POLICIES_FOR, POLICY_NAME, POLICY_DESC, policyFor, nextPrescription,
} from './progression.js'
import { buildSessionEntries } from './session-start.js'

const BENCH = '0025'
const BODYWEIGHT = '0001'
const cfg = (patch = {}) => ({ id: BENCH, prog: 'adp', sets: 3, reps: 12, repsMin: 8, weight: 50, ...patch })
const state = (extra = {}) => ({ unit: 'kg', exWeights: {}, routines: [], workouts: [], week: {}, dayPlan: {}, ...extra })
const workout = (rows, patch = {}) => ({ d: '2026-01-01', entries: [{
  id: BENCH,
  target: { sets: 3, reps: 12, repsMin: 8, weight: 50 },
  planned: { policy: 'adp', sets: 3, reps: 12, repsMin: 8, weight: 50 },
  sets: rows,
  ...patch,
}] })

describe('ADP native policy registration', () => {
  it('is selectable for rep work with a name and explanation, never for time or cardio', () => {
    expect(POLICIES).toContain('adp')
    expect(POLICIES_FOR.reps).toContain('adp')
    expect(POLICIES_FOR.time).not.toContain('adp')
    expect(POLICIES_FOR.cardio).not.toContain('adp')
    expect(POLICY_NAME.adp).toBe('Autoregulated double progression')
    expect(POLICY_DESC.adp).toBeTruthy()
    expect(POLICY_DESC.adp).not.toMatch(/—/)
    expect(policyFor(cfg(), null, 'reps')).toBe('adp')
    expect(policyFor({ ...cfg(), mode: 'time', sec: 30 }, null, 'time')).toBe('off')
    expect(policyFor({ ...cfg(), mode: 'cardio', min: 20 }, null, 'cardio')).toBe('off')
  })

  it('keeps working on a supported loaded first set', () => {
    const S = state({ workouts: [workout([
      { w: 50, r: 12, rir: 2, done: true },
      { w: 50, r: 10, rir: 2, done: true },
      { w: 50, r: 9, rir: 2, done: true },
    ])] })
    expect(nextPrescription(S, cfg(), null)).toMatchObject({ policy: 'adp', kind: 'up', weight: 52.5 })
  })

  it('falls back to off, without an ADP plan, on unsupported exercises and set plans', () => {
    const S = state({ workouts: [workout([{ w: 50, r: 12, rir: 2, done: true }])] })
    const unsupported = [
      { ...cfg({ id: BODYWEIGHT, weight: 0 }) },
      { ...cfg(), backoff: true },
      { ...cfg(), pyramid: [12, 8, 6] },
      { ...cfg(), intensifier: { type: 'restpause', totalReps: 15, restSec: 15 } },
      { ...cfg(), bands: ['red'] },
    ]
    for (const c of unsupported) expect(nextPrescription(S, c, null)).toMatchObject({ policy: 'off', kind: 'off' })
    const [entry] = buildSessionEntries(state(), {
      id: 'r', name: 'Bodyweight', prog: 'adp', ex: [{ id: BODYWEIGHT, sets: 3, reps: 12, weight: 0 }],
    })
    expect(entry.planned.policy).toBe('off')
  })

})
