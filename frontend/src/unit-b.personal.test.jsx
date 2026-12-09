// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindUI } from './components/ui.jsx'
import { handleTagLink } from './components/Nfc.jsx'
import { startPickerSheet } from './components/StartSheets.jsx'
import { setOfflineBuild } from './lib/build-caps.js'
import { volumeFactor } from './lib/dumbbells.js'
import { EXIDX } from './lib/exercises.js'
import { todayISO } from './lib/format.js'
import { autoGymHere } from './lib/gym-auto.js'
import { directory } from './lib/integrations.js'
import { applyPreset, isOn } from './lib/modules.js'
import { tourSteps } from './lib/tour.js'
import { isWarmupRow } from './lib/workout-model.js'
import { beginWorkout, dayAssignSheet, dayOverrideSheet, exConfigSheet, exerciseDetailSheet, importFromApp } from './sheets.jsx'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import History from './views/History.jsx'
import Home from './views/Home.jsx'
import Plan from './views/Plan.jsx'
import Settings from './views/Settings.jsx'
import Workout from './views/Workout.jsx'
import { searchSettings } from './views/settings-pages.js'

const ex = { id: '0294', sets: 3, reps: 8, weight: 15, mode: 'reps', prog: 'off' }
const routines = [{ id: 'A', name: 'Push', ex: [ex] }, { id: 'B', name: 'Pull', ex: [] }]
const state = () => useStore.getState().S
let host, root

