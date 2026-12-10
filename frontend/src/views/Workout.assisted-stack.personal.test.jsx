// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { makeSideSet } from '../lib/workout-model.js'
import { editCompletedSession } from '../lib/session-edit.js'
import { mergeStates } from '../lib/sync-merge.js'
import { buildCombinedEntries } from '../lib/session-merge.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { finishCompare } from '../lib/finish-compare.js'
import { stackFromStep, stackOf, withStack } from '../lib/dumbbells.js'
import { exerciseDetailSheet } from '../sheets.jsx'
import { EXIDX } from '../lib/exercises.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))
vi.mock('../components/Media.jsx', () => ({ default: () => null, Thumb: () => null }))
vi.mock('../components/OwnExerciseMedia.jsx', () => ({ default: () => null }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root
const id = '0017'
const store = () => useStore.getState().S
const rows = () => store().active.entries[0].sets
const row = (sid, w, props) => ({ sid, w, r: 6, done: false, ...props })
const weight = (i = 0) => [...host.querySelectorAll('.setrow input')].filter(el => el.getAttribute('aria-label').includes('Weight'))[i]
const step = (direction, i = 0) => [...host.querySelectorAll('.setrow button')].filter(el => {
  const label = el.getAttribute('aria-label') || ''
  return label.includes('Weight') && label.includes(direction)
})[i]
const tick = (i = 0) => host.querySelectorAll('.setrow [role="checkbox"]')[i]
const click = el => act(() => el.click())
const write = (el, v) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})
const blur = el => act(() => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
const type = (el, v) => { write(el, v); blur(el) }
const renderWorkout = () => act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))

function mount(sets, { layout = 'list', weights = stackFromStep(5, 5, 20), target = {}, active = {}, setupOnly = false } = {}) {
  const S = structuredClone(DEF)
  if (!setupOnly) {
    const cfg = { id, sets: 3, reps: 10, repsMin: 6, mode: 'reps', inc: 2.5, ...target }
    S.active = { id: 'live', start: Date.now() - 60000, d: '2026-12-10', adpBw: { value: 80, unit: 'kg' },
      cur: 0, workoutView: layout, entries: [{ id, target: cfg, planned: { ...cfg, policy: cfg.prog ?? 'adp' }, sets }], ...active }
  }
  S.stackWeights = withStack(S, id, weights, 1)
  useStore.setState({ S, user: null, ready: true })
  if (!setupOnly) renderWorkout()
}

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
  host.remove()
})

it('uses irregular neighbors, locks a completed pair, and preserves facts on reload and Undo', () => {
  const pair = (sid, w) => makeSideSet(row(sid, w, { r: 12 }))
  mount([pair('first', 15), pair('last', 15)], { weights: [5, 12, 15, 18, 31, 80], target: { side: true, reps: 20, repsMin: 12 } })
  click(step('Decrease', 1))
  expect(rows()[0].sides).toMatchObject({ L: { w: 12 }, R: { w: 12 } })
  type(weight(1), '12.5')
  expect(rows()[0].sides).toMatchObject({ L: { w: 12 }, R: { w: 12 } })
  click(tick(1))
  expect([weight().disabled, weight(1).disabled]).toEqual([true, true])
  act(() => root.render(null))
  renderWorkout()
  expect([weight().disabled, weight(1).disabled]).toEqual([true, true])
  click(tick(1))
  expect([weight().disabled, weight(1).disabled]).toEqual([false, false])
  click(step('Increase', 1))
  click(step('Increase', 1))
  expect(rows().map(x => x.w)).toEqual([18, 18])
})

it('keeps a missing draft distinct from zero and cannot log it before selecting a load', () => {
  mount([row('first', 0), row('last', 0)], { weights: [0, 5, 7.5] })
  expect(weight().value).toBe('')
  type(weight(), '2.5')
  expect(weight().value).toBe('')
  expect(rows()[0].adpZero).toBeUndefined()
  click(tick())
  expect(rows()[0].done).toBe(false)
  click(step('Increase'))
  expect(rows().map(x => [x.w, x.adpZero])).toEqual([[0, true], [0, true]])
  click(step('Decrease'))
  expect(weight().value).toBe('0')
  click(tick())
  expect(rows()[0]).toMatchObject({ w: 0, done: true, adpZero: true })
  click(tick())
  expect(rows()[0]).toMatchObject({ w: 0, done: false, adpZero: true })
})

it('shows the prior off-list fact in history and still permits a native factual correction there', () => {
  mount([row('old', 12.5, { done: true }), row('zero', 0, { done: true, adpZero: true })], {
    weights: [5, 10, 15], active: { editingWorkoutId: 'past' },
  })
  expect([weight().value, weight(1).value]).toEqual(['12.5', '0'])
  type(weight(), '13')
  expect(rows().map(x => x.w)).toEqual([13, 0])
  expect(rows()[1].adpZero).toBe(true)
})

