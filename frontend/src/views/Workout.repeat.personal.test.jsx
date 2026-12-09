// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root
const state = () => useStore.getState().S
const rows = () => state().active.entries[0].sets
const set = (over = {}) => ({ w: 60, r: 8, done: false, ...over })
const entry = (sets, over = {}) => ({ id: '0025', target: { mode: 'reps', reps: 8, weight: 60 }, sets, ...over })
const click = el => act(() => el.click())
const tick = i => click([...host.querySelectorAll('.setrow [role="checkbox"]')][i])
const input = (i, name = 'Reps') => host.querySelector(`input[aria-label^="Set ${i + 1}: ${name}"]`)
const step = (i, name = 'Reps') => click(host.querySelector(`button[aria-label^="Set ${i + 1}: ${name}: Increase"]`))
const type = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set.call(el, String(value))
  el.dispatchEvent(new Event('input', { bubbles: true }))
})

function mount(sets, options = {}) {
  const S = structuredClone(DEF)
  S.unit = 'kg'
  S.wc = { ...S.wc, hideSuggestedReps: true, ...(options.wc || {}) }
  S.active = { id: 'repeat', name: 'Training', start: Date.now() - 60_000, d: '2026-12-01', cur: 0,
    workoutView: 'list', structureUnlocked: false, entries: [entry(sets, options.entry || {})] }
  useStore.setState({ S, user: null, ready: true })
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}

beforeEach(() => {
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null, swipeHint: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  vi.restoreAllMocks()
  host.remove()
})

describe('positive live completions and Repeat Previous Reps', () => {
  it('refuses the first hidden blank and keeps the draft untouched', () => {
    mount([set()])
    tick(0)

    expect(rows()[0]).toMatchObject({ done: false })
    expect(input(0).value).toBe('')
    expect(useUI.getState().toastMsg).toBe('Enter repetitions before completing the set.')
    expect(useUI.getState().timer).toBeNull()
  })

  it('refuses an explicit zero on a work row and on a warm-up', () => {
    mount([set({ w: 25, r: 8, phase: 'warmup' }), set()])
    act(() => useStore.getState().update(s => { s.active.entries[0].sets[0].r = 0 }))
    tick(0)
    expect(rows()[0]).toMatchObject({ done: false, r: 0 })
    expect(useUI.getState().toastMsg).toBe('You cannot complete a set with 0 repetitions. If you did not perform any repetitions, leave the set incomplete.')
    tick(1)
    expect(rows()[1]).toMatchObject({ done: false })
    expect(useUI.getState().toastMsg).toBe('Enter repetitions before completing the set.')
  })

  it('copies the immediately preceding positive ordinary count at another load and outside the range', () => {
    mount([set({ w: 50, r: 14, done: true }), set({ w: 65 })])
    tick(1)
    expect(rows()[1]).toMatchObject({ done: true, w: 65, r: 14 })
  })

  it('does not reach back past a nonpositive immediate source', () => {
    mount([set({ w: 50, r: 12, done: true }), set({ w: 55, r: 0, done: true }), set({ w: 65 })])
    tick(2)
    expect(rows()[2]).toMatchObject({ done: false })
    expect(useUI.getState().toastMsg).toBe('Enter repetitions before completing the set.')
  })

  it('preserves the copied snapshot when the source is corrected later', () => {
    mount([set({ w: 50, r: 12, done: true }), set({ w: 55 })])
    tick(1)
    expect(rows()[1]).toMatchObject({ done: true, r: 12 })
    step(0)
    expect(rows()[0].r).toBe(13)
    expect(rows()[1]).toMatchObject({ done: true, r: 12 })
  })

  it('lets a revealed positive draft win over the previous actual', () => {
    mount([set({ w: 50, r: 12, done: true }), set({ w: 55 })])
    step(1)
    expect(input(1).value).toBe('8')
    type(input(1), 15)
    tick(1)
    expect(rows()[1]).toMatchObject({ done: true, r: 15 })
  })

  it('restores the hidden blank on Undo and repeats the same source again', () => {
    mount([set({ w: 50, r: 12, done: true }), set({ w: 55 })])
    tick(1)
    expect(rows()[1]).toMatchObject({ done: true, r: 12, repEntered: { set: { beforeBlank: 8 } } })
    tick(1)
    expect(rows()[1]).toMatchObject({ done: false, r: 8 })
    expect(rows()[1]).not.toHaveProperty('repEntered')
    expect(input(1).value).toBe('')
    tick(1)
    expect(rows()[1]).toMatchObject({ done: true, r: 12 })
  })

  it('copies each independently logged side and saves the completed side without inventing the other', () => {
    const side = (r, done) => ({ w: 20, r, done })
    const pair = (L, R) => set({ w: 20, r: 18, sides: { L: side(...L), R: side(...R) } })
    mount([pair([12, true], [10, true]), pair([8, false], [8, false])], { entry: { target: { mode: 'reps', reps: 8, weight: 20, side: true } } })
    click(host.querySelector('[aria-label^="Set 2 (Right) done"]'))
    expect(rows()[1].sides.R).toMatchObject({ done: true, r: 10 })
    expect(rows()[1].sides.L).toMatchObject({ done: false })
    const saved = buildCompletedWorkout(state().active, { end: Date.now() })
    expect(saved.entries[0].sets[1].sides).toMatchObject({ L: { done: false, r: 8 }, R: { done: true, r: 10 } })
    click(host.querySelector('[aria-label^="Set 2 (Right) done"]'))
    expect(rows()[1].sides.R).toMatchObject({ done: false, r: 8 })
    expect(rows()[1].sides.L).toMatchObject({ done: false })
    click(host.querySelector('[aria-label^="Set 2 (Left) done"]'))
    expect(rows()[1].sides.L).toMatchObject({ done: true, r: 12 })
  })

  it('keeps a deload prescribed count, legal zero load and timed rows unaffected', () => {
    mount([set()], { entry: { plan: { kind: 'deloadweek' } } })
    expect(input(0).value).toBe('8')
    tick(0)
    expect(rows()[0]).toMatchObject({ done: true, r: 8 })

    mount([set({ w: 0, r: 8 })])
    step(0)
    tick(0)
    expect(rows()[0]).toMatchObject({ done: true, w: 0, r: 8 })

    mount([set({ w: 20, sec: 30 })], { entry: { target: { mode: 'time', sec: 30, weight: 20 } } })
    tick(0)
    expect(rows()[0]).toMatchObject({ done: true, sec: 30 })
  })
})
