// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { syncSideAggregate } from '../lib/workout-model.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root
const store = useStore.getState
const rows = () => store().S.active.entries[0].sets
const pair = (Lw = 20, Rw = 20) => syncSideAggregate({
  r: 10,
  sides: { L: { w: Lw, r: 5, done: false }, R: { w: Rw, r: 5, done: false } },
})
const entry = (id, sets, target = {}) => ({ id, target: { mode: 'reps', side: true, ...target }, sets })
const click = el => act(() => el.click())

function mount(sets, layout = 'list', target = {}, active = {}) {
  const S = structuredClone(DEF)
  S.active = { id: 'shared', name: 'Training', start: Date.now() - 60_000, d: '2026-12-01', cur: 0, workoutView: layout, entries: [entry('0190', sets, target)], ...active }
  useStore.setState({ S, user: null, ready: true })
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}

const sideRows = () => [...host.querySelectorAll('.setrow.side')]
const input = (row, name) => [...row.querySelectorAll('input')].find(x => x.getAttribute('aria-label').includes(name))
const inc = (row, name) => [...row.querySelectorAll('button')].find(b => b.getAttribute('aria-label').includes(name) && b.getAttribute('aria-label').includes('Increase'))
const tick = row => row.querySelector('[role="checkbox"]')

beforeEach(() => {
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  useUI.getState().stopWork()
  useUI.getState().stopRest()
  vi.restoreAllMocks()
  host.remove()
})

it.each(['cards', 'list', 'compact'])('%s keeps both limb loads equal while open and locks both after either tick', layout => {
  mount([pair(), pair()], layout)
  let r0 = sideRows()[0]
  expect([input(r0, 'Weight').value, sideRows()[1] && input(sideRows()[1], 'Weight').value]).toEqual(['20', '20'])

  click(inc(sideRows()[1], 'Weight'))
  r0 = sideRows()[0]
  expect(rows()[0].sides).toMatchObject({ L: { w: 22.5 }, R: { w: 22.5 } })
  expect(rows()[1].sides).toMatchObject({ L: { w: 22.5 }, R: { w: 22.5 } })
  expect([input(r0, 'Weight').value, input(sideRows()[1], 'Weight').value]).toEqual(['22.5', '22.5'])

  // Reps stay per limb and neither tick is implied by a load edit.
  click(inc(r0, 'Reps'))
  expect(rows()[0]).toMatchObject({ sides: { L: { r: 6 }, R: { r: 5 } }, done: false })
  expect(rows()[0].done).toBe(false)

  click(tick(sideRows()[1]))
  expect(rows()[0].sides).toMatchObject({ L: { w: 22.5, done: false }, R: { w: 22.5, done: true } })
  r0 = sideRows()[0]
  expect([input(r0, 'Weight').disabled, input(sideRows()[1], 'Weight').disabled]).toEqual([true, true])
  expect([input(r0, 'Reps').disabled, input(sideRows()[1], 'Reps').disabled]).toEqual([false, false])

  click(tick(sideRows()[0]))
  expect(rows()[0].done).toBe(true) // R is done; ticking L completes the pair but keeps both loads locked
  click(tick(sideRows()[1]))
  click(tick(sideRows()[0]))
  expect(rows()[0]).toMatchObject({ done: false, sides: { L: { done: false }, R: { done: false } } })
  r0 = sideRows()[0]
  expect([input(r0, 'Weight').disabled, input(sideRows()[1], 'Weight').disabled]).toEqual([false, false])
})

it('unlocks a warm-up pair only after both of its limbs are undone', () => {
  const warm = syncSideAggregate({ phase: 'warmup', warmup: true, r: 10, sides: { L: { w: 15, r: 5, done: false }, R: { w: 15, r: 5, done: false } } })
  mount([warm, pair()])
  click(inc(sideRows()[0], 'Weight'))
  expect(rows()[0].sides).toMatchObject({ L: { w: 17.5 }, R: { w: 17.5 } })
  click(tick(sideRows()[0]))
  expect([input(sideRows()[0], 'Weight').disabled, input(sideRows()[1], 'Weight').disabled]).toEqual([true, true])
  click(tick(sideRows()[0]))
  expect([input(sideRows()[0], 'Weight').disabled, input(sideRows()[1], 'Weight').disabled]).toEqual([false, false])
})

it('keeps the saved-workout editor native: one limb remains correctable outside the live lock', () => {
  const lit = syncSideAggregate({ r: 10, sides: { L: { w: 20, r: 5, done: true }, R: { w: 20, r: 5, done: false } } })
  mount([lit], 'list', {}, { editingWorkoutId: 'saved' })
  expect([input(sideRows()[0], 'Weight').disabled, input(sideRows()[1], 'Weight').disabled]).toEqual([false, false])
  click(inc(sideRows()[1], 'Weight'))
  expect(rows()[0].sides).toMatchObject({ L: { w: 20, done: true }, R: { w: 22.5, done: false } })
})

it('shares a weighted timed L/R pair and locks both native rows after either hold', () => {
  const hold = (tag, extra = {}) => ({ w: 20, sec: 30, side: tag, done: false, ...extra })
  mount([hold('L'), hold('R'), hold('L'), hold('R')], 'list', { mode: 'time' })
  const plain = () => [...host.querySelectorAll('.setrow.timed')]
  expect([input(plain()[0], 'Weight').value, input(plain()[1], 'Weight').value]).toEqual(['20', '20'])
  click(inc(plain()[0], 'Weight'))
  expect(rows().slice(0, 2).map(r => r.w)).toEqual([22.5, 22.5])
  expect([input(plain()[0], 'Weight').disabled, input(plain()[1], 'Weight').disabled]).toEqual([false, false])

  click(tick(plain()[0]))
  expect(rows()[0].done).toBe(true)
  expect([input(plain()[0], 'Weight').disabled, input(plain()[1], 'Weight').disabled]).toEqual([true, true])
  expect(plain()[1].querySelector('[role="checkbox"]').disabled).toBe(false)
})
