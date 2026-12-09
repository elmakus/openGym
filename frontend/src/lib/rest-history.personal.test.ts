import { expect, it } from 'vitest'
import { restIntervals } from './rest-history.ts'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'
import { retimeWorkout } from './workout-date.js'
import { copyRowAt } from './history.js'
import { freshSetSeed } from './workout-model.js'
import { mergeEntry, stampEntry } from './sync-merge.js'

const start = 1_800_000_000_000
const set = (offset: number, sec?: number) => {
  const at = start + offset * 1000
  return { at, done: true, r: 8, w: 40, ...(sec === undefined ? {} : { restPlan: { at, sec } }) }
}
const workout = (sets: ReturnType<typeof set>[]) => ({
  id: 'rest', d: '2027-01-15', start, end: start + 500_000, name: 'Training',
  entries: [{ id: '0025', sets }],
})
const values = (w: Parameters<typeof restIntervals>[0]) =>
  restIntervals(w).map(({ planned, actual, delta }) => [planned, actual, delta])

it('distinguishes deliberate zero from a legacy row or plan with a different tick', () => {
  const old = set(40)
  const mismatched = { ...set(80, 120), at: start + 85_000 }
  expect(values(workout([set(10, 0), old, mismatched, set(150)]))).toEqual([
    [0, 30, 30], [null, 45, null], [null, 65, null],
  ])
})

it('does not choose an order for tied ticks or compare against an unplaced completion', () => {
  expect(values(workout([set(10, 20), set(40), set(40), set(60, 30), set(100)]))).toEqual([[30, 40, 10]])
  expect(values(workout([set(10, 20), { ...set(30), at: NaN }, set(60)]))).toEqual([[null, 50, null]])
})

it('keeps original ticks through a date and reps correction and never compares across a deleted tick', () => {
  const original = retimeWorkout(workout([set(10, 120), set(160, 45), set(220)]), '2026-09-20', '18:00')
  const profile = { active: null, workouts: [original], unit: 'kg', exWeights: {} }
  const draft = editCompletedSession(profile, original)
  draft.entries[0].sets[0].r = 10
  const corrected = saveWorkoutEdit(profile)
  expect(corrected.entries[0].sets[0]).toMatchObject({ r: 10, at: start + 10_000 })
  expect(values(corrected)).toEqual([[120, 150, 30], [45, 60, 15]])

  editCompletedSession(profile, corrected).entries[0].sets.splice(1, 1)
  expect(values(saveWorkoutEdit(profile))).toEqual([[120, 210, null]])
})

it('keeps tick and pause evidence when merging a newer note from a stale copy', () => {
  const old = workout([set(10), set(160)])
  const saved = stampEntry(old, {
    ...workout([set(10, 120), set(160)]),
    pauses: [{ from: start + 20_000, to: start + 60_000 }],
  }, start + 200_000)
  const stale = stampEntry(old, { ...old, note: 'Corrected' }, start + 210_000)
  const merged = mergeEntry(saved, stale, true)
  expect(merged.note).toBe('Corrected')
  expect(values(merged)).toEqual([[120, 150, null]])
})

it('strips rest evidence from new rows seeded or copied from performed sets', () => {
  const completed = set(10, 120)
  for (const fresh of [freshSetSeed(completed), copyRowAt([completed], 0)[1]]) {
    expect(fresh).toMatchObject({ done: false, r: 8, w: 40 })
    expect(fresh).not.toHaveProperty('at')
    expect(fresh).not.toHaveProperty('restPlan')
  }
})
