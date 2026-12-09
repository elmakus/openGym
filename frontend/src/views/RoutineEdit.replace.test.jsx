// @vitest-environment happy-dom
// Replace exercise in the routine editor (#110): the exercise's settings sheet offers Replace,
// the picker chooses the new exercise, and the slot keeps its place and its numbers.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sheets = vi.hoisted(() => ({
  exConfigSheet: vi.fn(), exercisePicker: vi.fn(), glyphPicker: vi.fn(), confirmSheet: vi.fn(),
}))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))
vi.mock('../sheets.jsx', () => sheets)
vi.mock('../components/Media.jsx', () => ({ Thumb: () => null }))
vi.mock('../components/BodyMap.jsx', () => ({ default: () => null }))

import RoutineEdit from './RoutineEdit.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { EXIDX } from '../lib/exercises.js'
import { EXALIAS } from '../lib/exercises-data.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
const BENCH = '0025', DB_BENCH = '0289', ROW = '0027'
const benchSlot = { id: BENCH, sg: 'g1', sets: 4, mode: 'reps', reps: 6, weight: 80, prog: 'double', repsMin: 4, note: 'touch and go', restSec: 180 }
const rowSlot = { id: ROW, sg: 'g1', sets: 3, mode: 'reps', reps: 10, weight: 50 }
let root, host, picker

function mount(workouts = [], routines = []) {
  const S = clone(DEF)
  S.routines = [{ id: 'r1', name: 'Push', emoji: 'dumbbell', ex: [clone(benchSlot), clone(rowSlot)] }, ...routines]
  S.workouts = workouts
  useStore.setState({ S, user: null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<MemoryRouter initialEntries={['/plan/r/r1']}><Routes><Route path="/plan/r/:id" element={<RoutineEdit />} /></Routes></MemoryRouter>))
}
const slots = () => useStore.getState().S.routines[0].ex
// Tap the first row, then Replace on its settings sheet: the picker it opens is returned.
function openReplace() {
  act(() => host.querySelector('[data-routine-row] .item .tap-main').click())
  const onReplace = sheets.exConfigSheet.mock.calls[0][6]
  expect(onReplace).toBeTypeOf('function')
  act(() => onReplace())
  expect(sheets.exercisePicker).toHaveBeenCalledOnce()
  const [onPick, opts] = sheets.exercisePicker.mock.calls[0]
  // #473: the picker is told what it replaces, so it opens on the same muscle.
  expect(opts).toEqual({ title: 'Replace exercise', like: BENCH, training: true })
  return onPick
}

