// @vitest-environment happy-dom
// #378 / #358: a custom exercise stored without `custom: true` — what a plan import (a shared
// plan file, a plan from the AI coach) wrote before 1.3.8 — showed no Edit and no Delete, in the
// exercise sheet or in the routine's exercise settings, and its thumbnail went through the
// built-in renderer. Every one of those now asks where the exercise lives, not for the flag.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRoot } from 'react-dom/client'

import { isAssisted, registerCustom } from './lib/exercises.js'
import { shownNameOf } from './lib/exercise-aliases.js'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { _setLangState } from './lib/i18n-core.js'
import { bindUI } from './components/ui.jsx'
import { Thumb } from './components/Media.jsx'
import { customExSheet, exerciseDetailSheet, exConfigSheet } from './sheets.jsx'

bindUI(useUI)

const mounted = []
const S = () => useStore.getState().S

function render(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(el))
  return host
}
const renderTop = () => {
  const sheet = useUI.getState().sheets.at(-1)
  return render(sheet.render(() => useUI.getState().closeSheet(sheet.id)))
}
const buttons = host => [...host.querySelectorAll('button')].map(b => b.textContent.trim())
const click = (host, sel, text) => {
  const el = [...host.querySelectorAll(sel)].find(e => e.textContent.trim() === text)
  if (!el) throw new Error(`nothing with text "${text}"`)
  act(() => el.click())
}
const type = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})

// Exactly what a pre-1.3.8 plan import stored: no flag, no equipment.
const legacy = () => ({ id: 'cx1', n: 'My row', bp: 'back' })
function seed(ex, extra = {}) {
  useStore.setState(s => ({ S: { ...s.S, customEx: [ex], ...extra } }))
  registerCustom([ex])
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  useUI.setState({ sheets: [], toastMsg: '' })
  useStore.setState({ S: structuredClone(DEF), user: null, config: null })
  registerCustom([])
  _setLangState('en', null, null, null)
  document.body.innerHTML = ''
})
afterEach(() => {
  act(() => { mounted.splice(0).forEach(root => root.unmount()) })
  registerCustom([])
})