function render(node) {
  act(() => root.render(<MemoryRouter>{node}</MemoryRouter>))
}
function topSheet() {
  const { render: content, id } = useUI.getState().sheets.at(-1)
  render(content(() => useUI.getState().closeSheet(id)))
}
const button = text => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text)
const row = title => [...host.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-t')?.textContent === title)
const menuItem = label => [...host.querySelectorAll('.menu-item')].find(item => item.querySelector('.tt')?.textContent === label)
const click = node => act(() => node.click())

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  bindUI(useUI)
  useUI.setState({ sheets: [], toastMsg: '' })
  useStore.setState({
    S: structuredClone({ ...DEF, unit: 'kg', startFrom: 'plan', lastFrom: 'compatible', routines, weighIn: false }),
    user: null,
    ready: false,
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  vi.useRealTimers()
  setOfflineBuild(false)
  act(() => root.unmount())
  useUI.getState().stopRest()
  host.remove()
})

it.each([
  ['web', {}, false],
  ['Android', { mobile: true, platform: 'android', android: true }, false],
  ['Android offline', { mobile: true, platform: 'android', android: true }, true],
])('applies module and card exclusions on %s and leaves unrelated capabilities available', (_, device, offline) => {
  setOfflineBuild(offline)
  const s = { modules: { effort: true, coach: false, watch: true } }
  applyPreset(s, 'all')
  expect(s.modules).toMatchObject({ effort: true, coach: false, watch: true })
  expect(isOn({ modules: { coach: true } }, 'coach')).toBe(false)
  expect(isOn(s, 'effort')).toBe(false)
  expect(isOn(s, 'watch')).toBe(false)
  expect(isOn(s, 'health')).toBe(true)
  expect(isOn(s, 'checkin')).toBe(true)
  expect(isOn(s, 'integrations')).toBe(!offline)
  const ctx = { ...device, offline, user: { id: 'u' }, tokens: true, apiTokens: true, offered: ['webhook'], coach: true, mod: id => isOn(s, id) }
  const cards = directory(ctx).flatMap(cat => cat.cards.map(c => c.id))
  expect(cards).toContain('csv')
  expect(cards).not.toContain('hevy')
  expect(cards).not.toContain('files')
  expect(searchSettings('hevy', ctx)).toEqual([])
  expect(searchSettings('Import from another app', ctx)).toEqual([])
  expect(cards).not.toContain('mcp')
  expect(cards).not.toContain('coach')
  expect(cards.includes('webhook')).toBe(!offline)
  expect(searchSettings('mcp', ctx)).toEqual([])
  expect(searchSettings('AI Coach', ctx)).toEqual([])
  expect(searchSettings('RIR', ctx)).toEqual([])
  expect(searchSettings('Focus', ctx).some(hit => hit.title === 'Layout')).toBe(false)
  setOfflineBuild(false)
  expect(isOn(s, 'effort')).toBe(false)
})

it('shows the configured kg and history choices without opening a picker or changing the profile', () => {
  render(<Settings page="units" />)
  expect(row('Weight unit').textContent).toContain('kg')
  expect(row('Weight unit').querySelector('button')).toBeNull()
  render(<Settings page="advanced" />)
  expect(row('Planned sessions start from').textContent).toContain('Your plan')
  expect(row('Last time means').textContent).toContain('Compatible workouts')
  click(row('Last time means'))
  expect(useUI.getState().sheets).toHaveLength(0)
  expect(state()).toMatchObject({ unit: 'kg', startFrom: 'plan', lastFrom: 'compatible' })

  act(() => useStore.setState({ S: { ...state(), unit: 'lb', startFrom: 'last', lastFrom: 'any' } }))
  expect(row('Planned sessions start from').textContent).toContain('Your last session')
  expect(row('Last time means').textContent).toContain('Any workout')
  expect(state()).toMatchObject({ startFrom: 'last', lastFrom: 'any' })
  render(<Settings page="units" />)
  expect(row('Weight unit').textContent).toContain('lb')
  expect(row('Weight unit').querySelector('button')).toBeNull()
})

it('keeps top-level gym equipment and bypasses automatic switching even with a linked nearby gym', async () => {
  const dumbbells = { kg: { weights: [10, 15, 20], _ts: 1 } }
  useStore.setState({ S: { ...state(), dumbbells } })
  render(<Settings page="equipment" />)
  expect(row('Dumbbells')).toBeTruthy()
  expect(row('Plates')).toBeTruthy()
  expect(row('Add equipment profile')).toBeUndefined()
  const linked = { id: 'here', name: 'Nearby', lat: 47, lng: 8, radius: 100, equip: 'B' }
  const load = vi.fn(async () => ({ config: { on: true, gyms: [linked] } }))
  const update = vi.fn()
  const legacy = { ...state(), equipProfiles: [{ id: 'A', name: 'Home' }, { id: 'B', name: 'Nearby' }], activeEquipId: 'A' }
  act(() => useStore.setState({ S: legacy }))
  expect(row('Active gym')).toBeUndefined()
  expect(row('Home')).toBeTruthy()
  expect(await autoGymHere({
    mobile: true, load, permissions: async () => ({ location: 'granted' }),
    locate: async () => ({ ...linked, accuracy: 5 }), store: { getState: () => ({ S: legacy, update }) },
  })).toBe(false)
  expect(load).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
  expect(state().activeEquipId).toBe('A')
  expect(state().dumbbells).toEqual(dumbbells)
})

it('keeps planned kg and legacy load meaning on save, and leaves actual session load entry available', () => {
  const slot = { ...ex, dbLoad: 'total' }
  useStore.setState({ S: { ...state(), dbLoad: { [ex.id]: { mode: 'total', _ts: 1 } } } })
  const save = vi.fn()
  exerciseDetailSheet(EXIDX[ex.id])
  topSheet()
  expect(host.textContent).not.toMatch(/Weight unit|Weight means|Dumbbell weight|Merge into/)

  exConfigSheet(EXIDX[ex.id], slot, save)
  topSheet()
  expect(host.textContent).not.toMatch(/Weight \(kg\)|Weight unit|Weight means|Dumbbell weight|Log with bands|Pyramid sets|Intensifier/)
  expect(host.textContent).toContain('Warm-ups')
  click(button('Save'))
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ weight: 15, dbLoad: 'total' }))

  exConfigSheet(EXIDX[ex.id], ex, save, null, null, null, null, undefined, { inWorkout: true })
  topSheet()
  expect(host.textContent).toContain('Weight (kg)')
  expect(volumeFactor({ id: ex.id, target: ex })).toBe(1)
  expect(volumeFactor({ id: ex.id, target: { ...ex, dbLoad: 'each' } })).toBe(2)
})

