import { expect, it } from 'vitest'
import { buildSessionEntries } from './session-start.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { dropBrokenRows } from './backup-sane.js'
import { copyRoutine } from './routines.js'
import { backupSlotConfig } from './routine-backups.js'

const slot = { id: '0025', sets: 2, repsMin: 8, reps: 10, weight: 50 }

it('saves the plan of each repeated slot and only the effort logged on each set', () => {
  const routine = { id: 'r', ex: [{ ...slot }, { ...slot, sets: 1, repsMin: 4, reps: 6 }] }
  const state = { unit: 'kg', workouts: [], routines: [routine] }
  const entries = buildSessionEntries(state, routine)
  routine.ex[0].reps = 12
  Object.assign(entries[0].sets[0], { done: true, rir: 0 })
  entries[0].sets[1].done = true
  Object.assign(entries[1].sets[0], { done: true, rpe: 8.5 })

  const saved = buildCompletedWorkout({ id: 'w', d: '2026-12-03', start: 1, routineIds: ['r'], entries }, { end: 2 })
  expect(saved.entries).toMatchObject([
    { id: slot.id, planned: { sets: 2, repsMin: 8, reps: 10, first: true }, sets: [{ rir: 0 }, { done: true }] },
    { id: slot.id, planned: { sets: 1, repsMin: 4, reps: 6, first: false }, sets: [{ rpe: 8.5 }] },
  ])
  expect(saved.entries[0].sets[1]).not.toHaveProperty('rir')
  expect(saved.entries[0].sets[1]).not.toHaveProperty('rpe')
})

it('restores a backup exercise plan that can be edited independently in a routine copy', () => {
  const ex = [{ ...slot, subs: ['0043'], subCfg: { '0043': { sets: 3, reps: 8 } } }]
  const backup = JSON.stringify({ routines: [{ id: 'r', name: 'Push', ex }] })
  const { state, dropped } = dropBrokenRows(JSON.parse(backup))
  expect(dropped).toBe(0)
  const routine = state.routines[0]
  const copy = copyRoutine(routine)
  expect(copy.ex).toEqual(ex)
  copy.ex[0].subCfg['0043'].reps = 12
  expect(backupSlotConfig(routine.ex[0], '0043', state, routine.id)).toMatchObject({ id: '0043', sets: 3, reps: 8 })
})
