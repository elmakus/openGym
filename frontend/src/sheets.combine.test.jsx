// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { createRoot } from 'react-dom/client'
import { beginWorkout, addRoutineToSessionSheet } from './sheets.jsx'
import { EXDB } from './lib/exercises.js'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'

const clone = v => JSON.parse(JSON.stringify(v))
const ids = EXDB.filter(e => e.bp !== 'cardio').slice(0, 3).map(e => e.id)

function install(routines, week = {}) {
  const S = clone(DEF)
  S.routines = routines
  S.week = week
  S.active = null
  S.workouts = []
  useStore.setState({ S, user: null })
}

beforeEach(() => {
  localStorage.clear()
  useUI.setState({ sheets: [] })
  install([
    { id: 'strength', name: 'Strength', emoji: '🏋️', prog: 'off', ex: [{ id: ids[0], sets: 3, reps: 5, weight: 60 }] },
    { id: 'core', name: 'Core', emoji: '🧘', prog: 'off', ex: [{ id: ids[1], sets: 3, reps: 12, weight: 0 }, { id: ids[2], sets: 3, reps: 10, weight: 0 }] },
    { id: 'rehab', name: 'Rehab', emoji: '🩹', excludeFromProgression: true, ex: [{ id: ids[1], sets: 2, reps: 15, weight: 5 }] },
  ])
})

describe('beginWorkout with a routine-id list', () => {
  it('concatenates the routines’ entries in order, stamps rid, derives the name', () => {
    act(() => beginWorkout(['strength', 'core'], null))
    const a = useStore.getState().S.active
    expect(a.routineIds).toEqual(['strength', 'core'])
    expect(a.name).toBe('Strength + Core')
    expect(a.entries.map(e => e.rid)).toEqual(['strength', 'core', 'core'])
    expect(a).not.toHaveProperty('routineId')
    expect(a).not.toHaveProperty('excludeFromProgression')
  })

  it('a single-element list is an ordinary single-routine session', () => {
    act(() => beginWorkout(['strength'], null))
    const a = useStore.getState().S.active
    expect(a.routineIds).toEqual(['strength'])
    expect(a.name).toBe('Strength')
    expect(a.entries.every(e => e.rid === 'strength')).toBe(true)
  })

  it('an empty list is a freestyle session — no entries, no rid', () => {
    act(() => beginWorkout([], null))
    const a = useStore.getState().S.active
    expect(a.routineIds).toEqual([])
    expect(a.name).toBe('Freestyle')
    expect(a.entries).toEqual([])
  })

  it('carries a merged excluded routine’s per-entry noProg', () => {
    act(() => beginWorkout(['strength', 'rehab'], null))
    const a = useStore.getState().S.active
    expect(a.entries.find(e => e.rid === 'rehab').noProg).toBe(true)
    expect(a.entries.find(e => e.rid === 'strength').noProg).toBeUndefined()
  })

  it('drops an unknown id and de-dupes a repeat (first wins)', () => {
    act(() => beginWorkout(['core', 'gone', 'core'], null))
    expect(useStore.getState().S.active.routineIds).toEqual(['core'])
  })
})

describe('beginWorkout with leftovers first (#985)', () => {
  it('puts the exercises the last session skipped first, with their own rid, and keeps today\'s routines', () => {
    const lead = { key: 'w1', d: '2026-11-05', routines: [{ id: 'core', name: 'Core' }], ex: [{ rid: 'core', id: ids[2] }] }
    act(() => beginWorkout(['strength'], null, { lead }))
    const a = useStore.getState().S.active
    expect(a.entries.map(e => [e.id, e.rid])).toEqual([[ids[2], 'core'], [ids[0], 'strength']])
    expect(a.routineIds).toEqual(['strength'])
    expect(a.name).toBe('Strength')
  })
  it('leftovers alone are named after their routine', () => {
    const lead = { key: 'w1', d: '2026-11-05', routines: [{ id: 'core', name: 'Core' }], ex: [{ rid: 'core', id: ids[1] }] }
    act(() => beginWorkout([], null, { lead }))
    const a = useStore.getState().S.active
    expect(a.name).toBe('Core')
    expect(a.routineIds).toEqual([])
    expect(a.entries.map(e => e.id)).toEqual([ids[1]])
  })
})

describe('ADP across combined sessions and a routine added during a workout', () => {
  it('uses one frozen mode and bodyweight but independent per-slot targets', () => {
    const config = (id, rirMin, rirMax) => ({ id, sets: 3, reps: 12, repsMin: 8, weight: 30, inc: 2.5, prog: 'adp', rirMin, rirMax })
    install([
      { id: 'a', name: 'First', ex: [config('0017', 1, 3)] },
      { id: 'b', name: 'Second', ex: [config('0841', 2, 4)] },
      { id: 'c', name: 'Added', ex: [config('0025', 0, 1)] },
    ])
    const update = fn => useStore.getState().update(fn)
    const active = () => useStore.getState().S.active
    act(() => update(s => { s.targetRirEnabled = true }))
    act(() => beginWorkout(['a', 'b'], 80))
    expect(active().adpTargetRirEnabled).toBe(true)
    expect(active().adpBw).toBe(80)
    expect(active().entries.map(e => e.planned.adpGoal)).toEqual([
      { rirMin: 1, rirMax: 3 }, { rirMin: 2, rirMax: 4 },
    ])
    const original = active().entries.flatMap(e => e.sets.map(r => r.sid))
    act(() => update(s => { s.targetRirEnabled = false; s.bodyweight = [{ d: s.active.d, w: 99 }] }))
    act(() => addRoutineToSessionSheet())
    const sheet = useUI.getState().sheets.at(-1)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
      const added = [...host.querySelectorAll('.item')].find(el => el.querySelector('.tt')?.textContent === 'Added')
      expect(added).toBeTruthy()
      act(() => added.click())
      expect(active().routineIds).toEqual(['a', 'b', 'c'])
      expect(active().entries[2].planned.adpGoal).toEqual({ rirMin: 0, rirMax: 1 })
      expect(active().adpBw).toBe(80)
      expect(active().entries.slice(0, 2).flatMap(e => e.sets.map(r => r.sid))).toEqual(original)
      act(() => update(s => { s.active = null }))
      act(() => beginWorkout(['a', 'b'], 99))
      expect(active().adpTargetRirEnabled).toBe(false)
      expect(active().adpBw).toBe(99)
      expect(active().entries.map(e => e.planned.adpGoal)).toEqual([null, null])
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})
