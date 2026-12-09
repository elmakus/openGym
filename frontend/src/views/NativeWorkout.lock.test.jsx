// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { menuItemsOf } from '../lib/menu-items.js'
import { structureLocked, setRowBlocked } from '../lib/workout-controls.js'

vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))
globalThis.IS_REACT_ACT_ENVIRONMENT = true
let root, host
const active = () => useStore.getState().S.active
const menu = () => {
  act(() => host.querySelector('[aria-label="Workout options"]').click())
  const sheet = useUI.getState().sheets.at(-1)
  return menuItemsOf(sheet.render(sheet.close).props)
}
function mount(extra = {}) {
  const S = structuredClone(DEF)
  S.active = { id: 'native', d: '2026-12-09', start: Date.now(), name: 'Native', cur: 0,
    entries: [{ id: '0025', target: { mode: 'reps', sets: 2, reps: 8 }, sets: [
      { sid: 'a', w: 50, r: 8, done: false }, { sid: 'b', w: 50, r: 8, done: false },
    ] }], ...extra }
  useStore.setState({ S, user: null, ready: true })
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}
beforeEach(() => {
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', toastAction: null, timer: null, work: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  useUI.getState().dismissToast()
  host.remove()
})
it('retains native freestyle and planned unlock state and permits nonsequential logging', () => {
  mount({ routineId: 'r', structureUnlocked: true })
  expect(structureLocked(active())).toBe(false)
  expect(structureLocked({ ...active(), routineId: null, structureUnlocked: undefined })).toBeNull()
  act(() => menu().find(x => x.label === 'Lock workout structure').onClick())
  expect(structureLocked(active())).toBe(true)
  expect(setRowBlocked(active(), 0, 1)).toBe(false)
  act(() => menu().find(x => x.label === 'Unlock workout structure').onClick())
  expect(structureLocked(active())).toBe(false)
})
it.each([false, true])('native bulk Log retains Undo and refuses to overwrite a newer fact (%s)', newer => {
  mount({ routineId: 'r' })
  const all = menu().find(x => x.label === 'Mark all sets done')
  expect(all).toBeTruthy()
  act(() => all.onClick())
  expect(active().entries[0].sets.every(x => x.done)).toBe(false)
  const confirm = useUI.getState().sheets.at(-1)
  act(() => confirm.render(confirm.close).props.onConfirm())
  expect(active().entries[0].sets.every(x => x.done)).toBe(true)
  expect(useUI.getState().timer).toBeNull()
  if (newer) act(() => useStore.getState().update(s => { s.active.entries[0].sets[1].r = 7 }))
  act(() => useUI.getState().runToastAction())
  expect(active().entries[0].sets.map(x => [x.done, x.r])).toEqual(newer ? [[true, 8], [true, 7]] : [[false, 8], [false, 8]])
})