describe('a custom exercise stored without the flag', () => {
  it('its sheet offers Edit and Delete', () => {
    const ex = legacy()
    seed(ex)
    exerciseDetailSheet(ex)
    const host = renderTop()
    // Delete is the red row at the end of the sheet since 1.4.5 (P6)
    expect(buttons(host)).toEqual(expect.arrayContaining(['Edit', 'Delete exercise']))
  })

  it('Edit opens the form filled in with it', () => {
    const ex = legacy()
    seed(ex)
    exerciseDetailSheet(ex)
    click(renderTop(), 'button', 'Edit')
    const form = renderTop()
    expect(form.textContent).toContain('Edit custom exercise')
    expect(form.querySelector('input.input').value).toBe('My row')
    expect(form.querySelector('.chip.on').textContent).toBe('back')
  })

  it('Delete takes an unlogged exercise out of the routines', () => {
    const ex = legacy()
    seed(ex, {
      routines: [{ id: 'r1', name: 'A', ex: [{ id: 'cx1', sets: 3, reps: 8, w: 40 }, { id: '0027', sets: 3, reps: 8, w: 40 }] }],
    })
    exerciseDetailSheet(ex)
    // a red row at the end of the sheet since 1.4.5 (P6), still with its confirmation
    click(renderTop(), 'button', 'Delete exercise')
    click(renderTop(), 'button', 'Delete')   // the confirmation
    expect(S().customEx).toEqual([])
    expect(S().routines[0].ex.map(e => e.id)).toEqual(['0027'])
  })

  it('leaves an exercise and its logged sets intact if history arrives after opening Delete', () => {
    const ex = legacy()
    seed(ex)
    exerciseDetailSheet(ex)
    click(renderTop(), 'button', 'Delete exercise')
    const ask = renderTop()
    const w = { d: '2026-09-01', entries: [{ id: ex.id, sets: [{ r: 8, w: 40, done: true }] }] }
    act(() => useStore.setState(s => ({ S: { ...s.S, workouts: [w] } })))
    click(ask, 'button', 'Delete')
    expect(S().customEx).toEqual([ex])
    expect(S().workouts).toEqual([w])
  })

  it('saves a display rename but not a stale equipment or muscle edit when history arrives', () => {
    const ex = { ...legacy(), n: 'Assisted Pull-up', eq: 'leverage machine', tg: 'lats', primaries: ['lats'] }
    seed(ex)
    customExSheet(ex)
    const form = renderTop()
    click(form, '[data-tour="cx-bp"] button', 'chest')
    click(form, '[data-tour="cx-eq"] button', 'dumbbell')
    type(form.querySelector('[data-tour="cx-name"]'), 'My pull-up')
    type(form.querySelector('textarea'), 'Start with straight arms.')
    const w = { d: '2026-09-01', entries: [{ id: ex.id, sets: [{ r: 8, w: 0, done: true }] }] }
    act(() => useStore.setState(s => ({ S: { ...s.S, workouts: [w] } })))
    click(form, 'button', 'Save')
    expect(S().customEx[0]).toMatchObject({ ...ex, desc: 'Start with straight arms.' })
    expect(shownNameOf(S().customEx[0], S().exShownName, S().exAliases)).toBe('My pull-up')
    expect(isAssisted(ex.id)).toBe(true)
    expect(S().workouts).toEqual([w])
  })

  it('the routine exercise settings offer "Edit or delete this exercise"', () => {
    const ex = legacy()
    seed(ex)
    exConfigSheet(ex, { id: 'cx1', sets: 3, reps: 8, w: 40 }, () => {})
    expect(buttons(renderTop())).toContain('Edit or delete this exercise')
  })

  it('keeps a logged slot’s measurement and resistance but still saves its set count', () => {
    const ex = { ...legacy(), eq: 'dumbbell' }
    const slot = { id: ex.id, mode: 'reps', sets: 3, reps: 16, side: true, weight: 10, dbLoad: 'each', assisted: false }
    const logged = { sides: { L: { w: 10, r: 9, done: true }, R: { w: 12, r: 8, done: true } }, done: true }
    const w = { d: '2026-09-01', entries: [{ id: ex.id, target: slot, sets: [logged] }] }
    seed(ex, { workouts: [w] })
    let saved
    exConfigSheet(ex, slot, cfg => { saved = cfg }, null, null, null, null, undefined, { plan: true })
    const form = renderTop()
    expect(form.querySelector('.seg-range button').disabled).toBe(true)
    expect([...form.querySelectorAll('.seg-inline button')].find(b => b.textContent === 'Both')?.disabled).toBe(true)
    expect(form.querySelector('[aria-label="Per side"][role="switch"]')?.disabled).toBe(true)
    act(() => form.querySelector('[aria-label="Sets: Increase"]').click())
    click(form, 'button', 'Save')
    expect(saved).toMatchObject({ mode: 'reps', sets: 4, side: true, dbLoad: 'each', assisted: false })
    expect(S().workouts).toEqual([w])
  })

  it('its thumbnail is the custom one, never a dataset image', () => {
    const ex = { ...legacy(), img: 'stray.jpg' }
    seed(ex)
    const host = render(<Thumb ex={ex} />)
    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('.thumb-x')).toBeTruthy()
  })

  it('equipment from an import that the list lacks counts as picked, so Save works', () => {
    const ex = { ...legacy(), eq: 'custom', custom: true }
    seed(ex)
    customExSheet(ex)
    const form = renderTop()
    expect([...form.querySelectorAll('.chip.on')].map(c => c.textContent)).toContain('custom')
    type(form.querySelector('input.input'), 'My cable row')
    click(form, 'button', 'Save')
    expect(S().customEx[0]).toMatchObject({ id: 'cx1', n: 'My cable row', eq: 'custom' })
  })
})

describe('the store heals it', () => {
  it('a copy that enters the store gets the flag back, without a new stamp on the entry', () => {
    useStore.getState().replaceState({ ...structuredClone(DEF), customEx: [{ ...legacy(), _ts: 7 }] })
    expect(S().customEx[0]).toMatchObject({ id: 'cx1', custom: true, eq: '', _ts: 7 })
    const healed = S().customEx
    useStore.getState().update(s => { s.restDefault = 90 })
    expect(S().customEx[0]._ts).toBe(7)   // healing twice changes nothing
    expect(S().customEx[0]).toEqual(healed[0])
  })
})
