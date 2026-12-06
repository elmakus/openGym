// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
const LIFT = '0025'

let root, container
function mount(entry, over = {}) {
  const S = clone(DEF)
  Object.assign(S, over)
  S.active = {
    id: 'adp-reps', d: '2026-12-03', start: Date.now(), routineId: null,
    name: 'ADP', cur: 0, entries: [entry],
    ...(over.workoutView ? { workoutView: over.workoutView } : {}),
  }
  useStore.setState({ S, user: null })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}
const adpEntry = sets => ({
  id: LIFT,
  target: { mode: 'reps', sets: sets.length, reps: 12, repsMin: 8, weight: 50 },
  planned: { policy: 'adp', sets: sets.length, reps: 12, repsMin: 8, weight: 50 },
  sets,
})
const openRow = (w = 50, r = 10) => ({ w, r, done: false })

beforeEach(() => {
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
})
afterEach(() => {
  if (root) act(() => root.unmount())
  if (container) container.remove()
  root = container = null
  useUI.getState().stopRest()
})

it('focus advances with clamped hints while the completed row keeps its actual count', () => {
  mount(adpEntry([openRow(), openRow(), openRow()]), { effort: 'rir', workoutView: 'focus' })
  act(() => useStore.getState().update(s => {
    Object.assign(s.active.entries[0].sets[0], { r: 14, rir: 2, done: true, at: 1 })
  }))
  const entry = useStore.getState().S.active.entries[0]
  // First actual 14 clamps to original MAX 12 on untouched open rows; completed row keeps 14.
  expect(entry.sets[0].r).toBe(14)
  expect(entry.sets[1].r).toBe(12)
  expect(entry.sets[2].r).toBe(12)
  expect(container.querySelector('.focus-progress').textContent).toBe('2/3')
})

it('manual and completed reps survive the later hint', () => {
  mount(adpEntry([openRow(), openRow(), openRow()]), { effort: 'rir' })
  act(() => useStore.getState().update(s => {
    const sets = s.active.entries[0].sets
    Object.assign(sets[1], { r: 7, adpReps: { manual: true } })
    Object.assign(sets[0], { r: 6, rir: 2, done: true, at: 1 })
  }))
  const entry = useStore.getState().S.active.entries[0]
  expect(entry.sets[0].r).toBe(6)
  expect(entry.sets[1].r).toBe(7)
  // 6 clamps up to original MIN 8 on the untouched open row.
  expect(entry.sets[2].r).toBe(8)
})

it('undoing a later row completed first restores the skipped row', () => {
  mount(adpEntry([openRow(), openRow(), openRow()]), { effort: 'rir' })
  act(() => useStore.getState().update(s => {
    Object.assign(s.active.entries[0].sets[1], { r: 14, rir: 2, done: true, at: 1 })
  }))
  expect(useStore.getState().S.active.entries[0].sets[1].adpAnchor).toBe(true)
  expect(useStore.getState().S.active.entries[0].sets[0].r).toBe(12)
  act(() => useStore.getState().update(s => { s.active.entries[0].sets[1].done = false }))
  expect(useStore.getState().S.active.entries[0].sets[0].r).toBe(10)
})

it.each([ [6, 8], [10, 10], [14, 12] ])('T67: hidden actual input and inherited hint after %i reps', (actual, hint) => {
  mount(adpEntry([openRow(), openRow(), openRow()]), { effort: 'rir', wc: { hideSuggestedReps: true } })
  const repInputs = () => [...container.querySelectorAll('input')].filter(input => /(?:^|: )reps(?:,|$)/i.test(input.getAttribute('aria-label') || ''))
  expect(repInputs().map(input => input.value)).toEqual(['', '', ''])
  const type = (index, value) => act(() => {
    const input = repInputs()[index]
    Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, String(value))
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  type(2, 17)
  act(() => useStore.getState().update(s => {
    Object.assign(s.active.entries[0].sets[0], { r: actual, rir: 2, done: true, at: 1 })
  }))
  const entry = useStore.getState().S.active.entries[0]
  expect(entry.sets.map(row => row.r)).toEqual([actual, hint, 17])
  expect(entry.planned.repsMin).toBe(8)
  expect(entry.planned.reps).toBe(12)
  expect(repInputs().map(input => input.value)).toEqual([String(actual), '', '17'])
  type(1, 19)
  expect(useStore.getState().S.active.entries[0].sets[1].r).toBe(19)
  expect(repInputs()[1].value).toBe('19')
})
