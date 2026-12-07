// @vitest-environment happy-dom
// Saving the #203 editor with every set unticked or removed: it would save a workout with nothing
// in it, which the history still lists and counts as a training day. It offers to delete the
// workout instead, with Keep editing as the way back to the sets.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { editCompletedSession } from '../lib/session-edit.js'
import { bindWatchAppActions, drainWatchEvents, patchSetIn, _resetWatchSync, _setWatchPluginForTest } from '../lib/watch-sync.js'
import { workoutVolume } from '../lib/history.js'
import { stampWorkout } from '../lib/sync-merge.js'
import { mergeScoped, scopedState } from '../../../api/tokens.js'
import { stampPut } from '../../../api/sync-stamps.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})), appBase: () => '/' }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
const done = (id, w) => ({ id, target: { sets: 1, reps: 5, weight: w }, sets: [{ w, r: 5, done: true }] })
const saved = { id: 'saved', d: '2026-09-22', start: 1000, end: 2000, routineIds: [], name: 'Push', entries: [done('0025', 80), done('0027', 60)], prs: [] }
const other = { id: 'other', d: '2026-09-20', start: 0, end: 1, routineIds: [], name: 'Pull', entries: [done('0027', 55)], prs: [] }

let root
let container
let sheetRoot
let sheetContainer

function renderEditor(extra = {}) {
  const S = clone(DEF)
  S.workouts = [clone(other), { ...clone(saved), ...extra }]
  S.workoutView = 'list'
  editCompletedSession(S, 'saved')
  useStore.setState({ S, user: null, ready: true })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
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
// Sheets render through nested act() calls, so they are opened before an act() that taps them.
const button = (host, text) => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text)
const S = () => useStore.getState().S
const untickAll = () => act(() => useStore.getState().update(s => { s.active.entries.forEach(e => e.sets.forEach(set => { set.done = false })) }))
const tapSave = () => act(() => container.querySelector('button[aria-label="Save changes"]').click())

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

const openSide = { w: null, r: null, done: false }
function pairWorkout(L, R) {
  const target = { mode: 'reps', side: true, sets: 1, reps: 16, weight: 20 }
  const entry = { id: '0294', target, planned: { ...target, policy: 'adp' } }
  const row = { sid: 'pair', w: Math.max(L.w, R.w), r: L.r + R.r, done: false, at: L.at, rpe: L.rpe, sides: { L, R } }
  if (R.w != null) return { ...saved, entries: [{ ...entry, sets: [row] }] }
  // The token recovers only L of an omitted occurrence. The server retains the frozen plan and empty R.
  const gap = { ...entry, position: 0, sets: [{ sid: 'pair', ...openSide, sides: { L: openSide, R: openSide } }] }
  const stored = { unit: 'kg', workouts: [{ ...saved, entries: [], adpDeferred: [gap] }] }
  const scopes = { workouts: 'apply' }
  const { workouts } = clone(scopedState(stored, scopes))
  workouts[0].entries.push({ id: entry.id, sets: [row] })
  const { next } = mergeScoped(stored, { workouts }, scopes)
  const recovered = stampPut(stored, next, { overRead: true, now: 1200 }).workouts[0]
  expect(recovered).not.toHaveProperty('adpDeferred')
  expect(recovered.entries[0]).toMatchObject({ ...entry, sets: [row] })
  return recovered
}

const seededSide = { w: 25, r: 8, done: false }
it.each([
  ['Save changes', 11, seededSide, 'tick'], ["Don't save", 10, seededSide, 'tick'],
  ['Save changes', 11, openSide, 'tick'], ["Don't save", 10, openSide, 'tick'],
  ['Save changes', 11, openSide, 'manual zero'],
  ['Save changes', 11, { ...openSide, sec: 4 }, 'watch omitted load and reps'],
])('%s after editing the left side (L saves %i reps; R opened at %j; %s)', async (exit, reps, R, scenario) => {
  const L = { w: 20, r: 10, done: true, at: 1100, rpe: 8 }
  renderEditor(pairWorkout(L, R))
  act(() => container.querySelector('button[aria-label^="Set 1 (Left): Reps: Increase"]').click())
  expect(S().active.entries[0].sets[0].sides.L.r).toBe(11)
  if (scenario === 'manual zero') {
    const input = container.querySelector('.stp.w input[aria-label^="Set 1 (Right):"]')
    act(() => container.querySelector('.stp.w button[aria-label^="Set 1 (Right):"][aria-label*=": Increase"]').click())
    expect(S().active.entries[0].sets[0].sides.R.w).toBeGreaterThan(0)
    act(() => {
      Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, '0')
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '0' }))
    })
    expect(S().active.entries[0].sets[0].sides.R).toMatchObject({ w: 0, adpZero: true })
  }

  const hr = { avg: 120, max: 136 }
  const missing = scenario === 'watch omitted load and reps'
  const event = { id: 'wrist-right', type: 'setDone', wid: 'saved', exId: '0294', sid: 'pair', side: 'R',
    entryIdx: 0, setIdx: 0, at: 1500, ...(missing ? {} : { w: 25, r: 7 }), unit: 'kg', rir: 0, hr }
  const right = { ...R, done: true, at: event.at, rir: 0, ...(missing ? { adpUnverified: true } : { w: 25, r: 7 }) }
  const persisted = () => JSON.parse(localStorage.getItem('gym_state_v1')).workouts.find(w => w.id === event.wid)
  const patchSet = vi.fn((where, fields, opts) => useStore.getState().update(s => {
    patchSetIn(s, where, fields, stampWorkout, { ...opts, recount: w => { w.vol = workoutVolume(w) } })
  }))
  const unbind = bindWatchAppActions({ patchSet })
  try {
    await drainWatchEvents()
    const ack = vi.fn(() => persisted().entries[0].sets[0])
    _setWatchPluginForTest({ drain: async () => ({ events: [event] }), ack }, useStore.getState)
    await act(async () => { await drainWatchEvents() })
    expect(ack).toHaveBeenCalledWith({ ids: [event.id] })
    expect(ack.mock.results[0].value.sides).toEqual({ L, R: right })

    act(() => container.querySelector('button[aria-label="Close editor"]').click())
    const choice = button(renderTopSheet(), exit)
    act(() => choice.click())
    await act(async () => { await drainWatchEvents() })
    expect(patchSet).toHaveBeenCalledTimes(1)
    expect(S().active).toBeNull()
    if (scenario === 'manual zero') {
      expect(persisted().entries[0].sets[0].sides).toEqual({ L: { ...L, r: reps }, R: { w: 0, r: 0, done: false, adpZeroIntent: true } })
      expect(persisted().vol).toBe(20 * reps)
    } else {
      expect(persisted().entries[0].sets).toMatchObject([{ sid: 'pair', done: true, at: event.at, hr, r: missing ? reps : reps + 7, w: missing ? 20 : 25, rir: 0,
        sides: { L: { ...L, r: reps }, R: right } }])
      expect(persisted().entries[0].sets[0].adpAnchor).toBe(missing ? undefined : true)
      expect(persisted().vol).toBe(20 * reps + (missing ? 0 : 25 * 7))
    }
  } finally { unbind(); _resetWatchSync() }
})

