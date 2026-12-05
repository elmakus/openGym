// @vitest-environment happy-dom
// Issue #511: the Exercise progress card gets the Body weight card's 1M / 3M / 1Y / All range.
// It cuts every chart mode to the range, starts on All, keeps "Best:" all-time, and says so when
// the range holds fewer than two workouts instead of drawing a lone dot.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Stats from './Stats.jsx'
import { pickFrom, pickerOptions } from './stats-pick.test-util.js'
import { useUI } from '../store/useUI.js'
import { fmtDate } from '../lib/format.js'
import Modals from '../components/Modals.jsx'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { exerciseMuscleSnapshot } from '../lib/muscles.js'
import { setLang } from '../lib/i18n.js'

const mocks = vi.hoisted(() => ({ charts: [], S: null }))
vi.mock('../store/useStore.js', () => ({ useStore: selector => selector({ S: mocks.S }) }))
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
vi.mock('../sheets.jsx', () => ({
  bwSheet: () => {}, goalSheet: () => {}, calendarSheet: () => {}, workoutDetailSheet: () => {}, exerciseHistorySheet: () => {},
  WorkoutRow: () => null, bwDeltaColor: () => 'inherit',
}))
vi.mock('../components/LineChart.jsx', () => ({ default: props => { mocks.charts.push(props); return null } }))
vi.mock('../components/Heatmap.jsx', () => ({ default: () => null }))
vi.mock('../components/BodyMap.jsx', () => ({ default: () => null, BodyMapLegend: () => null }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const BENCH = '0025'
const DAY = 86400000
// A bench session `ago` days back, two working sets at weight w.
const session = (ago, w) => {
  const start = Date.now() - ago * DAY
  return {
    id: 'w' + ago, d: new Date(start).toISOString().slice(0, 10), start, end: start + 3600000, name: 'Push',
    entries: [{ id: BENCH, target: { id: BENCH, sets: 2, reps: 5 }, sets: [{ w, r: 5, done: true }, { w, r: 4, done: true }] }],
  }
}
let root, host
afterEach(() => { act(() => root.unmount()); useUI.getState().closeAll(); host.remove(); mocks.charts = [] })

function mount(workouts, extra = null) {
  mocks.S = { body: 'male', effort: 'none', unit: 'kg', targetW: null, bodyweight: [], routines: [], exWeights: {}, workouts }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<><Stats />{extra}</>))
}
// The exercise card's chart (150 tall) is the last one drawn; Body weight's is 160 and Effort's 140.
const exChart = () => mocks.charts.filter(c => c.h === 150).at(-1)
const exCard = () => [...host.querySelectorAll('.card')].find(c => c.querySelector('h2')?.textContent === 'Exercise progress')
const press = (scope, label) => act(() => [...scope.querySelectorAll('.seg button')].find(b => b.textContent === label).click())

it('remembers the strength trends period and opens actual comparable dates and equipment', () => {
  const workouts = [session(130, 60), session(120, 60), session(10, 65), session(3, 65)]
  workouts.forEach(w => { w.gym = { id: 'x', name: 'Test gym' } })
  mount(workouts)
  const card = () => host.querySelector('[data-card="strength-trends"]')
  const options = pickerOptions(card(), 'Period')
  expect(options).toHaveLength(25)
  expect(options.slice(-2)).toEqual(['24 months', 'All time'])
  expect(card().querySelector('[aria-label="Period: 3 months"]')).toBeTruthy()
  expect(card().textContent).toContain('Insufficient data')
  try {
    pickFrom(card(), 'Period', 'All time')
    act(() => root.render(null))
    act(() => root.render(<Stats />))
    expect(card().querySelector('[aria-label="Period: All time"]')).toBeTruthy()
    expect(card().textContent).toContain('Exercises: 1/1')
    expect(card().textContent).toContain('Insufficient data')
    act(() => card().querySelector('button.lrow').click())
    const sheet = useUI.getState().sheets.at(-1)
    act(() => root.render(sheet.render(() => {})))
    expect(host.textContent).toContain('Rising · +8.3%')
    expect(host.textContent).toContain('Test gym')
    expect(host.textContent).toContain('Sessions: 4')
    workouts.forEach(w => expect(host.textContent).toContain(fmtDate(w.d, false, true)))
  } finally {
    localStorage.removeItem('gym_strength_trends_months')
    useUI.getState().closeAll()
  }
})

function openTrendSheet(workouts) {
  mount(workouts, <Modals />)
  act(() => host.querySelector('[data-card="strength-trends"] button.lrow').click())
  return host.querySelector('#modal-root [role="dialog"]')
}

function chestHistory(lifts) {
  return [4, 3, 2, 1].map((ago, i) => ({ ...session(ago, 0), entries: lifts.map(([id, r, early, recent]) =>
    ({ id, sets: [{ done: true, w: i < 2 ? early : recent, r }] })) }))
}

it.each([
  ['+1.25%', [['0289', 5, 40, 40.5], ['3359', 12, 40, 40.5]], '+1.3%'],
  ['-1.25%', [['0025', 10, 80, 79], ['0151', 10, 80, 79]], '-1.3%'],
  ['-1.96%', [['0289', 5, 100, 98.04], ['3359', 12, 100, 98.04]], '-2.0%'],
  ['rounded zero', [['0289', 5, 100, 99.96], ['3359', 12, 100, 100]], '0.0%'],
])('shows consistent signed strength percentages for %s', (_, lifts, expected) => {
  const sheet = openTrendSheet(chestHistory(lifts))
  const label = `Stable · ${expected}`
  expect([...sheet.querySelectorAll('.card p')].map(p => p.textContent)).toEqual([label, label])
  expect(host.querySelector('[data-card="strength-trends"]').textContent).toContain(label)
})

