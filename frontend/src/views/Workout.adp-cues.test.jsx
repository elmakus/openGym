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
    id: 'cues-test', d: '2026-12-03', start: Date.now(), routineId: null,
    name: 'Cues', cur: 0, entries: [entry],
    ...(over.workoutView ? { workoutView: over.workoutView } : {}),
  }
  useStore.setState({ S, user: null })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}
const adpEntry = (sets, goal = { rirMin: 0, rirMax: 2 }) => ({
  id: LIFT,
  target: { mode: 'reps', sets: sets.length, reps: 12, repsMin: 8, weight: 50 },
  planned: { policy: 'adp', sets: sets.length, reps: 12, repsMin: 8, weight: 50, adpGoal: goal },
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

it('list shows the upper aim before the first work set, then the lower cue', () => {
  mount(adpEntry([openRow(), openRow(), openRow()]), { targetRirEnabled: true, effort: 'rir' })
  expect(container.textContent).toContain('Target RIR 2')
  expect(container.textContent).not.toContain('Target RIR 0–2')
  act(() => useStore.getState().update(s => {
    Object.assign(s.active.entries[0].sets[0], { r: 10, rir: 2, done: true, at: 1 })
  }))
  expect(container.textContent).toContain('Target RIR ≥ 0')
  expect(container.textContent).not.toContain('Target RIR 0–2')
})

it('focus follows the set on screen and stays silent on warm-ups', () => {
  mount(adpEntry([{ ...openRow(30, 5), phase: 'warmup' }, openRow(), openRow()]),
    { targetRirEnabled: true, effort: 'rir', workoutView: 'focus' })
  // First incomplete is the warm-up row: no work cue.
  expect(container.querySelector('.focus-prescription').textContent).not.toContain('Target RIR')
  act(() => useStore.getState().update(s => {
    Object.assign(s.active.entries[0].sets[0], { done: true, at: 1 })
  }))
  // Now on the first work set: upper aim.
  expect(container.querySelector('.focus-prescription').textContent).toContain('Target RIR 2')
})

it('later focus set shows the lower cue with the clamped first reps', () => {
  mount(adpEntry([openRow(), openRow(), openRow()]), { targetRirEnabled: true, effort: 'rir', workoutView: 'focus' })
  act(() => useStore.getState().update(s => {
    Object.assign(s.active.entries[0].sets[0], { r: 14, rir: 2, done: true, at: 1 })
  }))
  const entry = useStore.getState().S.active.entries[0]
  // First actual 14 clamps to original MAX 12 on untouched open rows; completed row keeps 14.
  expect(entry.sets[0].r).toBe(14)
  expect(entry.sets[1].r).toBe(12)
  expect(entry.sets[2].r).toBe(12)
  // Focus advanced to the second work row: lower cue.
  expect(container.querySelector('.focus-prescription').textContent).toContain('Target RIR ≥ 0')
  expect(container.querySelector('.focus-prescription').textContent).not.toContain('Target RIR 0–2')
})

it('per-side first work row uses the same upper aim', () => {
  const sideRow = () => ({ w: 40, r: 20, done: false, sides: { L: { w: 20, r: 10, done: false }, R: { w: 20, r: 10, done: false } } })
  mount({
    id: LIFT,
    target: { mode: 'reps', sets: 2, reps: 24, repsMin: 16, weight: 20, side: true },
    planned: { policy: 'adp', sets: 2, reps: 24, repsMin: 16, weight: 20, adpGoal: { rirMin: 0, rirMax: 2 } },
    sets: [sideRow(), sideRow()],
  }, { targetRirEnabled: true, effort: 'rir', workoutView: 'focus' })
  expect(container.querySelector('.focus-prescription').textContent).toContain('Target RIR 2')
})

it('Effort off still shows RIR guidance in full mode, simplified frozen mode shows none', () => {
  mount(adpEntry([openRow(), openRow()]), { targetRirEnabled: true, effort: 'none' })
  expect(container.textContent).toContain('Target RIR 2')
  act(() => root.unmount()); container.remove()
  mount(adpEntry([openRow(), openRow()], null), { targetRirEnabled: false, effort: 'rir' })
  expect(container.textContent).not.toContain('Target RIR')
  expect(container.textContent).not.toContain('Target RPE')
})

it('manual and completed reps survive the later hint', () => {
  mount(adpEntry([openRow(), openRow(), openRow()]), { targetRirEnabled: true, effort: 'rir' })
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

it('RPE scale reverses the cue bounds without touching stored ratings', () => {
  mount(adpEntry([openRow(), openRow()]), { targetRirEnabled: true, effort: 'rpe' })
  expect(container.textContent).toContain('Target RPE 8')
  act(() => useStore.getState().update(s => {
    Object.assign(s.active.entries[0].sets[0], { r: 10, rpe: 8, done: true, at: 1 })
  }))
  expect(container.textContent).toContain('Target RPE ≤ 10')
  expect(container.textContent).not.toContain('Target RPE 8–10')
})

it('a later row completed first is the anchor, so a skipped earlier row has the later limit cue', () => {
  mount(adpEntry([openRow(), openRow(), openRow()]), { targetRirEnabled: true, effort: 'rir' })
  act(() => useStore.getState().update(s => {
    Object.assign(s.active.entries[0].sets[1], { r: 10, rir: 2, done: true, at: 1 })
  }))
  expect(useStore.getState().S.active.entries[0].sets[1].adpAnchor).toBe(true)
  expect(container.textContent).toContain('Target RIR ≥ 0')
  act(() => useStore.getState().update(s => { s.active.entries[0].sets[1].done = false }))
  expect(container.textContent).toContain('Target RIR 2')
})

it.each([ [6, 8], [10, 10], [14, 12] ])('T67: hidden actual input and inherited hint after %i reps', (actual, hint) => {
  mount(adpEntry([openRow(), openRow(), openRow()]), { targetRirEnabled: true, effort: 'rir', wc: { hideSuggestedReps: true } })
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
