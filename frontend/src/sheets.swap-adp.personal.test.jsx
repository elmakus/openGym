// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { swapActiveWorkoutExercise, swapActiveWorkoutToBackup } from './sheets.jsx'
import { EXIDX } from './lib/exercises.js'
import { buildCombinedEntries } from './lib/session-merge.js'
import { stampAdpExposure } from './lib/progression.js'
import { adpStructuralFirst } from './lib/workout-model.js'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  useUI.setState({ sheets: [], timer: null, work: null })
})
afterEach(() => useUI.setState({ sheets: [] }))

it.each(['linear', 'adp'])('replaces an unstarted ADP slot under a %s routine without borrowing identity or load', prog => {
  const S = structuredClone(DEF)
  S.lastFrom = 'compatible'
  S.unit = 'kg'
  const routine = { id: 'r', name: 'Push', prog, ex: [
    { id: '0025', mode: 'reps', prog: 'adp', sets: 3, reps: 12, repsMin: 8, weight: 100, inc: 2.5, warmup: 'none' },
  ] }
  S.routines = [routine]
  const { entries, routineIds } = buildCombinedEntries(S, ['r'])
  S.active = { id: 'swap-adp', d: '2026-12-09', name: 'Push', start: Date.now(), cur: 0, entries, routineIds }
  stampAdpExposure(S.active, null, S)
  const old = S.active.entries[0]
  expect(old.planned.policy).toBe('adp')
  expect(old.adpFirstSid).toBe(adpStructuralFirst(old).sid)
  useStore.setState({ S, user: null, ready: true })
  swapActiveWorkoutExercise(0)
  const picker = useUI.getState().sheets.at(-1)
  expect(picker).toBeTruthy()
  act(() => picker.render(picker.close).props.onPick(EXIDX['0047'], true))
  const now = useStore.getState().S
  const replacement = now.active.entries[0]
  expect(replacement.id).toBe('0047')
  expect(replacement.planned).toMatchObject({ policy: 'adp', sets: 3, reps: 12, repsMin: 8 })
  expect(replacement.adpFirstSid).toBe(adpStructuralFirst(replacement).sid)
  expect(replacement.adpFirstSid).not.toBe(old.adpFirstSid)
  expect(now.routines).toEqual([routine])
  expect(replacement.sets.every(row => !row.done)).toBe(true)
})

const entry = (id, done = false) => ({ id, target: { mode: 'reps', sets: 1, reps: 5, weight: 40 }, sets: [{ w: 40, r: 5, done }] })
describe('replacement during a locked workout', () => {
  const old = '0025', next = '0047'
  const alias = '2388'
  const update = fn => useStore.getState().update(fn, false)
  const active = () => useStore.getState().S.active
  const sheetProps = () => {
    const sheet = useUI.getState().sheets.at(-1)
    return sheet.render(sheet.close).props
  }
  beforeEach(() => {
    const S = structuredClone(DEF)
    S.active = { id: 'swap-test', d: '2026-12-09', name: 'Swap test', start: Date.now(), cur: 0, entries: [] }
    useStore.setState({ S, user: null, ready: true })
    update(s => {
      const routine = { id: 'r', name: 'Push', prog: 'linear', ex: [] }
      s.routines = [routine]
      s.active.routineIds = ['r']
      s.active.entries = [{
        ...entry(old), rid: 'r', sg: 'pair',
        planned: { sets: 3, reps: 12, repsMin: 8, weight: 100, first: true, policy: 'linear' },
        target: { mode: 'reps', sets: 2, reps: 10, repsMin: 8, weight: 100, sg: 'pair', sgName: 'Pair', sgRest: 90 },
      }, { ...entry('0289', true), rid: 'r', sg: 'pair' }]
      s.workouts = [{ id: 'prior', d: '2026-08-20', start: 1, entries: [{
        ...entry(next, true), rid: 'r',
        planned: { sets: 3, reps: 12, repsMin: 8, weight: 0, first: true, policy: 'linear' },
        sets: [{ w: 25, r: 12, done: true }, { w: 25, r: 12, done: true }, { w: 25, r: 12, done: true }],
      }] }]
    })
  })

  it('rebuilds the same grouped slot from the replacement’s history and preserves another exercise’s rest', () => {
    const { workouts, routines } = useStore.getState().S
    const partner = active().entries[1]
    useUI.getState().startRest(90, 1, { forSet: 0 })
    const rest = useUI.getState().timer
    swapActiveWorkoutExercise(0)
    act(() => sheetProps().onPick(EXIDX[next], true))
    const [replacement] = active().entries
    expect(replacement).toMatchObject({ id: next, rid: 'r', sg: 'pair', target: { sgName: 'Pair', sgRest: 90 },
      planned: { first: true, sets: 3, reps: 12, repsMin: 8 } })
    expect(replacement.sets.map(row => [row.w, row.done])).toEqual([[27.5, false], [27.5, false], [27.5, false]])
    expect(active().entries[1]).toEqual(partner)
    expect(useUI.getState().timer).toBe(rest)
    expect(useStore.getState().S).toMatchObject({ workouts, routines })
  })

  it.each([
    ['completed warm-up', { w: 20, r: 5, phase: 'warmup', done: true }],
    ['completed limb', { sides: { L: { w: 40, r: 5, done: true }, R: { w: 40, r: 5, done: false } } }],
    ['partly held set', { sec: 12, planSec: 30, done: false }],
  ])('offers no replacement after a %s', (_, row) => {
    update(s => { s.active.entries[0].sets.unshift(row) })
    swapActiveWorkoutExercise(0)
    expect(useUI.getState().sheets).toHaveLength(0)
  })

  it('rejects a backup swap after work was logged', () => {
    update(s => {
      s.active.entries[0].target.subs = [next]
      s.active.entries[0].sets[0].done = true
    })
    const before = active()
    swapActiveWorkoutToBackup(0, next)
    expect(active()).toBe(before)
    expect(useUI.getState().sheets).toHaveLength(0)
  })

  it('excludes an alias already in the workout and incompatible measurement from picker and commit', () => {
    update(s => { s.active.entries[1].id = alias })
    const time = EXIDX['10438']
    swapActiveWorkoutExercise(0)
    const { onPick, filterExercise } = sheetProps()
    const before = active()
    expect(filterExercise(EXIDX[next], useStore.getState().S, 1)).toBe(false)
    expect(filterExercise(time, useStore.getState().S)).toBe(false)
    act(() => { onPick(EXIDX[next], true); onPick(time, true) })
    expect(active()).toBe(before)
  })

  it.each([
    ['the slot was replaced', s => { s.active.entries[0] = { ...entry(old), rid: 'r', sg: 'pair' } }],
    ['the slot was logged', s => { s.active.entries[0].sets[0].done = true }],
    ['the replacement was added elsewhere', s => { s.active.entries.push(entry(alias)) }],
  ])('rejects a stale confirmation when %s', (_, change) => {
    swapActiveWorkoutExercise(0)
    act(() => sheetProps().onPick(EXIDX[next]))
    const confirm = sheetProps().onConfirm
    expect(confirm).toBeTypeOf('function')
    update(change)
    const before = active()
    act(() => confirm())
    expect(active()).toBe(before)
  })
})