it.each([false,true])('preserves explicitly corrected historical zero without validating against the current stack (pair=%s)', paired => {
  const fact = row('old',5,{done:true})
  const value = paired ? makeSideSet(fact) : fact
  if (paired) { value.sides.L.done = true; value.sides.R.done = true; value.done = true }
  mount([value],{weights:[5,10,15],target:{side:paired,prog:'off'}})
  const initial = structuredClone(store())
  initial.workouts = [{ ...initial.active, id:'past', end:initial.active.start+1000, _ts:1 }]
  initial.active = null
  const original = structuredClone(initial)
  editCompletedSession(initial,'past')
  act(() => useStore.setState({S:initial}))
  const first = () => paired ? rows()[0].sides.L : rows()[0]
  const factOf = state => {
    const set=state.workouts[0].entries[0].sets[0]
    return paired ? set.sides.L : set
  }
  type(weight(), '0')
  expect(first()).toMatchObject({w:0,adpZero:true})
  type(weight(), '')
  expect(first().adpZero).toBeUndefined()
  type(weight(), '13')
  expect(first().w).toBe(13)
  type(weight(), '0')
  if (paired) type(weight(1),'0')
  expect(factOf(store())).toMatchObject({w:5,done:true})
  act(() => useStore.getState().saveHistoryEdit())
  const saved=JSON.parse(JSON.stringify(store()))
  expect(saved.active).toBeNull()
  expect(factOf(saved)).toMatchObject({w:0,done:true,adpZero:true})
  if (paired) expect(saved.workouts[0].entries[0].sets[0]).toMatchObject({w:0,adpZero:true,sides:{R:{w:0,adpZero:true}}})
  for (const merged of [mergeStates(original,saved),mergeStates(saved,original)]) {
    expect(merged.workouts).toHaveLength(1)
    expect(factOf(merged)).toMatchObject({w:0,adpZero:true})
  }
})

it('exposes the existing assisted stack editor and stores explicitly entered zero', () => {
  mount([], { weights: [], setupOnly: true })
  act(() => exerciseDetailSheet(EXIDX[id]))
  act(() => root.render(<MemoryRouter>{useUI.getState().sheets.at(-1).render(() => {})}</MemoryRouter>))
  expect(host.textContent).toContain('Weight stack')
  const draft = [...host.querySelectorAll('input')].find(x => x.getAttribute('aria-label')?.includes('Weight stack') && x.placeholder.includes('Weight'))
  const add = draft.parentElement.querySelector('button')
  click(add)
  expect(stackOf(store(), id)).toEqual([])
  write(draft, '5')
  write(draft, '')
  click(add)
  expect(stackOf(store(), id)).toEqual([])
  write(draft, '0')
  click(add)
  expect(stackOf(store(), id)).toEqual([0])
})

it.each([false,true])('an endpoint tap does not claim an automatic suggestion (pair=%s)', paired => {
  const first = row('first',10,{r:paired?24:12})
  const last = row('last',10,{r:paired?12:6})
  mount(paired ? [makeSideSet(first),makeSideSet(last)] : [first,last],{
    weights:[5,10,15],target:{sets:2,side:paired,reps:paired?20:10,repsMin:paired?12:6}
  })
  click(tick(0))
  if (paired) click(tick(1))
  expect(rows()[1].w).toBe(5)
  const before = structuredClone(rows()[1])
  click(step('Decrease',paired?2:1))
  expect(rows()[1]).toEqual(before)
  click(tick(0))
  if (paired) click(tick(1))
  expect(rows()[1].w).toBe(10)
})

it('earns the next minimum-assistance goal only after both limbs of every prescribed pair are logged', () => {
  const cfg={id,mode:'reps',prog:'adp',side:true,sets:2,reps:20,repsMin:12,weight:5,inc:5}
  const routine={id:'floor',ex:[cfg]}
  mount([makeSideSet(row('first',5,{r:12})),makeSideSet(row('last',5,{r:12}))],{
    weights:[5,10,15],target:cfg
  })
  const start=structuredClone(store())
  start.lastFrom='compatible'
  start.routines=[routine]
  start.active.routineId=routine.id
  start.active.routineIds=[routine.id]
  start.active.entries=buildCombinedEntries(start,[routine.id]).entries
  act(()=>useStore.setState({S:start}))
  expect(rows().map(r=>[r.w,r.sides.L.r,r.sides.R.r])).toEqual([[5,6,6],[5,6,6]])
  const finish=()=>{
    const S=structuredClone(store())
    const saved=buildCompletedWorkout(S.active,{end:S.active.start+60000})
    S.workouts=[saved]
    S.active=null
    return {saved,S,next:buildCombinedEntries(S,[routine.id]).entries[0]}
  }
  click(tick(0))
  expect(rows()[0].done).toBe(false)
  expect(rows()[1].sides.L.r).toBe(6)
  click(tick(1))
  expect(rows()[0].done).toBe(true)
  click(tick(2))
  expect(finish().next.target).toMatchObject({weight:5,sets:2,reps:12})
  click(tick(3))
  const {saved,S,next}=finish()
  expect(next.target).toMatchObject({weight:5,sets:2,reps:14})
  expect(next.sets.map(r=>[r.w,r.sides.L.r,r.sides.R.r])).toEqual([[5,7,7],[5,7,7]])
  expect(finishCompare(S,saved)[0].next).toMatchObject({w:5,r:14,sets:2,kind:'up'})
  click(tick(3))
  expect(finish().next.target).toMatchObject({weight:5,sets:2,reps:12})
})
