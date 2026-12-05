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
import { fmtDate, isoOf } from '../lib/format.js'
import Modals from '../components/Modals.jsx'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { pauseWorkout, resumeWorkout } from '../lib/workout-pause.js'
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
    id: 'w' + ago, d: isoOf(new Date(start)), start, end: start + 3600000, name: 'Push',
    entries: [{ id: BENCH, target: { id: BENCH, sets: 2, reps: 5 }, sets: [{ w, r: 5, done: true }, { w, r: 4, done: true }] }],
  }
}
let root, host
afterEach(() => { act(() => root.unmount()); useUI.getState().closeAll(); host.remove(); mocks.charts = [] })
afterEach(() => vi.useRealTimers())

function mount(workouts, extra = null, unit = 'kg') {
  mocks.S = { body: 'male', effort: 'none', unit, targetW: null, bodyweight: [], routines: [], exWeights: {}, workouts }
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
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 7) })
  const workouts = [session(130, 60), session(120, 60), session(10, 65), session(3, 65)]
  workouts.forEach(w => { w.gym = { id: 'x', name: 'Test gym' } })
  mount(workouts, <Modals />, 'lb')
  expect(workouts.map(w => w.d)).toEqual(['2026-07-29', '2026-08-08', '2026-11-26', '2026-12-03'])
  const card = () => host.querySelector('[data-card="strength-trends"]')
  const openChest = () => {
    act(() => card().querySelector('button.lrow').click())
    return host.querySelector('[role="dialog"][aria-label="Chest"]')
  }
  const options = pickerOptions(card(), 'Period')
  expect(options).toHaveLength(25)
  expect(options.slice(-2)).toEqual(['24 months', 'All time'])
  expect(card().querySelector('[aria-label="Period: 3 months"]')).toBeTruthy()
  expect(card().textContent).toContain('An exercise needs four comparable workouts')
  expect(card().textContent).toContain('Exercises: 0/1')
  expect(card().textContent).toContain('Insufficient data')
  try {
    const short = openChest()
    expect(short.textContent).toContain('Compatible workouts: 2 of 4')
    expect(short.textContent).toContain('26 Nov 2026, 3 Dec 2026')
    expect(short.textContent).not.toContain('Jul 2026')
    act(() => [...short.querySelectorAll('button')].find(b => b.textContent === 'Done').click())
    pickFrom(card(), 'Period', 'All time')
    act(() => root.render(null))
    act(() => root.render(<><Stats /><Modals /></>))
    expect(card().querySelector('[aria-label="Period: All time"]')).toBeTruthy()
    expect(card().textContent).toContain('Exercises: 1/1')
    expect(card().textContent).toContain('Insufficient data')
    const all = openChest().textContent
    expect(all).toContain('Rising · +8.3%')
    expect(all).toContain('Test gym')
    expect(all).toContain('Sessions: 4')
    expect(all).toContain('29 Jul 2026, 8 Aug 2026 → 26 Nov 2026, 3 Dec 2026')
    expect(all).toContain('Compares the estimated load you can lift in lb')
    expect(all).not.toContain('Insufficient data')
  } finally {
    localStorage.removeItem('gym_strength_trends_months')
    act(() => useUI.getState().closeAll())
  }
})

function openTrendSheet(workouts) {
  mount(workouts, <Modals />)
  act(() => host.querySelector('[data-card="strength-trends"] button.lrow').click())
  return host.querySelector('#modal-root [role="dialog"]')
}

it('shows the matched historical brand when the newest session has no label', () => {
  const workouts = ['Other machine', 'CYBEX', 'Cybex', 'Cybex', ''].map((brand, i) => {
    const w = session(5 - i, i < 3 ? 60 : 65)
    return buildCompletedWorkout({ ...w, gym: { id: 'N', name: 'North' } }, { end: w.end, brandFor: () => brand })
  })
  const sheet = openTrendSheet(workouts)
  expect(sheet.textContent).toContain('Sessions: 4')
  expect(sheet.textContent).toContain('Rising · +8.3%')
  expect(sheet.textContent).toContain('North · Cybex')
  expect(sheet.textContent).not.toContain('Other machine')
  expect(workouts.at(-1).entries[0]).not.toHaveProperty('brand')
})

it('shows saved local days in the selected month after pauses cross midnight', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 31, 12) })
  const workouts = ['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-28', '2026-03-31'].map(d => {
    const start = +new Date(`${d}T23:45:00`)
    const active = { ...session(0, 60), id: d, d, start }
    pauseWorkout(active, start + 5 * 60000)
    resumeWorkout(active, start + 35 * 60000)
    return buildCompletedWorkout(active, { end: start + 45 * 60000 })
  })
  mount(workouts, <Modals />)
  try {
    const card = host.querySelector('[data-card="strength-trends"]')
    pickFrom(card, 'Period', '1 month')
    act(() => card.querySelector('button.lrow').click())
    const text = host.querySelector('#modal-root [role="dialog"]').textContent
    expect(text).toContain('Sessions: 4')
    expect(text).toContain('28 Feb 2026, 1 Mar 2026 → 28 Mar 2026, 31 Mar 2026')
  } finally {
    localStorage.removeItem('gym_strength_trends_months')
    act(() => useUI.getState().closeAll())
  }
})

function chestHistory(lifts) {
  return [4, 3, 2, 1].map((ago, i) => ({ ...session(ago, 0), entries: lifts.map(([id, r, early, recent]) =>
    ({ id, sets: [{ done: true, w: i < 2 ? early : recent, r }] })) }))
}

it('explains mixed gaps in the selected muscle and shows only comparable dates', async () => {
  const workouts = chestHistory([[BENCH, 10, 60, 65], ['0017', 10, 20, 20], ['0015', 10, 20, 20]])
  workouts[2].entries[1].sets[0].bands = ['red']
  workouts[2].bw = 80
  // Only one ordinary set of the second pull-up was performed.
  for (const w of workouts) w.entries[2].sets[0].done = w === workouts[2]
  await setLang('pl')
  try {
    mount(workouts, <Modals />)
    const card = host.querySelector('[data-card="strength-trends"]')
    const lats = [...card.querySelectorAll('button.lrow')].find(b => b.querySelector('.lrow-t').textContent === 'Najszersze grzbietu')
    act(() => lats.click())
    const sheet = host.querySelector('#modal-root [role="dialog"]')
    expect(sheet.getAttribute('aria-label')).toBe('Najszersze grzbietu')
    const rows = [...sheet.querySelectorAll('.card')]
    expect(rows).toHaveLength(2)
    const mixed = rows.find(r => /podciąganie nachwytem z asystą/i.test(r.querySelector('h3').textContent))
    const sparse = rows.find(r => /podciąganie równoległym wąskim chwytem/i.test(r.querySelector('h3').textContent))
    expect(mixed.textContent).toContain('Dla części treningów brakuje ówczesnej masy ciała.')
    expect(mixed.textContent).toContain('Niektórych serii nie można porównać na podstawie zapisanych powtórzeń, obciążenia lub warunków wykonania.')
    expect(mixed.textContent).toContain('Kompatybilne treningi: 0 z 4')
    for (const w of workouts) expect(mixed.textContent).not.toContain(fmtDate(w.d, false, true))
    expect(sparse.textContent).toContain('Kompatybilne treningi: 1 z 4')
    expect(sparse.textContent).toContain(fmtDate(workouts[2].d, false, true))
    expect(sparse.textContent).not.toContain('masy ciała')
    expect(sparse.textContent).not.toContain('Niektórych serii')
    expect(sheet.textContent).not.toContain('%')
  } finally { await setLang('en') }
})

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
