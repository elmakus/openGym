// @vitest-environment happy-dom
// Dumbbells on the workout screen: the weight column says what the number means when the exercise
// said (issue #474), and stays "Weight" for one-arm work and for everything as entered. With the
// dumbbells you own listed (#376), + and − walk from bell to bell.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { EXIDX } from '../lib/exercises.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))

const BENCH = '0289'   // dumbbell bench press
const ROW = '0292'     // dumbbell one arm bent-over row

const work = w => ({ w, r: 8, done: false })
const entry = (id, sets, target = {}) => ({ id, target: { sets: sets.length, reps: 8, mode: 'reps', ...target }, sets })

let root, container
beforeEach(() => { useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null }) })
afterEach(() => {
  if (root) act(() => root.unmount())
  if (container) container.remove()
  root = container = null
})

function mount(entries, patch = {}) {
  const S = clone(DEF)
  S.unit = 'kg'
  S.workoutView = 'list'
  Object.assign(S, patch)
  S.active = { id: 'db-test', d: '2026-10-09', start: Date.now(), routineId: null, name: 'Dumbbells', bw: null, cur: 0, entries, workoutView: S.workoutView }
  useStore.setState({ S, user: null })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}
const heads = () => [...container.querySelectorAll('.sethead .w-sp')].map(el => el.textContent)

describe('dumbbell weight column', () => {
  it('the exercises used here are what the test assumes', () => {
    expect(EXIDX[BENCH].eq).toBe('dumbbell')
    expect(EXIDX[ROW].n).toMatch(/one arm/)
  })

  it('names the meaning the session logs in', () => {
    mount([entry(BENCH, [work(20)], { dbLoad: 'each' }), entry(BENCH, [work(40)], { dbLoad: 'total' })])
    expect(heads()).toEqual(['Each (kg)', 'Both (kg)'])
  })

  it('stays Weight as entered and for one-arm work', () => {
    mount([entry(BENCH, [work(20)]), entry(ROW, [work(30)], { dbLoad: 'each' })])
    expect(heads()).toEqual(['Weight (kg)', 'Weight (kg)'])
  })
})

describe('stepper over owned dumbbells', () => {
  const RACK = [3, 6, 8, 9, 11, 13, 15, 17, 18, 19, 21, 24]
  const weightOf = () => container.querySelector('.stp input').value
  const tap = label => act(() => container.querySelector('.stp [aria-label*=": ' + label + '"]').click())

  it('walks the bells you own', () => {
    mount([entry('0294', [work(9)], { inc: 2 })], { dumbbells: { kg: { weights: RACK, _ts: 1 } } })
    tap('Increase')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(11)
    tap('Increase')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(13)
    tap('Decrease')
    tap('Decrease')
    tap('Decrease')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(8)
    expect(weightOf()).toBe('8')
  })

  it('keeps the increment without a list', () => {
    mount([entry('0294', [work(9)], { inc: 2 })], {})
    tap('Increase')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(11)
    tap('Increase')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(13)
    tap('Decrease')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(11)
    // From an even weight the grid takes over again: 10 + 2 = 12, which no rack above holds.
    act(() => useStore.setState(st => { const S = clone(st.S); S.active.entries[0].sets[0].w = 10; return { S } }))
    tap('Increase')
    expect(useStore.getState().S.active.entries[0].sets[0].w).toBe(12)
  })
})

describe('configured assisted machine live controls', () => {
  const id = '0017'
  const stack = weights => ({ stackWeights: { [id]: { unit: 'kg', weights, _ts: 1 } } })
  const weight = () => container.querySelector('.stp input')
  const actual = () => useStore.getState().S.active.entries[0].sets[0]
  const tap = label => act(() => container.querySelector('.stp [aria-label*=": ' + label + '"]').click())
  const enter = value => act(() => {
    const input = weight()
    input.focus()
    Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.blur()
  })
  it.each(['cards', 'list', 'compact'])('%s walks physical neighbors and rejects off-list manual entry without saving a partial number', layout => {
    mount([entry(id, [work(15)], { inc: 2.5 })], { ...stack([5, 10, 15, 25]), workoutView: layout })
    tap('Increase')
    expect(actual().w).toBe(25)
    tap('Increase')
    expect(actual().w).toBe(25)
    tap('Decrease')
    expect(actual().w).toBe(15)
    enter('12.5')
    expect(actual().w).toBe(15)
    expect(weight().value).toBe('15')
    enter('10')
    expect(actual().w).toBe(10)
    enter('0')
    expect(actual().w).toBe(10)
    enter('-15')
    expect(actual().w).toBe(10)
    expect(weight().value).toBe('10')
  })
  it('steps from an empty draft to an explicitly available zero without inventing a selection on minus', () => {
    mount([entry(id, [work(0)], { prog: 'off' })], stack([0, 5, 10]))
    expect(weight().value).toBe('')
    tap('Decrease')
    expect(actual().adpZero).toBeUndefined()
    expect(weight().value).toBe('')
    tap('Increase')
    expect(actual()).toMatchObject({ w: 0, adpZero: true })
    expect(weight().value).toBe('0')
    tap('Increase')
    expect(actual().w).toBe(5)
  })
  it('distinguishes a missing draft from explicitly selected legal zero with native progression off', () => {
    mount([entry(id, [work(0)], { prog: 'off' })], stack([0, 5, 10]))
    expect(weight().value).toBe('')
    enter('0')
    expect(actual()).toMatchObject({ w: 0, adpZero: true })
    expect(weight().value).toBe('0')
    enter('')
    expect(actual()).toMatchObject({ w: 0, adpZero: true })
  })
})