beforeEach(() => {
  localStorage.clear()
  Object.values(sheets).forEach(mock => mock.mockReset())
  picker = { close: vi.fn() }
  sheets.exercisePicker.mockImplementation(() => picker)
  useUI.setState({ toastMsg: '', sheets: [] })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('RoutineEdit — Replace exercise', () => {
  it.each([true, false])('does not replace a slot with another slot’s canonical identity (quick: %s)', quick => {
    mount()
    const [alias, canonical] = Object.entries(EXALIAS).find(([, id]) => id !== BENCH)
    act(() => useStore.getState().update(s => { s.routines[0].ex[1].id = alias }))
    const onPick = openReplace()
    act(() => onPick(EXIDX[canonical], quick))
    expect(slots().map(e => e.id)).toEqual([BENCH, alias])
    expect(sheets.exConfigSheet).toHaveBeenCalledOnce()
  })

  it('blocks a configuration save opened before this routine went live', () => {
    mount()
    act(() => host.querySelector('[data-routine-row] .item .tap-main').click())
    const onSave = sheets.exConfigSheet.mock.calls[0][2]
    act(() => useStore.setState(s => ({ S: { ...s.S, active: { routineIds: ['r1'], entries: [] } } })))
    expect(host.querySelector('[data-tour="routine-add"]').disabled).toBe(true)
    act(() => onSave({ sets: 8, mode: 'reps', reps: 6, weight: 80 }))
    expect(slots()).toEqual([benchSlot, rowSlot])
  })

  it('"+" on a picker row swaps the exercise in place and keeps the slot\'s numbers', () => {
    mount()
    const onPick = openReplace()
    act(() => onPick(EXIDX[DB_BENCH], true))
    expect(slots()).toEqual([{ ...benchSlot, id: DB_BENCH }, rowSlot])
    expect(picker.close).toHaveBeenCalledOnce()
    expect(useUI.getState().toastMsg).toBe('Replaced with “Dumbbell Bench Press”')
  })

  it('a tapped picker row opens the new exercise\'s settings at the slot\'s numbers first', () => {
    mount()
    const onPick = openReplace()
    act(() => onPick(EXIDX[DB_BENCH], false))
    // No replace yet: the settings sheet for the new exercise is open, seeded with the slot.
    expect(slots()[0].id).toBe(BENCH)
    const [ex, seeded, onSave, onDelete, , , , saveLabel] = sheets.exConfigSheet.mock.calls[1]
    expect(ex.id).toBe(DB_BENCH)
    expect(seeded).toEqual({ ...benchSlot, id: DB_BENCH })
    expect(onDelete).toBeNull()
    // Saving there puts the exercise into the slot, and the button says so.
    expect(saveLabel).toBe('Replace')
    act(() => onSave({ sets: 3, mode: 'reps', reps: 8, weight: 30 }))
    // Saved as the sheet left it, in the same place and the same superset.
    expect(slots()[0]).toEqual({ id: DB_BENCH, sg: 'g1', sets: 3, mode: 'reps', reps: 8, weight: 30 })
    expect(slots()[1]).toEqual(rowSlot)
    expect(picker.close).toHaveBeenCalledOnce()
  })

  it('"+" on the exercise already in the slot changes nothing and says nothing', () => {
    mount()
    const onPick = openReplace()
    act(() => onPick(EXIDX[BENCH], true))
    expect(slots()).toEqual([benchSlot, rowSlot])
    expect(picker.close).toHaveBeenCalledOnce()
    expect(useUI.getState().toastMsg).toBe('')
  })

  it('gives a replacement trained in another routine its own weight, not the old exercise\'s', () => {
    // The dumbbells were planned at 30 in the upper-body routine: the bench's 80 is not theirs.
    const upper = { id: 'r2', name: 'Upper', emoji: 'dumbbell', ex: [{ id: DB_BENCH, sets: 3, mode: 'reps', reps: 10, weight: 30 }] }
    const planned = { sets: 3, reps: 10, weight: 30 }
    const workout = {
      id: 'w1', d: '2026-09-01', start: 1, end: 2, name: 'Upper', routineIds: ['r2'],
      entries: [{ id: DB_BENCH, rid: 'r2', target: { sets: 3, mode: 'reps', reps: 10 }, planned, sets: [1, 2, 3].map(() => ({ w: 30, r: 10, done: true })) }],
    }
    mount([workout], [upper])
    const onPick = openReplace()
    act(() => onPick(EXIDX[DB_BENCH], true))
    expect(slots()[0]).toEqual({ ...benchSlot, id: DB_BENCH, weight: 30 })
  })

  it('seeds the new exercise\'s settings from the slot as it is now, not as the editor last drew it', () => {
    mount()
    const onPick = openReplace()
    // Another device raises the bench while the picker is open.
    act(() => useStore.getState().update(s => { s.routines[0].ex[0].sets = 5 }))
    act(() => onPick(EXIDX[DB_BENCH], false))
    expect(sheets.exConfigSheet.mock.calls[1][1]).toEqual({ ...benchSlot, id: DB_BENCH, sets: 5 })
  })

  it('leaves a slot alone that changed under the picker', () => {
    mount()
    const onPick = openReplace()
    // Another device's routine arrives while the picker is open: the rows moved.
    act(() => useStore.getState().update(s => { s.routines[0].ex.reverse() }))
    act(() => onPick(EXIDX[DB_BENCH], true))
    expect(slots().map(e => e.id)).toEqual([ROW, BENCH])
    expect(useUI.getState().toastMsg).toBe('')
  })
})


it('locks routine metadata and rejects a glyph or folder edit opened before Start', () => {
  mount()
  const get = () => useStore.getState().S.routines[0]
  const before = clone(get())
  const folder = () => [...host.querySelectorAll('.lrow')].find(x => x.querySelector('.lrow-t')?.textContent === 'Folder')
  act(() => host.querySelector('[aria-label="Pick an icon"]').click())
  const pick = sheets.glyphPicker.mock.calls[0][1]
  act(() => folder().click())
  const sheet = useUI.getState().sheets.at(-1)
  const h = document.createElement('div')
  document.body.append(h)
  const folderRoot = createRoot(h)
  try {
    act(() => folderRoot.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
    act(() => useStore.setState(s => ({ S: { ...s.S, active: { routineIds: ['r1'], entries: [] } } })))
    expect(host.querySelector('[aria-label="Routine name"]').disabled).toBe(true)
    expect(host.querySelector('[data-routine-fav]').disabled).toBe(true)
    expect(host.querySelector('[aria-label="Pick an icon"]').disabled).toBe(true)
    expect(folder().tagName).toBe('DIV')
    act(() => pick('star'))
    act(() => [...h.querySelectorAll('button')].find(b => b.textContent === 'Archive').click())
    expect(get()).toEqual(before)
    act(() => useStore.setState(s => ({ S: { ...s.S, active: null } })))
    expect(host.querySelector('[aria-label="Routine name"]').disabled).toBe(false)
    expect(folder().tagName).toBe('BUTTON')
    act(() => host.querySelector('[data-routine-fav]').click())
    expect(get().fav).toBe(true)
  } finally {
    act(() => folderRoot.unmount())
    h.remove()
  }
})
