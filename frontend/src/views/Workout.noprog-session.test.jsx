// @vitest-environment happy-dom
// "Don't count for progression" for the whole workout, from the header ⋮ (Discord, asierlama:
// "exclude the current workout" on an injury day), against the real store, sheets and editor:
// every exercise gets the marker, it switches off again, what joins the session later follows it,
// and the #203 editor opens, changes and saves it.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { editCompletedSession } from '../lib/session-edit.js'
import { lastEntryFor } from '../lib/history.js'
import { EXDB } from '../lib/exercises.js'
import { addDeload } from '../lib/deload-cycle.js'
import { estimatedRepsForRow } from '../lib/reps-forecast.ts'
import { strengthTrends } from '../lib/strength-trends.ts'
import { addExerciseToSession } from '../components/Nfc.jsx'
import { beginWorkout, finishWorkoutNow } from '../sheets.jsx'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})), appBase: () => '/' }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
const BENCH = '0025'
const ROW = '0027'
const SQUAT = '0043'
const routines = [
  { id: 'main', name: 'Main', ex: [{ id: BENCH, sets: 1, reps: 5, weight: 100 }, { id: ROW, sets: 1, reps: 8, weight: 60 }] },
  { id: 'legs', name: 'Legs', ex: [{ id: SQUAT, sets: 1, reps: 5, weight: 80 }] },
  { id: 'deload', name: 'Deload', excludeFromProgression: true, ex: [{ id: ROW, sets: 1, reps: 8, weight: 40 }] },
]
const entry = (id, rid, w, extra = {}) => ({ id, rid, target: { sets: 1, reps: 5, weight: w }, sets: [{ w, r: 5, done: false }], ...extra })
const HEADER_SUB = 'Every exercise in this workout'

let root
let container
let sheetRoot
let sheetContainer

function mount(S) {
  useStore.setState({ S, user: null, ready: true })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}
function renderWorkout(entries, { workouts = [] } = {}) {
  const S = clone(DEF)
  S.routines = clone(routines)
  S.workouts = clone(workouts)
  // List view: every exercise's card is on screen at once.
  S.active = { id: 'session', d: '2026-09-24', start: Date.now(), routineIds: ['main'], routineId: 'main', structureUnlocked: true, name: 'Main', bw: null, cur: 0, workoutView: 'list', entries }
  mount(S)
}
function renderEditor(saved) {
  const S = clone(DEF)
  S.routines = clone(routines)
  S.workouts = [clone(saved)]
  S.workoutView = 'list'
  editCompletedSession(S, saved.id)
  mount(S)
}

function renderTopSheet() {
  if (sheetRoot) act(() => sheetRoot.unmount())
  if (sheetContainer) sheetContainer.remove()
  const sheet = useUI.getState().sheets.at(-1)
  expect(sheet).toBeTruthy()
  sheetContainer = document.createElement('div')
  document.body.appendChild(sheetContainer)
  sheetRoot = createRoot(sheetContainer)
  act(() => sheetRoot.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return sheetContainer
}
// The rarely used rows sit folded under More (MenuSheet's `more`, v1.4.4): open it like a user would.
const unfold = c => { const m = c.querySelector('.menu-more'); if (m) act(() => m.click()); return c }
const openHeaderMenu = () => {
  const more = container.querySelector('button[aria-label="Workout options"]')
  expect(more).toBeTruthy()
  act(() => more.click())
  return unfold(renderTopSheet())
}
const headerItem = () => [...openHeaderMenu().querySelectorAll('.menu-item')]
  .find(it => it.querySelector('.tt')?.textContent === 'Don’t count for progression' && it.querySelector('.ss')?.textContent === HEADER_SUB)
// Opened outside act(): the menu is rendered by nested act() calls, which an outer one would
// batch until it ends, so the item would not be there yet to tap.
const tapHeaderItem = () => {
  const item = headerItem()
  expect(item).toBeTruthy()
  act(() => item.click())
}
const isOn = item => !!item.querySelector('.menu-on.is-on')
const markers = () => [...container.querySelectorAll('.noprog')]
const active = () => useStore.getState().S.active

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  root = null; container = null; sheetRoot = null; sheetContainer = null
})

