import { describe, expect, it } from 'vitest'
import { targetRirOf, targetRirLabel } from './target-rir.ts'
import { setWeightDecimals } from './format.js'
import { _setLangState } from './i18n-core.js'
import { plannedOf, planChanged } from './progression.js'
import { plannedConfigOf, buildSessionEntries } from './session-start.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { copyRoutine } from './routines.js'
import { backupSlotConfig } from './routine-backups.js'
import { dropBrokenRows } from './backup-sane.js'
import { buildPlanBundle, parsePlan } from './plan-share.js'

const slot = { id: '0025', sets: 2, reps: 10, weight: 50 }
const goal = { rirMin: 0, rirMax: 2 }
const state = ex => ({ unit: 'kg', workouts: [], week: {}, dayPlan: {}, exWeights: {}, customEx: [], routines: [{ id: 'r', name: 'Push', ex }] })

describe('target RIR is an optional plan, not actual effort', () => {
  it.each([[0, 0], [0, 2], [1.5, 3.5], [10, 10]])('accepts %s to %s', (rirMin, rirMax) => {
    expect(targetRirOf({ rirMin, rirMax })).toEqual({ rirMin, rirMax })
  })
  it.each([null, {}, { rirMin: 0 }, { rirMax: 2 }, { rirMin: null, rirMax: 2 },
    { rirMin: '0', rirMax: 2 }, { rirMin: -1, rirMax: 2 }, { rirMin: 3, rirMax: 2 },
    { rirMin: 0, rirMax: 11 }, { rirMin: NaN, rirMax: 2 }, { rirMin: 0, rirMax: Infinity }])('rejects invalid or absent pair %j', x => {
    expect(targetRirOf(x)).toBeNull()
  })
  it('shows RIR when logging is off and reverses the bounds for RPE', () => {
    expect(targetRirLabel(goal, 'none')).toBe('RIR 0–2')
    expect(targetRirLabel(goal, 'rpe')).toBe('RPE 8–10')
    expect(targetRirLabel({ rirMin: 0, rirMax: 0 }, 'rir')).toBe('RIR 0')
    expect(targetRirLabel({}, 'rir')).toBe('')
  })
  it.each([1, 2])('shows the prescribed decimals at weight precision %i', decimals => {
    setWeightDecimals(decimals)
    try {
      const exact = { rirMin: 1.25, rirMax: 1.25 }
      expect(targetRirLabel(exact, 'rpe')).toBe('RPE 8.75')
      expect(targetRirLabel(exact, 'rir')).toBe('RIR 1.25')
      _setLangState('de', {}, null, null)
      const close = { rirMin: 1.251, rirMax: 1.252 }
      expect(targetRirLabel(close, 'rir')).toBe('RIR 1,251–1,252')
      expect(targetRirLabel(close, 'rpe')).toBe('RPE 8,748–8,749')
    } finally {
      setWeightDecimals(1)
      _setLangState('en', null, null, null)
    }
  })
  it('keeps distinct bounds even when subtracting them from 10 would round to the same number', () => {
    expect(targetRirLabel({ rirMin: 0, rirMax: 1e-16 }, 'rpe')).toBe('RPE 9.9999999999999999–10')
  })
  it('stamps a prescribed pair without changing existing plan grading', () => {
    const old = plannedOf(slot)
    const plan = plannedOf({ ...slot, ...goal })
    expect(plan).toEqual({ ...old, ...goal })
    expect(planChanged(old, { ...slot, ...goal }, 'double')).toBe(false)
    expect(planChanged(plan, slot, 'linear')).toBe(false)
    expect(plannedOf({ ...slot, mode: 'time', sec: 30, ...goal })).not.toHaveProperty('rirMin')
  })
  it('restores the stamped plan and clears stale target values', () => {
    expect(plannedConfigOf({ target: { ...slot, ...goal }, planned: plannedOf(slot) })).not.toHaveProperty('rirMin')
    expect(plannedConfigOf({ target: slot, planned: plannedOf({ ...slot, ...goal }) })).toMatchObject(goal)
  })
  it('preserves independent slots and actual ratings in a completed workout', () => {
    const st = state([{ ...slot, ...goal }, { ...slot, rirMin: 2, rirMax: 4 }])
    const entries = buildSessionEntries(st, st.routines[0])
    expect(entries[0].planned).toMatchObject(goal)
    expect(entries[1].planned).toMatchObject({ rirMin: 2, rirMax: 4 })
    expect(entries[0].sets[0]).not.toHaveProperty('rir')
    const done = entries.map(e => ({ ...e, sets: e.sets.map(s => ({ ...s, done: true, rir: 0 })) }))
    const saved = buildCompletedWorkout({ id: 'w', d: '2026-12-03', start: 1, routineIds: ['r'], entries: done }, { end: 2 })
    expect(saved.entries[0].planned).toMatchObject(goal)
    expect(saved.entries[0].sets[0].rir).toBe(0)
    expect(saved.entries[1].planned).toMatchObject({ rirMin: 2, rirMax: 4 })
  })
  it('keeps a cardio movement prescribed in reps on shared-plan round trip', () => {
    const bundle = buildPlanBundle(state([{ id: '4918', mode: 'reps', sets: 2, reps: 10, ...goal }]), 'Reps')
    expect(parsePlan(bundle, 'lb').routines[0].ex[0]).toMatchObject({ mode: 'reps', reps: 10, ...goal })
    const withoutGoal = buildPlanBundle(state([{ id: '4918', mode: 'reps', sets: 2, reps: 10 }]), 'Reps')
    expect(parsePlan(withoutGoal, 'lb').routines[0].ex[0]).toMatchObject({ mode: 'reps', reps: 10 })
    expect(parsePlan(withoutGoal, 'lb').routines[0].ex[0]).not.toHaveProperty('rirMin')
  })
  it('round-trips through shared plans in another weight unit and strips invalid targets', () => {
    const bundle = buildPlanBundle(state([{ ...slot, ...goal }]), 'Push')
    expect(parsePlan(bundle, 'lb').routines[0].ex[0]).toMatchObject(goal)
    bundle.routines[0].ex[0].rirMax = -1
    const imported = parsePlan(bundle).routines[0].ex[0]
    expect(imported).not.toHaveProperty('rirMin')
    expect(imported).not.toHaveProperty('rirMax')
  })
})

it('preserves a healthy backup and independent copied routine, including backup exercise plans', () => {
  const st = state([{ ...slot, ...goal, subs: ['0043'], subCfg: { '0043': { sets: 2, reps: 8, rirMin: 1, rirMax: 4 } } }])
  st.targetRirEnabled = false
  const restored = dropBrokenRows(JSON.parse(JSON.stringify(st))).state
  expect(restored.targetRirEnabled).toBe(false)
  const r = restored.routines[0], copied = copyRoutine(r)
  expect(copied.ex).toEqual(r.ex)
  copied.ex[0].rirMax = 4
  expect(r.ex[0].rirMax).toBe(2)
  expect(backupSlotConfig(r.ex[0], '0043', restored, r.id)).toMatchObject({ rirMin: 1, rirMax: 4 })
})
