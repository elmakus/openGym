// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { buildSnapshot, patchSetIn } from './watch-sync.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { nextAdpPrescription, stampAdpAnchor } from './progression.js'
import { buildSessionEntries } from './session-start.js'
import { estimatedOpeningLoad, estimatedRepsForRow } from './reps-forecast.ts'
import { registerCustom } from './exercises.js'

it('does not estimate an opening load from a substitute for a removed first work row', () => {
  const id = '0861'
  const target = { id, mode: 'reps', sets: 2, reps: 12, repsMin: 8 }
  const start = Date.UTC(2026, 11, 4, 12)
  const saved = [1, 2].map(days => ({
    id: 'past-' + days, start: start - days * 86400000,
    entries: [{ id, target, sets: [{ sid: 'other', w: 50, r: 10, done: true }] }],
  }))
  const S = { unit: 'kg', active: { start }, workouts: saved }
  expect(estimatedOpeningLoad(S, target, 10)).toBe(50)
  const withProvenance = saved.map(w => ({ ...w, entries: [{ ...w.entries[0], adpFirstSid: 'removed' }] }))
  expect(estimatedOpeningLoad({ ...S, workouts: withProvenance }, target, 10)).toBeNull()
})

it.each(['each', 'total'])('uses recorded %s loads for bells but not after a custom lift changes to a barbell', dbLoad => {
  const id = 'c-bell-press'
  const custom = { id, n: 'Press', bp: 'chest', eq: 'dumbbell', custom: true }
  const slot = { id, prog: 'adp', sets: 1, reps: 12, repsMin: 8, weight: 20, inc: 2.5 }
  const routine = { id: 'r', ex: [slot] }
  const bells = { ...routine, ex: [{ ...slot, dbLoad }] }
  const start = Date.UTC(2026, 11, 4, 12)
  const S = { unit: 'kg', routines: [routine], workouts: [] }
  registerCustom([custom])
  try {
    const [bell] = buildSessionEntries(S, bells)
    Object.assign(bell.sets[0], { done: true, r: 15, rir: 2 })
    S.workouts = [2, 1].map(d => buildCompletedWorkout({
      id: 'prior-' + d, start: start - d * 86400000, routineIds: ['r'], entries: [bell],
    }, { end: start - d * 86400000 + 60000 }))
    const before = structuredClone(S.workouts)
    const opening = r => {
      const entries = buildSessionEntries(S, r)
      const active = { id: 'next', start, routineIds: ['r'], entries }
      return [entries[0].sets[0].w, estimatedRepsForRow({ ...S, active }, 0, 0)]
    }
    expect(opening(bells)).toEqual([22.5, 11])
    registerCustom([{ ...custom, eq: 'barbell' }])
    expect(opening(routine)).toEqual([20, null])
    expect(opening({ ...routine, ex: [{ ...slot, weight: 0 }] })).toEqual([0, null])
    expect(S.workouts).toEqual(before)
  } finally { registerCustom([]) }
})

it('keeps ADP prescription and completed facts independent of a revealed watch forecast', () => {
  const id = '0861'
  const target = { mode: 'reps', sets: 1, reps: 12, repsMin: 8, weight: 60 }
  const planned = { ...target, policy: 'adp' }
  const entry = (w, r, done) => ({ id, target, planned, sets: [{ sid: 'a', w, r, done }] })
  const start = Date.UTC(2026, 11, 4, 12)
  const S = {
    unit: 'kg', routines: [], restSec: 90,
    wc: { hideSuggestedReps: true },
    workouts: [1, 2].map(days => ({
      id: 'history-' + days, start: start - days * 86400000,
      d: '2026-12-0' + (4 - days), entries: [entry(60, 15, true)],
    })),
    active: { id: 'current', d: '2026-12-04', start, entries: [entry(65, 8, false)] },
  }
  const before = structuredClone(S)
  const shown = buildSnapshot(S).active.entries[0].sets[0]
  expect(shown).toMatchObject({ sid: 'a', w: 65, r: 8, hideR: true, forecastR: 12 })
  expect(S).toEqual(before)
  const actual = shown.forecastR + 1
  const where = { wid: 'current', exId: id, entryIdx: 0, setIdx: 0, sid: 'a' }
  const finish = (state, r, blankR = false) => {
    expect(patchSetIn(state, where, { w: 65, unit: 'kg', r, done: true, at: start + 60000 }, null, { blankR })).toBe(true)
    stampAdpAnchor(state.active.entries[0])
    return buildCompletedWorkout(state.active, { end: start + 120000, unit: 'kg' })
  }
  const forecastLog = finish(structuredClone(S), actual)
  const manual = structuredClone(S)
  manual.wc.hideSuggestedReps = false
  expect(buildSnapshot(manual).active.entries[0].sets[0]).not.toHaveProperty('forecastR')
  const manualLog = finish(manual, actual)
  expect(forecastLog).toEqual(manualLog)
  const fact = forecastLog.entries[0].sets[0]
  expect(fact).toMatchObject({ w: 65, r: 13, done: true })
  for (const key of ['forecastR', 'rir', 'rpe', 'adpUnverified']) expect(fact).not.toHaveProperty(key)
  const cfg = { ...target, id, prog: 'adp' }
  const next = log => nextAdpPrescription({ ...S, active: null, workouts: [...S.workouts, log] }, cfg, null)
  expect(next(forecastLog)).not.toBeNull()
  expect(next(forecastLog)).toEqual(next(manualLog))
  const blank = finish(structuredClone(S), 0, true).entries[0].sets[0]
  expect(blank).toMatchObject({ w: 65, r: 0, done: true })
  expect(blank.adpAnchor).not.toBe(true)
})