it('saves a re-entered ADP zero as a fact only on a completed row', () => {
  const entry = done('0841', 0)
  entry.target.sets = 2
  entry.planned = { ...entry.target, policy: 'adp' }
  entry.sets.push({ w: 0, r: 5, done: false })
  renderEditor({ entries: [entry] })
  const fields = container.querySelectorAll('.stp.w input')
  expect(fields).toHaveLength(2)
  for (const field of fields) {
    expect(field.value).toBe('0')
    act(() => field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '0' })))
  }
  const savedRows = () => S().workouts.find(w => w.id === 'saved').entries[0].sets
  expect(savedRows()).toEqual(entry.sets)
  tapSave()
  expect(savedRows()[0]).toMatchObject({ done: true, w: 0, adpZero: true })
  expect(savedRows()[1]).toMatchObject({ done: false, w: 0, adpZeroIntent: true })
  expect(savedRows()[1]).not.toHaveProperty('adpZero')
  act(() => useStore.getState().update(s => { editCompletedSession(s, 'saved') }))
  const open = container.querySelectorAll('.stp.w input')[1]
  act(() => {
    Object.getOwnPropertyDescriptor(open.constructor.prototype, 'value').set.call(open, '')
    open.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
  })
  tapSave()
  expect(savedRows()[1]).not.toHaveProperty('adpZeroIntent')
  expect(savedRows()[0].adpZero).toBe(true)
})

describe('saving an edit that leaves no set', () => {
  it('asks to delete the workout instead; Keep editing goes back with nothing saved', () => {
    renderEditor()
    untickAll()
    tapSave()

    const dialog = renderTopSheet()
    expect(dialog.querySelector('h3').textContent).toBe('Delete workout?')
    expect(dialog.textContent).toContain('No sets are left in this workout, so there is nothing to save. Delete it from your history?')
    expect(button(dialog, 'Delete workout').className).toContain('danger')
    act(() => button(dialog, 'Keep editing').click())

    expect(useUI.getState().sheets).toHaveLength(0)
    expect(S().active.editingWorkoutId).toBe('saved')
    expect(S().workouts.find(w => w.id === 'saved').entries).toHaveLength(2)
    expect(useUI.getState().toastMsg).toBe('')
  })

  it('says the workout\'s photos and videos go with it, when it has any', () => {
    const ref = n => ({ kind: 'image', hash: String(n).repeat(64), mime: 'image/webp', size: 10, width: 8, height: 6, at: 1 })
    renderEditor({ media: [ref(1), ref(2), ref(3)] })
    untickAll()
    tapSave()
    expect(renderTopSheet().textContent).toContain('Delete it from your history? Its 3 photos or videos are deleted with it.')
  })

  it('Delete workout takes it out of the history and closes the editor', () => {
    renderEditor()
    untickAll()
    tapSave()
    const remove = button(renderTopSheet(), 'Delete workout')
    act(() => remove.click())

    expect(S().active).toBeNull()
    expect(S().workouts.map(w => w.id)).toEqual(['other'])
    expect(useUI.getState().toastMsg).toBe('Workout deleted')
  })

  it('asks the same when every exercise was removed, and from the close button’s Save changes', () => {
    renderEditor()
    act(() => useStore.getState().update(s => { s.active.entries = [] }))
    act(() => container.querySelector('button[aria-label="Close editor"]').click())
    const save = button(renderTopSheet(), 'Save changes')
    act(() => save.click())

    const dialog = renderTopSheet()
    expect(dialog.querySelector('h3').textContent).toBe('Delete workout?')
    act(() => button(dialog, 'Delete workout').click())
    expect(S().workouts.map(w => w.id)).toEqual(['other'])
  })

  it('an edit with a set left saves as before, with no question', () => {
    renderEditor()
    act(() => useStore.getState().update(s => { s.active.entries[1].sets[0].done = false }))
    tapSave()

    expect(useUI.getState().sheets).toHaveLength(0)
    expect(S().active).toBeNull()
    const kept = S().workouts.find(w => w.id === 'saved')
    expect(kept.entries.map(e => e.id)).toEqual(['0025'])
    expect(useUI.getState().toastMsg).toBe('Workout updated')
  })
})