it('replaces a weekday assignment instead of combining, then starts the selected routine', () => {
  useStore.setState({ S: { ...state(), week: { 1: ['B'] } } })
  dayAssignSheet(1)
  topSheet()
  const choice = [...host.querySelectorAll('.item')].find(el => el.querySelector('.tt')?.textContent === 'Push')
  click(choice)
  expect(state().week[1]).toEqual(['A'])
  click(button('Done'))
  startPickerSheet()
  topSheet()
  expect(host.textContent).not.toContain('Freestyle')
  click(row('Push'))
  if (!state().active) {
    topSheet()
    click(button('Start workout') || button('Start'))
  }
  expect(state().active.routineIds).toEqual(['A'])
  expect(state().active.entries[0].sets[0]).toMatchObject({ w: 15, r: 8 })
  render(<Workout />)
  click(host.querySelector('[data-tour="workout-more"]'))
  topSheet()
  expect(host.textContent).not.toMatch(/Add routine|Don’t count for progression/)
})

it('starts just the selected routine even when the last session left exercises from another', () => {
  useStore.setState({ S: {
    ...state(),
    routines: [routines[0], { ...routines[1], ex: [{ id: '0025' }, { id: '0027' }] }],
    dayPlan: { [todayISO()]: 'A' },
    workouts: [{ id: 'incomplete', d: todayISO(), routineIds: ['B'], entries: [{ id: '0025', sets: [{ w: 40, r: 8, done: true }] }] }],
  } })
  startPickerSheet()
  topSheet()
  expect(host.textContent).not.toContain('didn’t get to')
  click(row('Push'))
  expect(state().active.entries.map(entry => entry.id)).toEqual([ex.id])
  expect(state().leftoverSeen).toBeUndefined()
})

it.each(['Cards', 'List', 'Compact'])('seeds and logs an ordinary superset and warm-up in %s', layout => {
  const bench = { id: '0025', sets: 3, reps: 8, mode: 'reps', weight: 60, warmupSets: 1, sg: 'pair' }
  const pull = { id: '0027', sets: 3, reps: 8, mode: 'reps', weight: 40, sg: 'pair' }
  useStore.setState({ S: { ...state(), workoutView: layout.toLowerCase(), routines: [{ ...routines[0], ex: [bench, pull] }] } })
  render(<Settings page="workout" />)
  expect(row('Layout').textContent).toBe('LayoutCardsListCompact')
  act(() => beginWorkout(['A'], null))
  render(<Workout />)
  expect(state().active.workoutView).toBe(layout.toLowerCase())
  expect(state().active.entries.map(entry => entry.sg)).toEqual(['pair', 'pair'])
  const boxes = [...host.querySelectorAll('[role="checkbox"]')]
  const warm = boxes.find(b => b.getAttribute('aria-label')?.includes('Warm-up'))
  expect(warm).toBeDefined()
  click(warm)
  expect(state().active.entries[0].sets.filter(isWarmupRow)).toMatchObject([{ done: true }])
  expect(state().active.entries[1].sets.filter(s => s.done)).toEqual([])
})