afterEach(() => {
  if (sheetRoot) act(() => sheetRoot.unmount())
  if (sheetContainer) sheetContainer.remove()
  if (root) act(() => root.unmount())
  if (container) container.remove()
  useUI.getState().stopRest()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('don’t count the whole workout for progression', () => {
  it('the header ⋮ keeps every exercise out, each card shows the marker, and a second tap counts them again', () => {
    renderWorkout([entry(BENCH, 'main', 100), entry(ROW, 'main', 60)])
    const item = headerItem()
    expect(item).toBeTruthy()
    expect(isOn(item)).toBe(false)
    act(() => item.click())

    expect(active().noProg).toBe(true)
    expect(active().entries.map(e => e.noProg)).toEqual([true, true])
    expect(markers()).toHaveLength(2)
    expect(markers().every(m => m.textContent.includes('Not counted for progression'))).toBe(true)
    // The routine is not touched.
    expect(useStore.getState().S.routines.find(r => r.id === 'main').excludeFromProgression).toBeUndefined()

    const again = headerItem()
    expect(isOn(again)).toBe(true)
    act(() => again.click())
    expect(active().noProg).toBeUndefined()
    expect(active().entries.map(e => e.noProg)).toEqual([undefined, undefined])
    expect(markers()).toHaveLength(0)
  })

  it('switched off, an exercise a deload routine keeps out stays out', () => {
    renderWorkout([entry(BENCH, 'main', 100), entry(ROW, 'deload', 40, { noProg: true })])
    tapHeaderItem()
    tapHeaderItem()
    expect(active().entries.map(e => e.noProg)).toEqual([undefined, true])
  })

  it('is not offered when a deload routine already keeps every exercise out', () => {
    renderWorkout([entry(ROW, 'deload', 40, { noProg: true })])
    expect(headerItem()).toBeUndefined()
  })

  it('one card’s Undo counts that exercise again and the header no longer says the whole workout', () => {
    renderWorkout([entry(BENCH, 'main', 100), entry(ROW, 'main', 60)])
    tapHeaderItem()
    const undo = [...markers()[1].querySelectorAll('button')].find(b => b.textContent === 'Undo')
    act(() => undo.click())
    expect(active().entries.map(e => e.noProg)).toEqual([true, undefined])
    expect(active().noProg).toBeUndefined()
    expect(isOn(headerItem())).toBe(false)
  })

  it('an exercise added afterwards joins it', () => {
    renderWorkout([entry(BENCH, 'main', 100)])
    tapHeaderItem()
    const add = [...container.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add exercise')
    act(() => add.click())
    const picker = useUI.getState().sheets.at(-1)
    act(() => picker.render(picker.close).props.onPick(EXDB.find(e => e.id === SQUAT), true))
    expect(active().entries.map(e => [e.id, e.noProg])).toEqual([[BENCH, true], [SQUAT, true]])
  })

  // #592: the finish summary offers it to the routine, so the add marks it; the planned one is not.
  it('an exercise added to a routine session is marked as added there', () => {
    renderWorkout([entry(BENCH, 'main', 100)])
    const add = [...container.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add exercise')
    act(() => add.click())
    const picker = useUI.getState().sheets.at(-1)
    act(() => picker.render(picker.close).props.onPick(EXDB.find(e => e.id === SQUAT), true))
    expect(active().entries.map(e => [e.id, e.rid, e.addedInSession])).toEqual([[BENCH, 'main', undefined], [SQUAT, 'main', true]])
  })

  it('a routine added afterwards joins it, with its own prescription kept', () => {
    renderWorkout([entry(BENCH, 'main', 100)])
    tapHeaderItem()
    const addRoutine = [...openHeaderMenu().querySelectorAll('.menu-item')].find(it => it.querySelector('.tt')?.textContent === 'Add routine')
    act(() => addRoutine.click())
    const legs = [...renderTopSheet().querySelectorAll('.item')].find(it => it.textContent.includes('Legs'))
    expect(legs).toBeTruthy()
    act(() => legs.click())
    const squat = active().entries.find(e => e.id === SQUAT)
    expect(squat.noProg).toBe(true)
    expect(squat.plan?.kind).not.toBe('off')
  })

  it('without it, an exercise kept out on its own is not passed on to one added after it', () => {
    renderWorkout([entry(BENCH, 'main', 100, { noProg: true })])
    expect(isOn(headerItem())).toBe(false)
    const add = [...container.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add exercise')
    act(() => add.click())
    const picker = useUI.getState().sheets.at(-1)
    act(() => picker.render(picker.close).props.onPick(EXDB.find(e => e.id === SQUAT), true))
    expect(active().entries.find(e => e.id === SQUAT).noProg).toBeUndefined()
  })
})

describe('an accepted deload week', () => {
  const bench = { id: BENCH, sets: 3, reps: 9, repsMin: 6, weight: 60, prog: 'adp' }
  const hold = { id: ROW, mode: 'time', sets: 1, sec: 30 }
  const state = () => useStore.getState().S
  const reps = () => container.querySelector('input[aria-label="Set 1: Reps"]')

  function start(ex) {
    vi.setSystemTime(new Date('2026-11-25T12:00:00'))
    const S = clone(DEF)
    S.routines = [{ id: 'main', name: 'Main', prog: 'adp', ex }]
    S.newExDefaults = { reps: 9 }
    S.favEx = [BENCH]
    S.lastFrom = 'compatible'
    S.wc.hideSuggestedReps = true
    S.workouts = [18, 6].map((r, i) => ({
      id: `w${i}`, d: i ? '2026-11-18' : '2026-11-11', routineIds: ['main'],
      entries: [{ id: BENCH, rid: 'main', target: bench, planned: { ...bench, policy: 'adp', first: false }, sets: [{ w: 60, r, done: true }] }],
    }))
    addDeload(S, '2026-11-23')
    mount(S)
    act(() => beginWorkout(['main'], null))
  }

  function typeNumber(field, value) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, String(value))
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  function unlockStructure() {
    const unlock = [...openHeaderMenu().querySelectorAll('.menu-item')].find(item => item.querySelector('.tt')?.textContent === 'Unlock workout structure')
    expect(unlock).toBeTruthy()
    act(() => unlock.click())
  }

  function addBench() {
    unlockStructure()
    const add = [...container.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add exercise')
    act(() => add.click())
    const picker = renderTopSheet()
    const row = [...picker.querySelectorAll('.item-open')].find(b => /barbell bench press/i.test(b.textContent))
    act(() => row.click())
    const config = renderTopSheet()
    typeNumber(config.querySelector('input[aria-label="Weight (kg)"]'), 60)
    typeNumber(config.querySelector('input[aria-label="Reps from"]'), 6)
    act(() => [...config.querySelectorAll('button')].find(b => b.textContent === 'Add to this workout').click())
  }

  function logTwoReps() {
    typeNumber(reps(), 2)
    act(() => container.querySelector('[role="checkbox"][aria-label="Set 1 done"]').click())
  }

  it('keeps Workout Add at the deload prescription and saves the actual without progressing from it', () => {
    start([hold])
    act(() => container.querySelector('[role="checkbox"][aria-label="Set 1 done"]').click())
    addBench()
    const added = () => active().entries[1]
    expect(added().plan.kind).toBe('deloadweek')
    expect(added().sets.map(row => [row.w, row.r])).toEqual([[60, 9], [60, 9]])
    expect(reps().value).toBe('9')
    expect.soft(estimatedRepsForRow(state(), 1, 0)).toBeNull()
    logTwoReps()
    expect.soft(added().sets[1]).toMatchObject({ w: 60, r: 9 })
    act(() => finishWorkoutNow())
    const saved = state().workouts.at(-1)
    expect(saved.excludeFromProgression).toBeUndefined()
    expect(saved.entries[1].sets[0]).toMatchObject({ w: 60, r: 2, done: true })
    expect.soft(saved.entries[1].noProg).toBe(true)
    expect.soft(lastEntryFor(state(), BENCH, 'main').d).toBe('2026-11-18')
    const trend = strengthTrends(state(), 1, new Date()).flatMap(group => group.rows).find(row => row.id === BENCH)
    expect.soft(trend.points.map(point => point.d)).toEqual(['2026-11-11', '2026-11-18'])

    vi.setSystemTime(new Date('2026-12-02T12:00:00'))
    act(() => beginWorkout(['main'], null))
    addBench()
    expect.soft(added().sets[0].w).toBe(60)
    tapHeaderItem()
    expect(reps().value).toBe('')
    expect(estimatedRepsForRow(state(), 1, 0)).toBeNull()
    act(() => markers()[0].querySelector('button').click()) // Undo the ordinary lift's manual exclusion.
    expect.soft(estimatedRepsForRow(state(), 1, 0)).toBe(12)
    logTwoReps()
    expect.soft(added().sets[1]).toMatchObject({ w: 50, r: 6 })
  })

  it('keeps the NFC-added lift out when counting the whole workout again, but counts the timed hold', () => {
    start([hold])
    unlockStructure()
    act(() => { addExerciseToSession(BENCH) })
    expect(active().entries[1].plan.kind).toBe('deloadweek')
    expect.soft(active().entries[1].noProg).toBe(true)
    tapHeaderItem()
    expect.soft(markers()[0].querySelector('button')).toBeNull()
    tapHeaderItem()
    expect(active().entries.map(e => e.noProg)).toEqual([undefined, true])
  })

  it('excludes a lifting prescription rebuilt from a timed entry in Exercise settings', () => {
    start([{ ...bench, mode: 'time', sec: 30 }])
    expect(active().entries[0].noProg).toBeUndefined()
    unlockStructure()
    act(() => container.querySelector('button[aria-label="More"]').click())
    const settings = [...unfold(renderTopSheet()).querySelectorAll('.menu-item')].find(item => item.querySelector('.tt')?.textContent === 'Exercise settings')
    act(() => settings.click())
    const sheet = renderTopSheet()
    act(() => [...sheet.querySelectorAll('button')].find(b => b.textContent === 'Reps').click())
    act(() => [...sheet.querySelectorAll('button')].find(b => b.textContent === 'Done').click())
    expect(active().entries[0]).toMatchObject({ plan: { kind: 'deloadweek' }, noProg: true })
    // The session switch still governs future additions, even if every current lift is a deload.
    tapHeaderItem()
    tapHeaderItem()
    expect(active().entries[0].noProg).toBe(true)
  })
})

// The #203 editor is the same screen on a copy of the saved workout.
describe('the whole-workout switch in the saved-workout editor', () => {
  const done = (id, w) => ({ id, rid: 'main', target: { sets: 1, reps: 5, weight: w }, sets: [{ w, r: 5, done: true }] })
  const counting = { id: 'saved', d: '2026-09-22', start: 1000, end: 2000, routineIds: ['main'], name: 'Main', entries: [done(BENCH, 100), done(ROW, 60)] }
  const excluded = { ...counting, excludeFromProgression: true, entries: counting.entries.map(e => ({ ...e, noProg: true })) }
  const earlier = { id: 'earlier', d: '2026-09-20', start: 0, end: 1, routineIds: ['main'], name: 'Main', entries: [done(BENCH, 90)] }
  const saveButton = () => container.querySelector('button[aria-label="Save changes"]')
  const saved = () => useStore.getState().S.workouts.find(w => w.id === 'saved')

  it('a workout kept out as a whole opens with the switch on; switched off and saved, it counts again', () => {
    renderEditor(excluded)
    expect(active().editingWorkoutId).toBe('saved')
    expect(markers()).toHaveLength(2)
    const item = headerItem()
    expect(isOn(item)).toBe(true)
    act(() => item.click())
    act(() => saveButton().click())

    expect(active()).toBeNull()
    expect(saved()).not.toHaveProperty('excludeFromProgression')
    expect(saved().entries.some(e => 'noProg' in e)).toBe(false)
    expect(lastEntryFor(useStore.getState().S, BENCH, 'main').d).toBe('2026-09-22')
  })

  it('switched on in the editor and saved, the workout is kept out like one finished that way', () => {
    renderEditor(counting)
    act(() => useStore.getState().update(s => { s.workouts.push(clone(earlier)) }))
    tapHeaderItem()
    expect(markers()).toHaveLength(2)
    act(() => saveButton().click())

    expect(saved().excludeFromProgression).toBe(true)
    expect(saved().entries.every(e => e.noProg === true)).toBe(true)
    expect(saved()).not.toHaveProperty('noProg')
    expect(lastEntryFor(useStore.getState().S, BENCH, 'main').d).toBe('2026-09-20')
  })
})
