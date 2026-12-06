// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { makeSideSet, syncSideAggregate } from '../lib/workout-model.js'
import { buildSessionEntries } from '../lib/session-start.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { stampAdpAnchor } from '../lib/progression.js'
import { buildSnapshot } from '../lib/watch-sync.js'
import { garminSnapshot } from '../lib/garmin-snapshot.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
const SQUAT = '0043'

let root, container, sheetRoot, sheetContainer

function mount(entry, over = {}, view = 'focus') {
  const S = clone(DEF)
  S.unit = 'lb'
  Object.assign(S, over)
  S.active = {
    id: 'focus-test', d: '2026-09-28', start: Date.now(), routineId: null,
    name: 'Focus', bw: null, cur: 0, workoutView: view, entries: [entry],
  }
  useStore.setState({ S, user: null, ready: true })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}

// The rarely used rows sit folded under More (MenuSheet's `more`, v1.4.4): open it like a user would.
const unfold = c => { const m = c.querySelector('.menu-more'); if (m) act(() => m.click()); return c }
function openMenu() {
  act(() => container.querySelector('button[aria-label="More"]').click())
  const sheet = useUI.getState().sheets.at(-1)
  sheetContainer = document.createElement('div')
  document.body.appendChild(sheetContainer)
  sheetRoot = createRoot(sheetContainer)
  act(() => sheetRoot.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return unfold(sheetContainer)
}

beforeEach(() => {
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
})

afterEach(() => {
  if (sheetRoot) act(() => sheetRoot.unmount())
  if (sheetContainer) sheetContainer.remove()
  if (root) act(() => root.unmount())
  if (container) container.remove()
  sheetRoot = sheetContainer = root = container = null
  useUI.getState().stopRest()
})

describe('Focus workout view', () => {
  it('keeps the unequal first pair in Last time and carries its edited warm-up', async () => {
    const cfg = { id: '0007', side: true, sets: 2, weight: 20, repsMin: 16, reps: 24, prog: 'adp' }
    const routine = { id: 'R', ex: [cfg] }
    const S = { unit: 'kg', routines: [routine], workouts: [], lastFrom: 'compatible', startFrom: 'last' }
    const [entry] = buildSessionEntries(S, routine)
    const side = (w, r, rir) => ({ w, r, rir, done: true })
    const pair = (L, R) => syncSideAggregate({ sides: { L, R } })
    entry.sets = [
      { ...pair(side(7.5, 8), side(7.5, 8)), phase: 'warmup', edited: true },
      pair(side(20, 6, 1), side(25, 14, 3)), pair(side(30, 14), side(30, 14)),
    ]
    stampAdpAnchor(entry)
    const saved = buildCompletedWorkout({ id: 'past', d: '2026-08-01', start: 1, routineIds: ['R'], entries: [entry] }, { end: 2 })
    S.workouts.push(saved)
    const before = structuredClone(saved)
    const [opened] = buildSessionEntries(S, routine)
    expect(opened.plan).toMatchObject({ kind: 'first', weight: 20 })
    expect.soft(opened.sets.map(s => [s.sides.L.w, s.sides.R.w])).toEqual([[7.5, 7.5], [20, 20], [20, 20]])
    await act(async () => mount(opened, S, 'cards'))
    const facts = /20×6.*25×14/
    expect.soft(container.querySelector('.refline')?.textContent).toMatch(facts)
    const snapshot = buildSnapshot(useStore.getState().S)
    expect.soft(snapshot.active.entries[0].last).toMatch(facts)
    expect.soft(garminSnapshot(snapshot).active.entries[0].last).toMatch(facts)
    act(() => useStore.setState(({ S }) => ({ S: { ...S, active: { ...S.active, workoutView: 'focus' } } })))
    expect.soft(container.querySelector('.focus-last')?.textContent).toBe('Last time · 1 Aug')
    expect(saved.entries[0].sets[1]).toMatchObject({ adpAnchor: true, sides: { L: side(20, 6, 1), R: side(25, 14, 3) } })
    expect(saved).toEqual(before)
  })
  it('keeps a recorded zero RIR when the effort display changes scale', () => {
    mount({ id: SQUAT, target: { mode: 'reps', sets: 1, reps: 10 },
      sets: [{ w: 50, r: 10, rir: 0, done: false }] }, { effort: 'rir' })
    expect(container.querySelector('.focus-effort').textContent).toBe('0')
    act(() => useStore.setState(s => ({ S: { ...s.S, effort: 'rpe' } })))
    expect(container.querySelector('.focus-effort').textContent).toBe('RPE')
    expect(useStore.getState().S.active.entries[0].sets[0].rir).toBe(0)
  })

  it('shows the ADP equipment limit', () => {
    mount({ id: SQUAT, target: { mode: 'reps', sets: 1, reps: 10 },
      planned: { sets: 1, reps: 10, policy: 'adp' },
      plan: { policy: 'adp', kind: 'hold', why: ['No heavier weight is available.'] },
      sets: [{ w: 50, r: 10, done: false }] })
    expect(container.querySelector('.focus-guidance').textContent).toContain('No heavier weight is available.')
  })

  // TestFlight 11-08: the band chips were on the set list only.
  it('picks the bands of the set on screen, as the list does', () => {
    mount({ id: SQUAT, target: { sets: 1, reps: 10 }, sets: [{ w: 0, r: 10, done: false }] }, {
      bands: [{ id: 'b-red', name: 'Red', color: '#eb5757', level: 'Heavy' }], bandEx: { [SQUAT]: true },
    })
    const chip = [...container.querySelectorAll('.focus-bands .chip.band')].find(b => b.textContent.includes('Red'))
    expect(chip).toBeTruthy()
    expect(chip.textContent).toContain('Heavy')
    act(() => chip.click())
    expect(useStore.getState().S.active.entries[0].sets[0].bands).toEqual(['b-red'])
  })

  // FocusView.css spaces the steppers and greys a finished set's numbers through .focus-set,
  // which the set's wrapper had lost: the label sat closer to the stepper above it than to its own.
  it('gives the set its focus-set class, with complete once it is done', () => {
    mount({ id: SQUAT, target: { sets: 2, reps: 5 }, sets: [{ w: 95, r: 5, done: true }, { w: 95, r: 5, done: false }] })
    const set = container.querySelector('[data-testid="focus-set"]')
    expect(set.classList.contains('focus-set')).toBe(true)
  })

  it('omits a plan that repeats the prescription and keeps plate guidance in the badge row', () => {
    mount({
      id: SQUAT,
      target: { sets: 1, reps: 5, weight: 95 },
      planned: { sets: 1, reps: 5, weight: 95 },
      plan: { kind: 'up' },
      sets: [{ w: 95, r: 5, done: false }],
    })

    const summary = container.querySelector('.focus-prescription')
    expect(summary.textContent).not.toContain('Plan:')
    const plate = summary.querySelector('.focus-badge.plate')
    expect(plate).toBeTruthy()
    expect(plate.textContent).toContain('25 per side')
    expect(container.querySelector('.plateline')).toBeNull()
  })

  it('shows only a changed plan as a badge because the prescription already shows today', () => {
    mount({
      id: SQUAT,
      target: { sets: 4, reps: 8, weight: 95 },
      planned: { sets: 3, reps: 5, weight: 95 },
      plan: { kind: 'up' },
      sets: Array.from({ length: 4 }, () => ({ w: 95, r: 8, done: false })),
    })

    const summary = container.querySelector('.focus-prescription')
    const plan = summary.querySelector('.focus-badge.plan')
    expect(plan).toBeTruthy()
    expect(plan.textContent).toBe('Plan: 3 × 5')
    expect(summary.textContent).toContain('8 Reps')
    expect(summary.textContent).not.toContain('today')
  })

  // Issue #1104: after a weight increase double progression aims at the floor of its range, so
  // target.reps equals target.repsMin. The badge used to print "8–8" instead of the plan's range.
  it('shows the plan\'s whole rep range when today aims at the floor of it', () => {
    mount({
      id: SQUAT,
      target: { sets: 3, reps: 8, repsMin: 8, weight: 95 },
      planned: { sets: 3, reps: 12, repsMin: 8, weight: 95 },
      plan: { kind: 'up' },
      sets: Array.from({ length: 3 }, () => ({ w: 95, r: 8, done: false })),
    })

    const summary = container.querySelector('.focus-prescription')
    expect(summary.textContent).toContain('8–12 Reps')
    expect(summary.textContent).not.toContain('8–8')
  })

  it('keeps a rep range readable when there is no plan to read it from', () => {
    mount({
      id: SQUAT,
      target: { sets: 3, reps: 12, repsMin: 8, weight: 95 },
      sets: Array.from({ length: 3 }, () => ({ w: 95, r: 12, done: false })),
    })

    expect(container.querySelector('.focus-prescription').textContent).toContain('8–12 Reps')
  })

  it('offers the per-exercise progression switch and marks the current exercise', () => {
    mount({ id: SQUAT, target: { sets: 1, reps: 5, weight: 95 }, sets: [{ w: 95, r: 5, done: false }] })

    const item = [...openMenu().querySelectorAll('.menu-item')]
      .find(el => el.querySelector('.tt')?.textContent === 'Don’t count for progression')
    expect(item).toBeTruthy()
    act(() => item.click())

    expect(useStore.getState().S.active.entries[0].noProg).toBe(true)
    const status = container.querySelector('.focus-prescription .focus-badge.warning')
    expect(status).toBeTruthy()
    expect(status.textContent).toContain('Not counted for progression')
    expect(container.querySelector('.noprog')).toBeNull()
  })

  // Discord: "In Focus mode, how do I add an extra set?" The ⋯ menu has it now, with the warm-up,
  // like the Cards layout's buttons; the new set is the one on screen when the others are done.
  it('adds a set and a warm-up set from the exercise menu', () => {
    mount({ id: SQUAT, target: { sets: 2, reps: 5, weight: 95 }, sets: [{ w: 95, r: 5, done: true }, { w: 95, r: 5, done: true }] })
    const pick = label => {
      const item = [...openMenu().querySelectorAll('.menu-item')].find(el => el.querySelector('.tt')?.textContent === label)
      expect(item, label).toBeTruthy()
      act(() => item.click())
      act(() => sheetRoot.unmount()); sheetContainer.remove(); sheetRoot = sheetContainer = null
    }
    pick('Add set')
    const sets = () => useStore.getState().S.active.entries[0].sets
    expect(sets()).toHaveLength(3)
    expect(sets()[2]).toMatchObject({ w: 95, r: 5, done: false })
    expect(container.querySelectorAll('.focus-dots button')).toHaveLength(3)
    expect(container.querySelector('.focus-dots button.active').getAttribute('aria-label')).toBe('Set 3')
    pick('Add warm-up set')
    expect(sets()).toHaveLength(4)
    expect(sets().filter(row => row.phase === 'warmup' || row.warmup)).toHaveLength(1)
  })

  it('title-cases the exercise menu\'s heading like the Cards layout does', () => {
    mount({ id: SQUAT, target: { sets: 1, reps: 5, weight: 95 }, sets: [{ w: 95, r: 5, done: false }] })
    expect(openMenu().querySelector('h3').className).toBe('capitalize')
  })

  it('uses the exercise rest-pause duration for a new burst', () => {
    mount({
      id: SQUAT,
      target: { sets: 1, reps: 5, weight: 95, intensifier: { type: 'restpause', restSec: 7 } },
      sets: [{ w: 95, r: 5, done: false }],
    })

    act(() => container.querySelector('button[aria-label="Set menu"]').click())
    const sheet = useUI.getState().sheets.at(-1)
    sheetContainer = document.createElement('div')
    document.body.appendChild(sheetContainer)
    sheetRoot = createRoot(sheetContainer)
    act(() => sheetRoot.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
    const item = [...sheetContainer.querySelectorAll('.menu-item')]
      .find(el => el.querySelector('.tt')?.textContent === 'Add burst')
    act(() => item.click())

    expect(useStore.getState().S.active.entries[0].sets[0].clusters[0].restSec).toBe(7)
  })
})

// The speed stepper follows the profile's speed unit like the set row does (lib/speed.js): shown,
// stepped and typed in mph, stored in km/h. It used to say km/h whatever the setting.
describe('Focus view cardio speed', () => {
  const BIKE = '2138'   // stationary bike, cardio
  const bike = () => ({ id: BIKE, target: { sets: 1, min: 20, speed: 8 }, sets: [{ min: 20, speed: 8, done: false }] })
  const cell = () => container.querySelector('button[aria-label="Increase speed"]').closest('.stp-w')
  const stored = () => useStore.getState().S.active.entries[0].sets[0].speed
  const type = value => {
    const input = cell().querySelector('input')
    act(() => {
      Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('reads, steps and takes typing in mph for a profile in pounds, and stores km/h', () => {
    mount(bike())
    expect(cell().querySelector('.stp-l').textContent).toBe('Speed (mph)')
    expect(cell().querySelector('input').value).toBe('4.97')   // 8 km/h
    act(() => container.querySelector('button[aria-label="Increase speed"]').click())
    expect(stored()).toBe(8.8)
    type('6')
    expect(stored()).toBe(9.66)
  })

  it('follows a chosen unit over the weight unit, and leaves km/h as it was', () => {
    mount(bike(), { unit: 'kg', speedUnit: 'mph' })
    expect(cell().querySelector('.stp-l').textContent).toBe('Speed (mph)')
    act(() => root.unmount()); container.remove()
    mount(bike(), { speedUnit: 'kmh' })
    expect(cell().querySelector('.stp-l').textContent).toBe('Speed (km/h)')
    expect(cell().querySelector('input').value).toBe('8')
    act(() => container.querySelector('button[aria-label="Increase speed"]').click())
    expect(stored()).toBe(8.5)
  })
})

describe('ADP load input evidence', () => {
  const load = () => container.querySelector('input[aria-label="load"], .stp.w input')
  const type = value => act(() => {
    const input = load()
    input.focus()
    Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: value ? 'insertText' : 'deleteContentBackward', data: value || null }))
  })
  const row = () => useStore.getState().S.active.entries[0].sets[0]
  const entry = (id, w, side = false, policy = 'adp') => {
    const target = { mode: 'reps', sets: 1, reps: 8, repsMin: 6, weight: w, side }
    const set = { w, r: 8, done: false }
    return { id, target, planned: { ...target, policy }, sets: [side ? makeSideSet(set) : set] }
  }

  it.each([['cards', false], ['focus', false], ['cards', true], ['focus', true]])(
    'confirms a re-entered zero in %s (separate sides: %s)', (view, side) => {
      mount(entry(side ? '0017' : '0841', 0, side), { unit: 'kg' }, view)
      const edited = () => side ? row().sides.L : row()
      expect(load().value).toBe('0')
      act(() => { load().focus(); load().blur() })
      expect(edited()).not.toHaveProperty('adpZero')
      type('0')
      act(() => {
        load().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        load().blur()
      })
      expect.soft(edited()).toMatchObject({ w: 0, adpZero: true, weightOrigin: 'manual', done: false })
      if (side) {
        expect(row().sides.R).not.toHaveProperty('adpZero')
        expect(row()).not.toHaveProperty('adpZero')
      }
      type('')
      expect(edited().w).toBe(0)
      expect(edited()).not.toHaveProperty('adpZero')
      type('0')
      expect(edited()).toMatchObject({ w: 0, adpZero: true, weightOrigin: 'manual' })
    })

  it.each([['0841', 5, 'adp'], ['0025', 0, 'adp'], ['0841', 0, 'linear']])(
    'leaves an unchanged load alone outside ADP zero entry (%s, %i, %s)', (id, w, policy) => {
      mount(entry(id, w, false, policy), { unit: 'kg' }, 'cards')
      type(String(w))
      expect(row()).not.toHaveProperty('adpZero')
      expect(row()).not.toHaveProperty('weightOrigin')
    })

  it.each([[false, '8'], [true, '14']])('reveals reps at zero assistance (entered: %s)', (entered, expected) => {
    const lift = entry('0017', 0)
    const workouts = [1, 2].map(days => {
      const start = Date.now() - days * 86400000
      return { id: 'past-' + days, start, d: new Date(start).toISOString().slice(0, 10), bw: 80,
        entries: [{ ...lift, sets: [{ w: 0, r: 12, done: true, adpZero: true }] }] }
    })
    mount(lift, { unit: 'kg', workouts, bodyweight: [{ d: workouts[1].d, w: 80 }], wc: { hideSuggestedReps: true } })
    if (entered) { type(''); type('0') }
    expect(container.querySelector('input[aria-label="reps"]').value).toBe('')
    act(() => container.querySelector('button[aria-label="Increase reps"]').click())
    expect(container.querySelector('input[aria-label="reps"]').value).toBe(expected)
    expect(row().done).toBe(false)
  })

  it('distinguishes blank, typed zero, and a step from positive load', () => {
    mount({ id: '0017', target: { sets: 1, reps: 8, weight: 5 }, planned: { policy: 'adp', sets: 1, reps: 8, repsMin: 6 },
      sets: [{ w: 5, r: 8, done: false }] })
    type('')
    expect(row().w).toBe(0)
    expect(row()).not.toHaveProperty('adpZero')
    type('0')
    expect(row()).toMatchObject({ w: 0, adpZero: true })
    type('')
    expect(row()).not.toHaveProperty('adpZero')
    act(() => container.querySelector('button[aria-label="Decrease load"]').click())
    expect(row()).not.toHaveProperty('adpZero')
    act(() => container.querySelector('button[aria-label="Increase load"]').click())
    expect(row().w).toBeGreaterThan(0)
    act(() => container.querySelector('button[aria-label="Decrease load"]').click())
    expect(row()).toMatchObject({ w: 0, adpZero: true })
  })
})

describe('Hide suggested reps — workout layouts', () => {
  const entry = () => ({
    id: SQUAT, target: { mode: 'reps', sets: 2, reps: 10, repsMin: 6 },
    sets: [{ w: 95, r: 8, done: false }, { w: 95, r: 8, done: false }],
  })
  const reps = () => [...container.querySelectorAll('input')].find(input => /(?:^|: )reps(?:,|$)/i.test(input.getAttribute('aria-label') || ''))
  const row = () => useStore.getState().S.active.entries[0].sets[0]
  const type = (input, value) => act(() => {
    Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const pref = { wc: { hideSuggestedReps: true } }

  it.each(['cards', 'list', 'compact', 'focus'])('shows and logs the prescribed deload reps in %s', view => {
    const profile = { ...pref, weekStart: 1, deloadCycle: { every: 4, from: '2026-09-07' },
      unit: 'lb', active: { d: '2026-09-28' }, workouts: [], exWeights: {} }
    const routine = { id: 'r', ex: [{ id: SQUAT, sets: 3, reps: 10, weight: 95 }] }
    const [lift] = buildSessionEntries(profile, routine)
    expect(lift.plan.kind).toBe('deloadweek')
    mount(lift, profile, view)
    expect(reps().value).toBe('10')
    act(() => container.querySelector('[data-tour="tick"]').click())
    expect(row()).toMatchObject({ r: 10, done: true })
  })

  it('is off by default', () => {
    mount(entry(), {}, 'cards')
    expect(reps().value).toBe('8')
    type(reps(), '13')
    expect(row()).toMatchObject({ w: 95, r: 13, done: false })
    expect(reps().value).toBe('13')
  })

  it.each(['cards', 'list', 'compact', 'focus'])('keeps reps entered before enabling hiding in %s', view => {
    mount(entry(), {}, view)
    type(reps(), '13')
    act(() => useStore.getState().update(s => { s.wc = { ...s.wc, hideSuggestedReps: true } }))
    expect(reps().value).toBe('13')
    expect(row()).toMatchObject({ r: 13, repEntered: { set: true } })
    act(() => container.querySelector('[data-tour="tick"]').click())
    expect(row()).toMatchObject({ r: 13, done: true })
  })

  it('recognises a replacement with the same visible suggestion as explicit reps', () => {
    mount(entry(), { wc: { hideSuggestedRepsWatches: true } })
    expect(reps().value).toBe('8')
    act(() => reps().dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: '8' })))
    expect(row()).toMatchObject({ r: 8, repEntered: { set: true } })
  })

  it.each(['cards', 'list', 'compact', 'focus'])('starts empty in %s and keeps actual input', view => {
    mount(entry(), pref, view)
    expect(reps().value).toBe('')
    expect(row().r).toBe(8) // preserve the prescription until phone input
    type(reps(), '13')
    expect(row().r).toBe(13)
    expect(reps().value).toBe('13')
    act(() => container.querySelector('[data-tour="tick"]').click())
    expect(row().done).toBe(true)
    expect(row().r).toBe(13)
    expect(useStore.getState().S.active.entries[0].target.reps).toBe(10)
  })

  it.each(['cards', 'list', 'compact', 'focus'].flatMap(view => ['Increase', 'Decrease'].map(dir => [view, dir])))('reveals the stored prescription in %s on the first %s', (view, dir) => {
    mount(entry(), pref, view)
    const bump = direction => act(() => [...reps().closest('.stp').querySelectorAll('button')].find(b => b.getAttribute('aria-label').includes(direction)).click())
    bump(dir)
    expect(reps().value).toBe('8')
    expect(row()).toMatchObject({ r: 8, repEntered: { set: true } })
    bump(dir)
    expect(row().r).toBe(dir === 'Increase' ? 9 : 7)
  })

  it.each(['cards', 'list', 'compact', 'focus'].flatMap(view => ['Increase', 'Decrease'].map(dir => [view, dir])))('reveals the forecast in %s on first %s only', (view, dir) => {
    const workouts = [1, 2].map(days => ({
      id: 'past-' + days, start: Date.now() - days * 86400000, d: new Date(Date.now() - days * 86400000).toISOString().slice(0, 10),
      entries: [{ ...entry(), sets: [{ w: 95, r: 12, done: true }, { w: 95, r: 9, done: true }] }],
    }))
    mount(entry(), { ...pref, workouts }, view)
    const bump = direction => act(() => [...reps().closest('.stp').querySelectorAll('button')].find(b => b.getAttribute('aria-label').includes(direction)).click())
    expect(reps().value).toBe('')
    bump(dir)
    expect(reps().value).toBe('14')
    expect(row()).toMatchObject({ r: 14, done: false, repEntered: { set: true } })
    bump(dir)
    expect(row().r).toBe(dir === 'Increase' ? 15 : 13)
    expect(useStore.getState().S.active.entries[0].target.reps).toBe(10)
  })

  it('reveals the forecast on an ADP row as an edited hint, leaving the plan alone', () => {
    const e = entry()
    e.planned = { policy: 'adp', sets: 2, reps: 10, repsMin: 6 }
    const workouts = [1, 2].map(days => ({
      id: 'past-' + days, start: Date.now() - days * 86400000, d: new Date(Date.now() - days * 86400000).toISOString().slice(0, 10),
      entries: [{ ...entry(), sets: [{ w: 95, r: 12, done: true }, { w: 95, r: 9, done: true }] }],
    }))
    mount(e, { ...pref, workouts }, 'focus')
    const bump = direction => act(() => [...reps().closest('.stp').querySelectorAll('button')].find(b => b.getAttribute('aria-label').includes(direction)).click())
    expect(reps().value).toBe('')
    bump('Increase')
    expect(reps().value).toBe('14')
    expect(row()).toMatchObject({ r: 14, repEntered: { set: true }, adpReps: { manual: true } })
    expect(row()).not.toHaveProperty('adpWeight')
    expect(useStore.getState().S.active.entries[0].planned).toMatchObject({ policy: 'adp', reps: 10 })
  })

  it.each([true, false])('preserves a revealed ADP draft after an earlier set is logged (forecast: %s)', withForecast => {
    const e = entry()
    e.target = { mode: 'reps', sets: 3, reps: 12, repsMin: 8, weight: 95 }
    e.planned = { ...e.target, policy: 'adp' }
    e.sets = [0, 1, 2].map(i => ({ sid: 'set-' + i, w: 95, r: 10, done: false }))
    const workouts = withForecast ? [1, 2].map(days => ({
      id: 'past-' + days, start: Date.now() - days * 86400000,
      d: new Date(Date.now() - days * 86400000).toISOString().slice(0, 10),
      entries: [{ ...e, sets: [12, 10, 9].map(r => ({ w: 95, r, done: true })) }],
    })) : []
    mount(e, { ...pref, workouts, effort: 'none' }, 'cards')
    const fields = () => [...container.querySelectorAll('input')].filter(input => /(?:^|: )reps(?:,|$)/i.test(input.getAttribute('aria-label') || ''))
    const rows = () => useStore.getState().S.active.entries[0].sets
    const expected = withForecast ? 11 : 10
    expect(fields().map(x => x.value)).toEqual(['', '', ''])
    act(() => [...fields()[2].closest('.stp').querySelectorAll('button')].find(b => b.getAttribute('aria-label').includes('Increase')).click())
    expect(rows()[2]).toMatchObject({ r: expected, done: false, repEntered: { set: true } })
    type(fields()[0], '6')
    act(() => container.querySelectorAll('[data-tour="tick"]')[0].click())
    expect(rows()[0]).toMatchObject({ r: 6, done: true })
    expect(rows()[1]).toMatchObject({ r: 8, done: false })
    expect(rows()[2]).toMatchObject({ r: expected, done: false, repEntered: { set: true } })
    expect(fields()[2].value).toBe(String(expected))
  })

  it('preserves actual ADP results when sets are logged in reverse row order', () => {
    const e = entry()
    e.target = { mode: 'reps', sets: 3, reps: 12, repsMin: 8, weight: 95 }
    e.planned = { ...e.target, policy: 'adp' }
    e.sets = [0, 1, 2].map(i => ({ sid: 'set-' + i, w: 95, r: 10, done: false }))
    mount(e, { ...pref, effort: 'none' }, 'cards')
    const fields = () => [...container.querySelectorAll('input')].filter(input => /(?:^|: )reps(?:,|$)/i.test(input.getAttribute('aria-label') || ''))
    const rows = () => useStore.getState().S.active.entries[0].sets
    for (const [i, r] of [[2, 9], [1, 11], [0, 12]]) {
      type(fields()[i], String(r))
      act(() => container.querySelectorAll('[data-tour="tick"]')[i].click())
      expect(rows()[i]).toMatchObject({ r, done: true })
    }
    expect(rows().map(r => [r.w, r.r, r.done])).toEqual([[95,12,true], [95,11,true], [95,9,true]])
  })

  it('reveals each side independently and keeps zero a real entered count', () => {
    const e = entry()
    e.target.side = true
    e.sets = [{ w: 20, r: 8, done: false, sides: { L: { w: 20, r: 0, done: false }, R: { w: 20, r: 8, done: false } } }]
    mount(e, pref, 'cards')
    const inputs = [...container.querySelectorAll('input')].filter(input => /Reps/i.test(input.getAttribute('aria-label') || ''))
    const tap = (input, dir) => act(() => [...input.closest('.stp').querySelectorAll('button')].find(b => b.getAttribute('aria-label').includes(dir)).click())
    tap(inputs[0], 'Decrease')
    expect(inputs[0].value).toBe('0')
    expect(inputs[1].value).toBe('')
    tap(inputs[1], 'Increase')
    expect(inputs[1].value).toBe('8')
    tap(inputs[1], 'Increase')
    expect(row()).toMatchObject({ r: 9, repEntered: { L: true, R: true } })
  })

  it('preserves the warm-up count and independent L/R inputs', () => {
    const e = entry()
    e.target.side = true
    const side = () => ({ w: 20, r: 5, done: false })
    const sides = () => ({ w: 20, r: 10, done: false, sides: { L: side(), R: side() } })
    e.sets = [{ ...sides(), phase: 'warmup' }, sides()]
    mount(e, pref, 'cards')
    const inputs = [...container.querySelectorAll('input')].filter(input => /Reps/i.test(input.getAttribute('aria-label') || ''))
    expect(inputs.map(input => input.value)).toEqual(['5', '5', '', ''])
    type(inputs[2], '12')
    const work = useStore.getState().S.active.entries[0].sets[1]
    expect(work.sides.L.r).toBe(12)
    expect(work.sides.R.r).toBe(5)
    expect(inputs[2].value).toBe('12')
    expect(inputs[3].value).toBe('')
  })
})