it('keeps Add exercise reachable without unlocking the permanent workout structure', () => {
  render(<Settings page="advanced" />)
  expect(searchSettings('warm-up', {}).some(hit => hit.title === 'Add set')).toBe(true)
  click(row('Add set').querySelector('[role="switch"]'))
  useStore.setState({ ready: true })
  act(() => beginWorkout(['A'], null))
  render(<Workout />)
  click(host.querySelector('[data-tour="workout-more"]'))
  topSheet()
  click(menuItem('Workout settings'))
  topSheet()
  expect(row('Effort per set')).toBeUndefined()
  expect(row('Layout').textContent).toBe('LayoutCardsListCompact')
  expect(row('Rest timer')).toBeTruthy()
  render(<Workout />)
  click(host.querySelector('[data-tour="workout-more"]'))
  topSheet()
  expect(menuItem('Unlock workout structure')).toBeUndefined()
  render(<Workout />)
  expect(button('Add warm-up set')).toBeUndefined()
  expect(host.textContent).not.toMatch(/\+ Drop|\+ Burst/)
  click(button('Add exercise'))
  topSheet()
  expect(host.querySelector('input[placeholder^="Search"]')).toBeTruthy()
  const quickAdd = [...host.querySelectorAll('button[aria-label^="Add “"]')].find(b => !b.getAttribute('aria-label').includes(EXIDX[ex.id].n))
  click(quickAdd)
  expect(state().active.entries.map(e => e.id)).toHaveLength(2)
  expect(state().routines[0].ex.map(e => e.id)).toEqual([ex.id])
})

it('keeps a non-ADP routine on its native progression line in Compatible mode', () => {
  const bench = { id: '0025', mode: 'reps', sets: 2, reps: 5, weight: 60, prog: 'linear', inc: 2.5 }
  const workout = (rid, day, w) => ({
    id: day, d: day, routineIds: [rid],
    entries: [{ id: bench.id, rid, target: bench, sets: [{ w, r: 5, done: true }, { w, r: 5, done: true }] }],
  })
  useStore.setState({ S: {
    ...state(), routines: [{ id: 'A', name: 'Monday', ex: [bench] }, { id: 'B', name: 'Friday', ex: [bench] }],
    workouts: [workout('A', '2026-08-03', 60), workout('B', '2026-08-07', 90)],
  } })
  act(() => beginWorkout(['A'], null))
  expect(state().active.entries[0].sets.map(s => s.w)).toEqual([62.5, 62.5])
  expect(state().lastFrom).toBe('compatible')
})

it('accepts the native deload suggestion from Home and starts the lighter week at the same load', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 4, 12))
  const bench = { id: '0025', sets: 3, reps: 8, weight: 60, mode: 'reps', prog: 'off' }
  const workout = (d, id, w) => ({ id: d, d, entries: [{ id, sets: [{ w, r: 5, done: true }] }] })
  useStore.setState({ S: { ...state(), weekStart: 1, routines: [{ ...routines[0], ex: [bench] }], workouts: [
    workout('2026-10-12', '0025', 100), workout('2026-10-14', '0027', 80),
    workout('2026-10-27', '0025', 95), workout('2026-10-29', '0027', 75),
  ] } })
  render(<Home />)
  click(button('Make next week one'))
  expect(host.querySelector('[data-deload="next"]')).toBeTruthy()
  vi.setSystemTime(new Date(2026, 10, 9, 12))
  act(() => beginWorkout(['A'], null))
  expect(state().active.entries[0]).toMatchObject({ noProg: true, plan: { kind: 'deloadweek' }, planned: { sets: 3 } })
  expect(state().active.entries[0].sets.map(s => [s.w, s.r])).toEqual([[95, 8], [95, 8]])
})

it('opens the catalogue from a mixed-band exercise sticker without offering to add it', () => {
  useStore.setState({ S: { ...state(), bandEx: { '0025': true } } })
  act(() => beginWorkout(['A'], null))
  useStore.setState({ ready: true })
  useStore.getState().update(s => { s.active.structureUnlocked = true })
  act(() => handleTagLink('opengym://nfc?ex=0025'))
  topSheet()
  expect(host.textContent).toContain('Plate loading')
  expect(button('Add to this workout')).toBeUndefined()
  expect(button('Add to my plan')).toBeUndefined()
  expect(state().active.entries.map(e => e.id)).toEqual([ex.id])
})