it('classifies the muscle using the unrounded mean of +1.96% and +2.01%', () => {
  const sheet = openTrendSheet(chestHistory([['0289', 5, 100, 101.96], ['3359', 12, 100, 102.01]]))
  expect([...sheet.querySelectorAll('.card p')].map(p => p.textContent)).toEqual(['Stable · +2.0%', 'Rising · +2.0%'])
  expect(host.querySelector('[data-card="strength-trends"]').textContent).toContain('Stable · +2.0%')
})

it('shows opposite assisted half-tenths and their unsigned group zero', () => {
  const workouts = chestHistory([['0015', 10, 150, 150], ['0017', 10, 150, 150.002]])
  const sheet = openTrendSheet(workouts.map((w, i) => ({ ...w, bw: i < 2 ? 150.08 : 150.081 })))
  expect([...sheet.querySelectorAll('.card p')].map(p => p.textContent)).toEqual(['Stable · +1.3%', 'Stable · -1.3%'])
  expect(host.querySelector('[data-card="strength-trends"]').textContent).toContain('Stable · 0.0%')
})

it('shows an exact -2% for the muscle and its exercises in the selected language', async () => {
  const workouts = [49, 51, 48, 50].map((w, i) => ({ ...session(4 - i, w),
    entries: ['0289', '3359'].map(id => ({ id, sets: [{ w, r: 15, done: true }] })) }))
  await setLang('pl')
  try {
    const sheet = openTrendSheet(workouts)
    const label = 'Spadek · -2,0%'
    expect([...sheet.querySelectorAll('.card p')].map(p => p.textContent)).toEqual([label, label])
    expect(host.querySelector('[data-card="strength-trends"]').textContent).toContain(label)
  } finally { await setLang('en') }
})

it('keeps the spelling of an archived custom exercise in the strength detail sheet', () => {
  const w = session(1, 20)
  w.entries[0].id = 'archived-curl'
  const saved = buildCompletedWorkout(w, { end: w.end,
    snapshotFor: () => exerciseMuscleSnapshot({ n: 'am Turm DB', primaries: ['biceps'] }) })
  const sheet = openTrendSheet([saved])
  expect(sheet.querySelector('h3').textContent).toBe('am Turm DB')
})

it('renders two distinct detail rows when an archived custom and a bench share an id and muscle', () => {
  const w = session(2, 30)
  const saved = buildCompletedWorkout(w, { end: w.end,
    snapshotFor: () => exerciseMuscleSnapshot({ n: 'Archive press', primaries: ['chest'] }) })
  const errors = vi.spyOn(console, 'error')
  try {
    const sheet = openTrendSheet([saved, session(1, 60)])
    expect([...sheet.querySelectorAll('h3')].map(h => h.textContent)).toEqual(['Barbell Bench Press', 'Archive press'])
    expect(errors.mock.calls.some(([message]) => String(message).includes('same key'))).toBe(false)
  } finally { errors.mockRestore() }
})

describe('Stats: exercise progress date range', () => {
  it('starts on All and cuts the top-set line to the picked range, Best staying all-time', () => {
    mount([session(400, 100), session(200, 90), session(60, 70), session(10, 75), session(3, 80)])
    const card = exCard()
    expect([...card.querySelectorAll('.seg button.on')].map(b => b.textContent)).toEqual(['All'])
    expect([...card.querySelectorAll('.lrow-v')].map(v => v.textContent)).toContain('Top set')
    expect(exChart().points.map(p => p.y)).toEqual([100, 90, 70, 75, 80])

    press(card, '1M')
    expect(exChart().points.map(p => p.y)).toEqual([75, 80])
    press(card, '3M')
    expect(exChart().points.map(p => p.y)).toEqual([70, 75, 80])
    expect(card.textContent).toContain('Best: 100 kg')
  })

  it('applies to the other chart modes too', () => {
    mount([session(400, 100), session(200, 90), session(60, 70), session(10, 75), session(3, 80)])
    const card = exCard()
    pickFrom(card, 'Chart', 'Est. 1RM')
    const all = exChart().points.length
    press(card, '1M')
    expect(all).toBe(5)
    expect(exChart().points).toHaveLength(2)
    pickFrom(card, 'Chart', 'Per set')
    const chart = exChart()
    expect(chart.points).toHaveLength(2)
    expect(chart.series.every(s => s.points.length === 2)).toBe(true)
  })

  it('shows a hint instead of the chart when the range holds fewer than two workouts', () => {
    mount([session(400, 100), session(200, 90), session(5, 80)])
    const card = exCard()
    press(card, '1M')
    expect(card.textContent).toContain('Fewer than two workouts in this period. Pick a longer one.')
    mocks.charts = []
    press(card, '1Y')
    expect(card.textContent).not.toContain('Fewer than two workouts')
    expect(exChart().points.map(p => p.y)).toEqual([90, 80])
  })

  it('leaves the body weight range alone', () => {
    mount([session(400, 100), session(200, 90), session(5, 80)])
    const bwCard = [...host.querySelectorAll('.card')].find(c => c.querySelector('h2')?.textContent === 'Body weight')
    press(exCard(), '1M')
    expect([...bwCard.querySelectorAll('.seg button.on')].map(b => b.textContent)).toEqual(['3M'])
  })
})
