// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { _resetLiveActivity, applyLiveEvents } from '../lib/live-activity.js'
import { makeSideSet } from '../lib/workout-model.js'
import { restIntervals } from '../lib/rest-history.ts'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root
const store = useStore.getState
const state = () => store().S
const row = (sid, extra = {}) => ({ sid, w: 50, r: 8, done: false, ...extra })
const entry = (id, sets, target = {}) => ({ id, target: { mode: 'reps', ...target }, sets })
const click = el => act(() => el.click())
const ticks = block => [...block.querySelectorAll('.setrow [role="checkbox"]')]
const press = (block, i) => click(ticks(block)[i])


function mount(entries, layout = 'list', options = {}) {
  const S = structuredClone(DEF)
  Object.assign(S, options)
  S.active = { id: 'seq', name: 'Training', start: Date.now() - 60_000, d: '2026-12-01', cur: 0, workoutView: layout, entries }
  useStore.setState({ S, user: null, ready: true })
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}

beforeEach(() => {
  localStorage.clear()
  _resetLiveActivity()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  useUI.getState().stopWork()
  useUI.getState().stopRest()
  _resetLiveActivity()
  vi.restoreAllMocks()
  host.remove()
})


// Compare actual accepted UI facts, not an implementation's internal schema.
const result = (w = buildCompletedWorkout(state().active)) =>
  restIntervals(w).map(x => [x.actual, x.planned ?? null, x.delta ?? null])
const clock = () => {
  let at = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => at)
  return sec => { at += sec * 1000 }
}
const opts = { wc: { hideSuggestedReps: false }, restSec: 120, nextRestSec: 90 }

it('freezes 120s across +15 and Skip; the actual 155s interval has +35s delta', () => {
  const advance = clock()
  mount([entry('0025', [row('a'), row('b')])], 'list', opts)
  press(host, 0)
  act(() => useUI.getState().addRest(15))
  act(() => useUI.getState().stopRest())
  advance(155)
  press(host, 1)
  expect(result()).toEqual([[155, 120, 35]])
})

it('uses chronological adjacency for independent interleaved exercises', () => {
  const advance = clock()
  mount([entry('0025', [row('a1'), row('a2')]), entry('0043', [row('b1'), row('b2')])], 'list', opts)
  press(host, 0); advance(50); press(host, 2); advance(140); press(host, 1); advance(110); press(host, 3)
  expect(result().map(x => x[0])).toEqual([50, 140, 110])
})

it('uses a complete pair, not its first limb, as the completion boundary', () => {
  const advance = clock()
  mount([entry('0190', [makeSideSet(row('a')), makeSideSet(row('b'))], { side: true })], 'list', opts)
  press(host, 0); advance(20); press(host, 1); advance(140); press(host, 2)
  expect(result()).toEqual([])
  advance(20); press(host, 3)
  expect(result()).toEqual([[160, 120, 40]])
})

it('suppresses delta when delayed native Pause/Resume crosses a real interval', () => {
  const advance = clock()
  mount([entry('0025', [row('a'), row('b')])], 'list', opts)
  const at = Date.now()
  press(host, 0)
  advance(155)
  act(() => { applyLiveEvents([
    { wid: 'seq', id: 'pause', type: 'pause', at: at + 30000, on: true },
    { wid: 'seq', id: 'resume', type: 'pause', at: at + 90000, on: false },
  ], store, []) })
  press(host, 1)
  expect(result()).toEqual([[155, 120, null]])
})

it('marks the plan from old or uncertain native events unknown rather than using current settings', () => {
  mount([entry('0025', [row('a'), row('b')])], 'list', opts)
  const at = Date.now() - 160000
  act(() => store().update(s => { s.active.start = at - 10000 }))
  const ev = (sid, setIdx, time) => ({ wid: 'seq', exId: '0025', entryIdx: 0, id: sid, sid, setIdx, type: 'setDone', at: time })
  act(() => { applyLiveEvents([ev('a', 0, at), ev('b', 1, at + 155000)], store, []) })
  expect(result()).toEqual([[155, null, null]])
})