it('leaves history corrections reachable and omits repeat and backfill across history and missed days', () => {
  render(<History />)
  expect(button('Log a past workout')).toBeUndefined()
  const saved = { id: 'saved', d: '2026-08-03', name: 'Previous Push', entries: [{ id: ex.id, sets: [{ w: 15, r: 8, done: true }] }] }
  act(() => useStore.setState({ S: { ...state(), week: { 1: ['A'] }, workouts: [saved] } }))
  expect(button('Log a past workout')).toBeUndefined()
  click(host.querySelector('[data-tour="history-row"]'))
  topSheet()
  expect(button('Repeat today')).toBeUndefined()
  click(host.querySelector('[data-tour="wd-edit"]'))
  render(<Workout />)
  click(host.querySelector('.stp [aria-label*="Reps: Increase"]'))
  click(host.querySelector('[data-tour="finish"]'))
  expect(state().active).toBeNull()
  expect(state().workouts[0].entries[0].sets).toMatchObject([{ w: 15, r: 9, done: true }])
  dayOverrideSheet('2026-08-10')
  topSheet()
  expect(button('Log this workout')).toBeUndefined()
  expect(tourSteps({}, 'edit').some(s => s.anchor === 'history-add')).toBe(false)
})

it('keeps plan file and backup entry points while hiding Programmes', () => {
  render(<Plan />)
  click(host.querySelector('[data-tour="plan-menu"]'))
  topSheet()
  expect(host.textContent).toContain('Import a plan file')
  expect(host.textContent).not.toContain('Programmes')
  render(<Settings page="data" />)
  expect(row('Import backup')).toBeTruthy()
  expect(row('Export backup (JSON)')).toBeTruthy()
  expect(row('Export as spreadsheet (CSV)')).toBeTruthy()
  expect(row('Import from another app')).toBeUndefined()
  expect(row('Import from Hevy')).toBeUndefined()
  expect(tourSteps({}, 'backup').some(x => x.anchor === 'data-apps')).toBe(false)
  expect(host.querySelector('input[accept*=".csv"]')).toBeNull()
})

it.each([
  ['plain CSV', 'Date,Exercise,Weight,Reps\n2026-08-03,Bench Press,60,5'],
  ['JEFIT CSV sections', '### EXERCISE LOGS ###\nename,mydate,logs\nBarbell Bench Press,2026-08-03,60x5'],
])('retains native import preview for %s without writing history', async (_, text) => {
  importFromApp(new File([text], 'history.txt'))
  await vi.waitFor(() => expect(useUI.getState().sheets).toHaveLength(1))
  expect(state().workouts).toEqual([])
})

it('previews and imports a weigh-in and a measurement from body CSV without making a workout', async () => {
  importFromApp(new File(['date,weight_kg,waist_cm\n2026-08-03,72,84.5'], 'body.csv'))
  await vi.waitFor(() => expect(useUI.getState().sheets).toHaveLength(1))
  topSheet()
  expect(host.textContent).toContain('Body measurements')
  expect(state().bodyweight).toEqual([])
  click(button('Import'))
  expect(state().bodyweight).toMatchObject([{ d: '2026-08-03', w: 72 }])
  expect(state().measurements).toMatchObject([{ d: '2026-08-03', waist: 84.5 }])
  expect(state().workouts).toEqual([])
})

it('retains native JSON preview without writing history', async () => {
  const json = JSON.stringify([{
    id: 'press', startedAt: '2026-08-03T12:00:00.000Z',
    exerciseData: [{ exerciseName: 'Barbell Bench Press', exerciseTypes: 'WR', setsData: [{ inputOne: 60, inputTwo: 5 }] }],
  }])
  importFromApp(new File([json], 'history.txt'))
  await vi.waitFor(() => expect(useUI.getState().sheets).toHaveLength(1))
  expect(state().workouts).toEqual([])
})
