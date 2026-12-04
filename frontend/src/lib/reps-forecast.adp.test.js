// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { buildSnapshot, patchSetIn } from './watch-sync.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { nextAdpPrescription, stampAdpAnchor } from './progression.js'

it('keeps ADP prescription and completed facts independent of a revealed watch forecast', () => {
  const id = '0861'
  const target = { mode: 'reps', sets: 1, reps: 12, repsMin: 8, weight: 60 }
  const planned = { ...target, policy: 'adp', adpGoal: null }
  const entry = (w, r, done) => ({ id, target, planned, sets: [{ sid: 'a', w, r, done }] })
  const start = Date.UTC(2026, 11, 4, 12)
  const S = {
    unit: 'kg', targetRirEnabled: false, routines: [], restSec: 90,
    wc: { hideSuggestedRepsWatches: true },
    workouts: [1, 2].map(days => ({
      id: 'history-' + days, start: start - days * 86400000,
      d: '2026-12-0' + (4 - days), entries: [entry(60, 15, true)],
    })),
    active: { id: 'current', d: '2026-12-04', start, entries: [entry(65, 8, false)] },
  }
  const before = structuredClone(S)
  const shown = buildSnapshot(S).active.entries[0].sets[0]
  expect(shown).toMatchObject({ sid: 'a', w: 65, r: 8, hideR: true, forecastR: 14 })
  expect(S).toEqual(before)
  const actual = shown.forecastR - 1
  const where = { wid: 'current', exId: id, entryIdx: 0, setIdx: 0, sid: 'a' }
  const finish = (state, r, blankR = false) => {
    expect(patchSetIn(state, where, { w: 65, unit: 'kg', r, done: true, at: start + 60000 }, null, { blankR })).toBe(true)
    stampAdpAnchor(state.active.entries[0])
    return buildCompletedWorkout(state.active, { end: start + 120000, unit: 'kg' })
  }
  const forecastLog = finish(structuredClone(S), actual)
  const manual = structuredClone(S)
  manual.wc.hideSuggestedRepsWatches = false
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
