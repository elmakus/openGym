// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { finishCompare } from '../lib/finish-compare.js'
import { buildCombinedEntries } from '../lib/session-merge.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { _resetLiveActivity, _setLivePluginForTest, applyAdjust, applyLiveEvents, buildLiveActivity, drainLiveEvents, requestLiveFinish } from '../lib/live-activity.js'
import { makeSideSet } from '../lib/workout-model.js'
import { storedWeight } from '../lib/ex-unit.js'
import { addRoutineToSessionSheet, finishWorkoutNow, workoutDetailSheet } from '../sheets.jsx'
import { restIntervals } from '../lib/rest-history.ts'
import { exportBackupZip, readBackupFile } from '../lib/backup-media.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root
const store = useStore.getState
const state = () => store().S
const rows = (idx = 0) => state().active.entries[idx].sets
const row = (sid, extra = {}) => ({ sid, w: 50, r: 8, done: false, ...extra })
const entry = (id, sets, target = {}) => ({ id, target: { mode: 'reps', ...target }, sets })
const click = el => act(() => el.click())
const keyboard = () => act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })))
const fields = (block, name) => [...block.querySelectorAll('.setrow input')].filter(el => el.getAttribute('aria-label').includes(name))
const ticks = block => [...block.querySelectorAll('.setrow [role="checkbox"]')]
const press = (block, i) => click(ticks(block)[i])
const write = (input, value) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

function mount(entries, layout = 'list', options = {}) {
  const S = structuredClone(DEF)
  Object.assign(S, options)
  S.active = { id: 'seq', name: 'Training', start: Date.now() - 60_000, d: '2026-12-01', cur: 0, workoutView: layout, entries }
  useStore.setState({ S, user: null, ready: true })
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}

beforeEach(() => {
  localStorage.clear()
  _resetLiveActivity()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  useUI.getState().stopWork()
  useUI.getState().stopRest()
  _resetLiveActivity()
  vi.restoreAllMocks()
  host.remove()
})

it('shows the original rest after +15 and Skip in the saved workout detail', () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  mount([entry('0025', [row('one'), row('two')])], 'list', { restSec: 120 })
  press(host, 0)
  expect(useUI.getState().timer.total).toBe(120)
  act(() => { useUI.getState().addRest(15) })
  expect(useUI.getState().timer.total).toBe(135)
  act(() => { useUI.getState().skipRest() })
  clock.mockReturnValue(now + 155_000)
  press(host, 1)
  act(() => finishWorkoutNow())
  const saved = state().workouts[0]
  expect(saved.entries[0].sets.map(s => [s.at, s.restPlan])).toEqual([
    [now, { at: now, sec: 120 }], [now + 155_000, undefined],
  ])
  act(() => {
    workoutDetailSheet(saved)
    const sheet = useUI.getState().sheets.at(-1)
    root.render(sheet.render(() => {}))
  })
  expect([...host.querySelectorAll('.wd-intervals li')].map(el => el.textContent)).toEqual([
    'Set 1 → Set 2Planned rest: 2:00 · Actual interval: 2:35 · Difference: +35s',
  ])
  expect(host.textContent).toContain('Actual intervals include the next set’s execution.')
})

it('uses native warm-up, transition and round rests without charging a round between members', () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  mount([
    entry('0025', [row('warm1', { warmup: true }), row('warm2', { warmup: true }), row('work')], { restSec: 95, warmupRestSec: 35, nextRestSec: 150 }),
    { ...entry('0043', [row('a1'), row('a2')], { restSec: 60 }), sg: 'pair' },
    { ...entry('0190', [row('b1'), row('b2')], { restSec: 80 }), sg: 'pair' },
  ])
  const order = [0, 1, 2, 3, 5, 4, 6]
  order.forEach((i, j) => {
    clock.mockReturnValue(now + j * 200_000)
    press(host, i)
  })
  const saved = buildCompletedWorkout(state().active, { end: Date.now() })
  expect(restIntervals(saved).map(({ from, to, planned }) => [from.entryIdx, to.entryIdx, planned])).toEqual([
    [0, 0, 35], [0, 0, 95], [0, 1, 150], [1, 2, 0], [2, 1, 80], [1, 2, 0],
  ])
})

it('keeps original intervals but omits deltas across queued Pause and across an Undo and recheck', () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  mount([entry('0025', [row('one'), row('two'), row('three')])], 'list', { restSec: 60 })
  press(host, 0)
  clock.mockReturnValue(now + 90_000)
  act(() => applyLiveEvents([
    { id: 'pause-i', wid: 'seq', at: now + 10_000, type: 'pause', on: true },
    { id: 'resume-i', wid: 'seq', at: now + 80_000, type: 'pause', on: false },
  ], store))
  press(host, 1)
  const saved = () => buildCompletedWorkout(state().active, { end: Date.now() })
  expect(saved().pauses).toEqual([{ from: now + 10_000, to: now + 80_000 }])
  expect(restIntervals(saved())).toMatchObject([{ planned: 60, actual: 90, delta: null }])
  clock.mockReturnValue(now + 100_000)
  press(host, 1)
  expect(rows()[1]).toMatchObject({ at: now + 90_000, restPlan: null })
  // Reload the workout: the high-water ref starts again but the recheck is still not new evidence.
  act(() => root.render(null))
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
  clock.mockReturnValue(now + 110_000)
  press(host, 1)
  clock.mockReturnValue(now + 200_000)
  press(host, 2)
  expect(restIntervals(saved()).map(({ actual, delta }) => [actual, delta])).toEqual([[110, null], [90, null]])
})

it('only captures a pair’s outgoing plan after its later limb and keeps the next partial pair', () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  mount([entry('0190', [makeSideSet(row('a')), makeSideSet(row('b')), makeSideSet(row('c'))], { side: true, sideRestSec: 20 })],
    'list', { restSec: 120 })
  press(host, 1)
  expect(useUI.getState().timer).toMatchObject({ total: 20, kind: 'switch' })
  expect(rows()[0]).not.toHaveProperty('restPlan')
  clock.mockReturnValue(now + 30_000)
  press(host, 0)
  clock.mockReturnValue(now + 70_000)
  press(host, 2)
  clock.mockReturnValue(now + 180_000)
  press(host, 3)
  clock.mockReturnValue(now + 200_000)
  press(host, 4)
  const saved = buildCompletedWorkout(state().active, { end: Date.now() })
  expect(saved.entries[0].sets[2].sides).toMatchObject({ L: { done: true, at: now + 200_000 }, R: { done: false } })
  expect(restIntervals(saved)).toMatchObject([{
    from: { setIdx: 0, at: now + 30_000 }, to: { setIdx: 1, at: now + 180_000 }, planned: 120, actual: 150, delta: 30,
  }])
})

it('recovers a timed span and its captured rest from a mid-workout ZIP backup', async () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const hold = (sid, side) => row(sid, { side, sec: 30, w: 0 })
  mount([
    entry('plank', [hold('left', 'L'), hold('right', 'R')], { mode: 'time', side: true, nextRestSec: 100 }),
    entry('0025', [row('bench')]),
  ])
  press(host, 1)
  expect(useUI.getState().timer.kind).toBe('switch')
  clock.mockReturnValue(now + 30_000)
  press(host, 0)
  const { blob } = await exportBackupZip(state())
  const backup = await readBackupFile(blob)
  act(() => {
    root.render(null)
    useStore.setState({ S: structuredClone(DEF), user: null, ready: true })
    store().importBackup(backup.state)
  })
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
  clock.mockReturnValue(now + 180_000)
  press(host, 2)
  act(() => finishWorkoutNow())
  expect(restIntervals(state().workouts[0])).toMatchObject([{
    from: { entryIdx: 0, setIdx: 0, at: now + 30_000 }, planned: 100, actual: 150, delta: 50,
  }])
})

it('retains actual event times and unknown original rest without accepting a blocked row', async () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  let taps = []
  const save = vi.fn(async () => true)
  const ack = vi.fn()
  const drain = async () => { await act(async () => { await drainLiveEvents() }) }
  _setLivePluginForTest({ drain: async () => ({ events: taps }), ack }, () => ({ ...store(), saveNow: save }))
  mount([
    entry('0025', [row('bench')], { nextRestSec: 120, restSec: 75 }),
    entry('0043', [row('squat1'), row('squat2')]),
  ], 'list', { restSec: 90 })
  await drain()
  const card = () => buildLiveActivity(state(), null, {}, { android: true }).state
  const snapshot = card()
  expect(snapshot.cur.sid).toBe('bench')
  expect(snapshot.ahead[0].sid).toBe('squat1')
  act(() => store().update(s => { s.active.entries[0].target.nextRestSec = 300 }))
  const event = (id, tap, row, extra) => {
    const { exId, entryIdx, setIdx, sid } = row
    return { id, wid: 'seq', type: 'setDone', at: tap, exId, entryIdx, setIdx, sid, ...extra }
  }
  taps = [
    event('blocked-i', now, snapshot.ahead[1]),
    event('first-i', now + 1000, snapshot.cur),
    event('next-i', now + 156_000, snapshot.ahead[0]),
  ]
  clock.mockReturnValue(now + 180_000)
  await drain()
  expect(save).toHaveBeenCalledBefore(ack)
  expect(ack).toHaveBeenCalledWith({ ids: ['blocked-i', 'first-i', 'next-i'] })
  expect(rows()[0]).toMatchObject({ at: now + 1000, r: 8, done: true })
  expect(rows()[0]).not.toHaveProperty('restPlan')
  expect(rows(1)[1]).toMatchObject({ done: false })
  expect(rows(1)[1]).not.toHaveProperty('restPlan')
  clock.mockReturnValue(now + 200_000)
  press(host, 2)
  const saved = buildCompletedWorkout(state().active, { end: Date.now() })
  expect(restIntervals(saved).map(({ planned, actual, delta }) => [planned, actual, delta])).toEqual([
    [null, 155, null], [null, 44, null],
  ])
})

it.each([['cards', 'off'], ['list', 'double'], ['compact', 'adp']])(
  '%s gates %s work per exercise while warm-ups and completed corrections stay available',
  (layout, policy) => {
    const bench = entry('0025', [row('warm', { phase: 'warmup', w: 25 }), row('first'), row('second'), row('third')])
    bench.planned = { policy, repsMin: 6, reps: 8 }
    bench.sg = 'pair'
    const squat = { ...entry('0043', [row('squat1'), row('squat2')]), sg: 'pair' }
    mount([bench, squat], layout, { wc: { hideSuggestedReps: true }, unit: 'kg' })
    const block = i => host.querySelector(`.ss-ex[data-exidx="${i}"]`)
    const own = block(0)
    const weights = () => fields(own, 'Weight')
    const reps = () => fields(own, 'Reps')
    expect(weights().map(x => [x.value, x.disabled])).toEqual([['25', false], ['50', false], ['50', true], ['50', true]])
    expect(reps().slice(1).map(x => [x.value, x.disabled])).toEqual([['', false], ['', true], ['', true]])
    const step = (i, what) => ticks(own)[i].closest('.setrow').querySelector(`button[aria-label*="${what}"][aria-label*="Increase"]`)
    expect(step(2, 'Weight').disabled).toBe(true)
    expect(step(2, 'Reps').disabled).toBe(true)
    press(own, 2)
    expect(rows()[2]).toMatchObject({ done: false, r: 8 })
    expect(rows()[2]).not.toHaveProperty('repEntered')

    // The other member can work first; neither its current marker nor this warm-up gates bench.
    click(ticks(block(1))[0].closest('.setrow').querySelector('button[aria-label*="Reps"][aria-label*="Increase"]'))
    press(block(1), 0)
    expect(rows(1)[0].done).toBe(true)
    click(step(1, 'Reps'))
    press(own, 1)
    expect(rows().slice(0, 2).map(x => x.done)).toEqual([false, true])
    expect(weights()[2].disabled).toBe(false)
    expect(reps()[2].value).toBe('')
    press(own, 0)
    expect(rows()[0].done).toBe(true)
    click(step(2, 'Reps'))
    press(own, 2)
    const logged = structuredClone(rows()[2])
    click(step(3, 'Reps'))
    const draft = rows()[3].r
    press(own, 1)
    expect(rows()[2]).toMatchObject({ done: true, w: logged.w, r: logged.r, at: logged.at })
    expect(reps()[3]).toMatchObject({ disabled: true, value: String(draft) })
    expect(reps()[2].disabled).toBe(false)
    click(step(2, 'Reps'))
    expect(rows()[2]).toMatchObject({ done: true, r: logged.r + 1 })
    press(own, 2)
    expect(rows()[2].done).toBe(false)
    expect(reps()[2].disabled).toBe(true)
  },
)

it('requires reps on the first hidden Done, then snapshots the previous count and restores the blank on Undo', () => {
  mount([entry('0025', [row('first', { r: 14 }), row('second', { w: 55 })])],
    'cards', { wc: { hideSuggestedReps: true }, restSec: 90 })
  press(host, 0)
  expect(rows()[0]).toEqual(row('first', { r: 14 }))
  expect(useUI.getState().timer).toBeNull()
  expect(useUI.getState().toastMsg).toBe('Enter repetitions before completing the set.')
  const step = (i, dir) => ticks(host)[i].closest('.setrow').querySelector(`button[aria-label*="Reps"][aria-label*="${dir}"]`)
  click(step(0, 'Decrease'))
  press(host, 0)
  press(host, 1)
  expect(rows()[1]).toMatchObject({ w: 55, r: 14, done: true })
  click(step(0, 'Decrease'))
  expect(rows().map(x => x.r)).toEqual([13, 14])
  press(host, 1)
  expect(fields(host, 'Reps')[1].value).toBe('')
  click(step(1, 'Increase'))
  press(host, 1)
  press(host, 1)
  expect(fields(host, 'Reps')[1].value).toBe('8')
})

it('blocks visible zero reps, including warm-up, without reaching back past a historical zero', () => {
  mount([entry('0025', [
    row('warm', { warmup: true, r: 0 }), row('good', { r: 14, done: true }),
    row('old-zero', { r: 0, done: true }), row('later'),
  ])], 'list', { wc: { hideSuggestedReps: true }, restSec: 90 })
  press(host, 0)
  expect(useUI.getState().toastMsg).toBe('You cannot complete a set with 0 repetitions. If you did not perform any repetitions, leave the set incomplete.')
  press(host, 3)
  expect(useUI.getState().toastMsg).toBe('Enter repetitions before completing the set.')
  expect(useUI.getState().timer).toBeNull()
  expect(rows().map(x => [x.r, x.done])).toEqual([[0, false], [14, true], [0, true], [8, false]])
})

it('repeats only the corresponding completed limb and saves a partial pair with zero load', () => {
  const prior = makeSideSet(row('first'))
  Object.assign(prior.sides.L, { r: 12, done: true })
  Object.assign(prior.sides.R, { r: 10, done: true })
  const next = makeSideSet(row('next', { w: 0 }))
  mount([entry('0190', [prior, next, makeSideSet(row('later'))], { side: true })], 'compact',
    { wc: { hideSuggestedReps: true } })
  press(host, 3)
  expect(rows()[1].sides).toMatchObject({ L: { w: 0, done: false }, R: { w: 0, r: 10, done: true } })
  expect(fields(host, 'Weight').slice(2, 4).every(x => x.disabled)).toBe(true)
  expect(ticks(host).slice(4).every(x => x.disabled)).toBe(true)
  const saved = buildCompletedWorkout(state().active, { end: Date.now() })
  expect(saved.entries[0].sets[1].sides).toMatchObject({ L: { done: false }, R: { w: 0, r: 10, done: true } })
  write(fields(host, 'Reps')[2], '7')
  press(host, 2)
  expect(rows()[1].sides).toMatchObject({ L: { r: 7, done: true }, R: { r: 10, done: true } })
  press(host, 3)
  expect(fields(host, 'Reps').slice(2, 4).map(x => x.value)).toEqual(['7', ''])
  expect(rows()[1].sides.L).toMatchObject({ r: 7, done: true })
})

it('keeps native deload counts visible with Hide on and uses the displayed count', () => {
  const lift = entry('0025', [row('prior', { r: 14, done: true }), row('deload', { r: 5 })])
  mount([{ ...lift, noProg: true, plan: { kind: 'deloadweek' } }], 'list', { wc: { hideSuggestedReps: true } })
  expect(fields(host, 'Reps')[1].value).toBe('5')
  press(host, 1)
  expect(rows()[1]).toMatchObject({ r: 5, done: true })
  expect(state().wc.hideSuggestedReps).toBe(true)
})

it('allows the right limb first, saves that partial fact, and unlocks the next pair only after the left', () => {
  const side = () => ({ w: 20, r: 5, done: false })
  const pair = sid => row(sid, { w: 20, r: 10, sides: { L: side(), R: side() } })
  mount([entry('0190', [pair('a'), pair('b')], { side: true })])
  press(host, 1)
  expect(ticks(host).map(x => x.disabled)).toEqual([false, false, true, true])
  const saved = buildCompletedWorkout(state().active, { end: Date.now() })
  expect(saved.entries[0].sets[0].sides).toMatchObject({ L: { done: false }, R: { w: 20, r: 5, done: true } })
  expect(saved.entries[0].sets[1]).toMatchObject({ done: false, sides: { L: { done: false }, R: { done: false } } })
  keyboard()
  expect(rows()[0].done).toBe(true)
  expect(ticks(host).map(x => x.disabled)).toEqual([false, false, false, false])
})

it.each(['cards', 'list', 'compact'])('shares pair load and locks both weight controls in %s', layout => {
  const pair = (sid, w, extra = {}) => row(sid, { w, sides: { L: { w, r: 5, done: false }, R: { w, r: 6, done: false } }, ...extra })
  mount([entry('0190', [pair('warm', 10, { warmup: true }), pair('first', 20), pair('later', 20)], { side: true })], layout)
  const weights = () => fields(host, 'Weight')
  const step = (i, label) => ticks(host)[i].closest('.setrow').querySelector(`button[aria-label*="${label}"][aria-label*="Increase"]`)
  const pairAt = i => Object.values(rows()[i].sides).map(s => [s.w, s.r, s.done])
  act(() => {
    const input = weights()[1]
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '12.5')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(pairAt(0)).toEqual([[12.5, 5, false], [12.5, 6, false]])
  press(host, 1)
  click(step(3, 'Weight'))
  expect(pairAt(1)).toEqual([[22.5, 5, false], [22.5, 6, false]])
  expect(pairAt(2).map(s => s[0])).toEqual([22.5, 22.5])
  expect(weights().slice(0, 2).every(x => x.disabled)).toBe(true)
  press(host, 3)
  click(step(3, 'Reps'))
  expect(pairAt(1)).toEqual([[22.5, 5, false], [22.5, 7, true]])
  expect(weights().slice(2, 4).every(x => x.disabled)).toBe(true)
  expect([step(2, 'Weight').disabled, step(3, 'Weight').disabled]).toEqual([true, true])
  press(host, 2)
  press(host, 3)
  expect(weights().slice(2, 4).every(x => x.disabled)).toBe(true)
  press(host, 2)
  click(step(2, 'Weight'))
  expect(pairAt(1)).toEqual([[25, 5, false], [25, 7, false]])
})

it('uses the pinned native step, including explicit zero assistance', () => {
  const id = '0017'
  const settings = { unit: 'kg', exUnit: { [id]: { unit: 'lb' } } }
  const w = storedWeight(settings, id, 5)
  const e = entry(id, [makeSideSet(row('assisted', { w, r: 16 }))], { side: true })
  e.planned = { policy: 'adp', reps: 20, repsMin: 12 }
  mount([e], 'list', settings)
  const right = ticks(host)[1].closest('.setrow')
  expect(fields(host, 'Weight').map(x => x.value)).toEqual(['5', '5'])
  click(right.querySelector('button[aria-label*="Weight"][aria-label*="Decrease"]'))
  expect(rows()[0].sides).toMatchObject({
    L: { w: 0, adpZero: true, done: false }, R: { w: 0, adpZero: true, done: false },
  })
  expect(fields(host, 'Weight').map(x => x.value)).toEqual(['0', '0'])
  press(host, 1)
  expect(rows()[0].sides).toMatchObject({ L: { done: false }, R: { w: 0, adpZero: true, done: true } })
})

it('derives timed-pair and distance eligibility after resuming with an earlier open row', () => {
  const hold = (sid, side) => ({ sid, side, w: 0, sec: 30, done: false })
  const carry = sid => ({ sid, w: 30, m: 20, done: false })
  mount([entry('plank', [hold('hl', 'L'), hold('hr', 'R'), hold('nextl', 'L'), hold('nextr', 'R')], { mode: 'time', side: true }),
    entry('carry', [carry('one'), carry('two')], { mode: 'distance' })])
  const play = () => [...host.querySelectorAll('.setgo')]
  expect(play().map(x => x.disabled)).toEqual([false, false, true, true])
  expect(ticks(host).map(x => x.disabled)).toEqual([false, false, true, true, false, true])
  click(play()[2])
  expect(useUI.getState().work).toBeNull()
  click(play()[1])
  expect(useUI.getState().work?.owner.i).toBe(1)
  act(() => useUI.getState().finishWorkEarly())
  expect(rows()[1].done).toBe(true)
  expect(play()[2].disabled).toBe(true)
  press(host, 0)
  expect(play()[2].disabled).toBe(false)
  press(host, 4)
  expect(ticks(host)[5].disabled).toBe(false)

  const resumed = structuredClone(state())
  resumed.active.entries[0].sets[0].done = false
  resumed.active.entries[1].sets[0].done = false
  act(() => useStore.setState({ S: resumed }))
  expect(rows()[1].done).toBe(true)
  expect(play()[2].disabled).toBe(true)
  expect(ticks(host)[5].disabled).toBe(true)
})

it('shares a timed span’s load while leaving each hold’s duration and tick independent', () => {
  const hold = (sid, side, sec) => ({ sid, side, w: 10, sec, done: false })
  mount([entry('plank', [hold('hl', 'L', 25), hold('hr', 'R', 35), hold('nextl', 'L', 45), hold('nextr', 'R', 50)], { mode: 'time', side: true })])
  const step = (i, what) => ticks(host)[i].closest('.setrow').querySelector(`button[aria-label*="${what}"][aria-label*="Increase"]`)
  click(step(1, 'Weight'))
  expect(rows().map(x => [x.w, x.sec, x.done])).toEqual([[12.5, 25, false], [12.5, 35, false], [12.5, 45, false], [12.5, 50, false]])
  press(host, 1)
  expect([step(0, 'Weight').disabled, step(1, 'Weight').disabled]).toEqual([true, true])
  click(step(1, 'Seconds'))
  expect(rows().slice(0, 2).map(x => [x.w, x.sec, x.done])).toEqual([[12.5, 25, false], [12.5, 40, true]])
  press(host, 1)
  expect(step(0, 'Weight').disabled).toBe(false)
})

it('uses the weaker actual limb for ADP and leaves partial and manual pairs alone', () => {
  const pair = (sid, w = 20) => makeSideSet(row(sid, { w, r: 20 }))
  const warm = { ...pair('warm', 10), warmup: true }
  warm.sides.R.done = true
  const manual = pair('manual')
  manual.sides.R.weightOrigin = 'manual'
  const partial = pair('partial')
  partial.sides.L.done = true
  const e = entry('0190', [warm, pair('anchor'), pair('open'), manual, partial],
    { side: true, reps: 24, repsMin: 16, inc: 2.5 })
  e.planned = { policy: 'adp', reps: 24, repsMin: 16 }
  mount([e])
  const step = (i, what, dir) => ticks(host)[i].closest('.setrow').querySelector(`button[aria-label*="${what}"][aria-label*="${dir}"]`)
  click(step(3, 'Weight', 'Increase'))
  expect(rows().map(r => r.w)).toEqual([10, 22.5, 22.5, 20, 20])
  click(step(3, 'Weight', 'Decrease'))
  for (let j = 0; j < 4; j++) click(step(3, 'Reps', 'Increase'))
  for (let j = 0; j < 4; j++) click(step(2, 'Reps', 'Decrease'))
  press(host, 3)
  expect(rows()[2].w).toBe(20)
  press(host, 2)
  expect(rows()[2].sides).toMatchObject({ L: { w: 17.5 }, R: { w: 17.5 } })
  expect(rows()[3].w).toBe(20)
  expect(rows()[4].sides).toMatchObject({ L: { w: 20, done: true }, R: { w: 20, done: false } })
  press(host, 2)
  expect(rows()[2].sides).toMatchObject({ L: { w: 20 }, R: { w: 20 } })
  click(step(2, 'Weight', 'Increase'))
  expect(rows()[1].w).toBe(20)
  expect(rows()[0].sides).toEqual(warm.sides)
})

it('reramps both open warm-up limbs but leaves restored unequal or completed work unchanged', () => {
  const pair = (sid, w, extra = {}) => ({ ...makeSideSet(row(sid, { w, r: 20 })), ...extra })
  const warm = pair('warm', 10, { warmup: true })
  const old = pair('old', 20, { warmup: true })
  old.sides.R.w = 15
  old.sides.R.done = true
  const completed = pair('completed', 20, { done: true })
  completed.sides.L.done = completed.sides.R.done = true
  mount([entry('0190', [warm, old, pair('first', 20), completed], { side: true })])
  const step = ticks(host)[5].closest('.setrow').querySelector('button[aria-label*="Weight"][aria-label*="Increase"]')
  click(step)
  expect(rows()[0].sides).toMatchObject({ L: { w: 10, done: false }, R: { w: 10, done: false } })
  click(step)
  expect(rows()[0].sides).toMatchObject({ L: { w: 12.5, done: false }, R: { w: 12.5, done: false } })
  expect(rows()[1]).toEqual(old)
  expect(rows()[3]).toEqual(completed)
})

it('replays actual ADP pair adjustments and freezes independent performed loads', async () => {
  const policy = 'adp'
  const pair = (sid, w = 20) => makeSideSet(row(sid, { w, r: 20 }))
  const e = entry('0190', [pair('first'), pair('second')], { side: true, reps: 24, repsMin: 16 })
  e.planned = { policy, reps: 24, repsMin: 16 }
  let queue = []
  const save = vi.fn(async () => true)
  const ack = vi.fn(async ({ ids }) => { queue = queue.filter(ev => !ids.includes(ev.id)) })
  _setLivePluginForTest({ drain: async () => ({ events: queue }), ack }, () => ({ ...store(), saveNow: save }))
  mount([e], 'list', { liveWidget: { buttons: { adjust: true } } })
  const drain = async () => { await act(async () => { await drainLiveEvents() }) }
  await drain()
  const card = () => buildLiveActivity(state(), null, {}, { android: true }).state.cur
  const open = card()
  expect(open.sid).toBe('first')
  const tap = Date.now() - 2000
  const adjust = { id: 'adjust', type: 'adjust', field: 'w', value: 22.5, at: tap, unit: 'kg',
    wid: 'seq', exId: e.id, sid: open.sid, entryIdx: open.entryIdx, setIdx: open.setIdx, adjustSide: 'L' }
  queue = [adjust]
  await drain()
  expect(rows().map(x => x.sides)).toMatchObject(Array(2).fill({ L: { w: 22.5 }, R: { w: 22.5 } }))
  press(host, 1)
  const right = structuredClone(rows()[0].sides.R)
  const partial = card()
  expect(partial.sid).toBe('first')
  expect(rows()[0].sides).toMatchObject({ L: { w: 22.5 }, R: { w: 22.5, done: true } })
  queue = [{ ...adjust, id: 'late', value: 25 }, { ...adjust, id: 'wrong', sid: 'missing', value: 30 },
    { ...adjust, id: 'other-workout', wid: 'wrong', value: 32.5 }]
  await drain()
  expect(rows()[0].sides).toMatchObject({ L: { w: 22.5, done: false }, R: right })
  expect(rows()[1].w).toBe(22.5)
  expect(ack).toHaveBeenLastCalledWith({ ids: ['late', 'wrong', 'other-workout'] })
  const log = { ...adjust, id: 'log', type: 'setDone', at: tap + 1,
    adp: { u: 'kg', L: { w: 25, r: 5 }, R: { w: 30, r: 14 } } }
  queue = [log]
  await drain()
  expect(rows()[0].sides).toMatchObject({ L: { w: 25, r: 5, at: log.at, done: true }, R: right })
  expect(rows()[1].w).toBe(22.5)
  expect(save.mock.invocationCallOrder.at(-1)).toBeLessThan(ack.mock.invocationCallOrder.at(-1))
  expect(ack).toHaveBeenLastCalledWith({ ids: ['log'] })
  const saved = buildCompletedWorkout(state().active, { end: Date.now() })
  expect(saved.entries[0].sets[0].sides).toMatchObject({
    L: { w: 25, r: 5, at: log.at, done: true }, R: { w: right.w, at: right.at, done: true },
  })
  press(host, 0)
  press(host, 1)
  expect(fields(host, 'Weight').slice(0, 2).every(x => !x.disabled)).toBe(true)
  queue = [{ ...adjust, id: 'pre-undo', at: log.at + 1, value: 35 }]
  await drain()
  expect(rows()[0].sides).toMatchObject({ L: { w: 25, done: false }, R: { w: right.w, done: false } })
})

it('replays Android notification Log and adjust in queue order, rejecting the same SID after Undo', async () => {
  let queue = []
  const save = vi.fn(async () => true)
  const ack = vi.fn(async ({ ids }) => { queue = queue.filter(x => !ids.includes(x.id)) })
  _setLivePluginForTest({ drain: async () => ({ events: queue }), ack }, () => ({ ...store(), saveNow: save }))
  const bench = entry('0025', [row('first'), row('second'), row('third')])
  mount([bench])
  const drain = async () => { await act(async () => { await drainLiveEvents() }) }
  await drain()
  const card = () => buildLiveActivity(state()).state
  expect([card().cur, ...card().ahead].map(x => x.sid)).toEqual(['first', 'second', 'third'])
  const event = (set, id, details) => ({ wid: 'seq', id, exId: set.exId, entryIdx: set.entryIdx, setIdx: set.setIdx,
    sid: set.sid, at: Date.now() - 15_000, ...details })
  const first = event(card().cur, 'log-first', { type: 'setDone' })
  const adjust = event(card().ahead[0], 'adjust-second', { type: 'adjust', field: 'w', value: 55 })
  const log = event(card().ahead[0], 'log-second', { type: 'setDone', at: first.at + 1000 })
  queue = [adjust, log]
  await drain()
  expect(rows().map(x => [x.done, x.w, x.at])).toEqual([[false, 50, undefined], [false, 50, undefined], [false, 50, undefined]])
  expect(applyAdjust(structuredClone(state()), 0, 1, 'w', 70)).toBe(false)
  expect(save.mock.invocationCallOrder[0]).toBeLessThan(ack.mock.invocationCallOrder[0])
  expect(ack).toHaveBeenLastCalledWith({ ids: [adjust.id, log.id] })

  queue = [first, { ...adjust, id: 'valid-adjust' }, { ...log, id: 'valid-log' }]
  await drain()
  expect(rows().map(x => [x.done, x.w, x.at])).toEqual([[true, 50, first.at], [true, 55, log.at], [false, 55, undefined]])
  expect(card().cur.sid).toBe('third')
  const third = card().cur
  press(host, 0)
  queue = [event(third, 'late-adjust', { type: 'adjust', field: 'w', value: 80 }),
    event(third, 'late-log', { type: 'setDone' })]
  await drain()
  expect(rows().map(x => [x.done, x.w, x.at])).toEqual([[false, 50, first.at], [true, 55, log.at], [false, 55, undefined]])
  expect(card().cur.sid).toBe('first')
})

it('refuses a new page-generated ADP snapshot before its side effects can touch a blocked row', async () => {
  const log = { wid: 'seq', id: 'app-late-adp', exId: '0025', sid: 'second', entryIdx: 0, setIdx: 1,
    type: 'setDone', at: Date.now() - 1000, adp: { w: 75, r: 12, u: 'kg' } }
  const ack = vi.fn(async () => {})
  _setLivePluginForTest({ drain: async () => ({ events: [log] }), ack }, store)
  const bench = { ...entry('0025', [row('first'), row('second')]), planned: { policy: 'adp', repsMin: 6, reps: 8 } }
  mount([bench])
  await act(async () => { await drainLiveEvents() })
  expect(ack).toHaveBeenCalledWith({ ids: [log.id] })
  expect(rows()[1]).toEqual(row('second'))
})

it('drains a real native reveal and completion before Finish', async () => {
  let queue = []
  const save = vi.fn(async () => true)
  const ack = vi.fn(async () => { queue = [] })
  _setLivePluginForTest({ drain: async () => ({ events: queue }), ack }, () => ({ ...store(), saveNow: save }))
  mount([entry('0025', [row('first', { r: 14 }), row('second')])],
    'list', { wc: { hideSuggestedReps: true }, liveWidget: { buttons: { adjust: true } } })
  await act(async () => { await drainLiveEvents() })
  const { cur } = buildLiveActivity(state()).state
  const at = Date.now() - 3000
  const first = { wid: 'seq', exId: cur.exId, entryIdx: 0, setIdx: 0, sid: cur.sid, at }
  queue = [
    { ...first, id: 'reveal', type: 'adjust', field: 'r', value: 14, revealR: ['set'] },
    { ...first, id: 'log', type: 'setDone', at: at + 1 },
  ]
  await act(async () => { requestLiveFinish('seq'); await drainLiveEvents() })
  expect(ack).toHaveBeenCalledWith({ ids: ['reveal', 'log'] })
  expect(save.mock.invocationCallOrder.at(-1)).toBeLessThan(ack.mock.invocationCallOrder.at(-1))
  expect(rows()[0]).toMatchObject({ w: 50, r: 14, at: at + 1, done: true })
  expect(rows()[1].done).toBe(false)
  expect(useUI.getState().sheets).toHaveLength(1)
})

it('uses performed ADP notification loads in actual save and the next Start', async () => {
  const cfg = { id: '0025', prog: 'adp', sets: 4, reps: 12, repsMin: 8, inc: 2.5, weight: 50, warmup: 'none' }
  const routine = { id: 'adp', ex: [cfg] }
  const options = { unit: 'kg', lastFrom: 'compatible', routines: [routine] }
  const { entries, routineIds } = buildCombinedEntries(options, [routine.id])
  let queue = []
  const ack = vi.fn(async () => { queue = [] })
  _setLivePluginForTest({ drain: async () => ({ events: queue }), ack }, store)
  mount(entries, 'list', options)
  act(() => store().update(s => { s.active.routineIds = routineIds }))
  await act(async () => { await drainLiveEvents() })
  const log = async (w, r, offset) => {
    const { sid, entryIdx, setIdx } = buildLiveActivity(state()).state.cur
    queue = [{ wid: 'seq', id: `log-${sid}`, exId: cfg.id, sid, entryIdx, setIdx,
      type: 'setDone', at: state().active.start + offset, adp: { w, r, u: 'kg' } }]
    await act(async () => { await drainLiveEvents() })
  }
  await log(50, 10, 1000)
  expect(rows()[0]).toMatchObject({ w: 50, r: 10, done: true })
  await log(50, 14, 2000)
  expect(rows()[2]).toMatchObject({ w: 55, done: false })
  await log(55, 14, 3000)
  expect(rows()[3]).toMatchObject({ w: 60, done: false })
  act(() => finishWorkoutNow())
  expect(state().active).toBeNull()
  const saved = state().workouts.at(-1)
  expect(finishCompare(state(), saved)[0]).toMatchObject({
    today: [{ w: 50, r: 10 }, { w: 50, r: 14 }, { w: 55, r: 14 }], next: { w: 60, kind: 'up' },
  })
  expect(buildCombinedEntries(state(), routineIds).entries[0].sets[0].w).toBe(60)
})

it('keeps the original rest after genuinely new work despite an earlier warm-up Undo', () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  mount([entry('0025', [row('w1', { warmup: true }), row('w2', { warmup: true }), row('a'), row('b'), row('c')])],
    'list', { restSec: 120, wc: { hideSuggestedReps: false } })
  for (const [i, sec] of [[0, 0], [1, 50], [2, 100], [0, 110], [3, 150]]) {
    clock.mockReturnValue(now + sec * 1000)
    press(host, i)
  }
  expect(rows()[3]).toMatchObject({ done: true, restPlan: { at: now + 150000, sec: 120 } })
  clock.mockReturnValue(now + 305000)
  press(host, 4)
  const intervals = restIntervals(buildCompletedWorkout(state().active))
  expect(intervals).toContainEqual(expect.objectContaining({ planned: 120, actual: 155, delta: 35 }))
})

it('keeps a restored personal routine locked despite the native unlock flag', () => {
  mount([entry('0025', [row('a'), row('b')])])
  act(() => store().update(s => { s.active.routineId = 'r'; s.active.structureUnlocked = true }, false))
  const saved = localStorage.getItem('gym_state_v1')
  expect(saved).toBeTruthy()
  act(() => useStore.setState({ S: JSON.parse(saved) }))
  expect(host.querySelector('.whdr').textContent).toContain('Structure locked')
  expect([...host.querySelectorAll('button')].some(b => b.textContent === 'Add set')).toBe(false)
  press(host, 1)
  expect(rows()[1].done).toBe(false)
  press(host, 0)
  expect(rows()[0].done).toBe(true)
  press(host, 1)
  expect(rows()[1].done).toBe(true)
})

it('a stale Done cannot undo another tab’s recorded set', () => {
  mount([entry('0025', [row('a'), row('b')])])
  expect(ticks(host)[0].getAttribute('aria-checked')).toBe('false')
  const other = structuredClone(state())
  other._ts = (state()._ts || 0) + 1000000
  Object.assign(other.active.entries[0].sets[0], { done: true, at: Date.now(), r: 11 })
  localStorage.setItem('gym_state_v1', JSON.stringify(other))
  localStorage.setItem('gym_state_owner', '')
  localStorage.setItem('gym_state_wid', 'other-tab-done')
  press(host, 0)
  expect(rows()[0]).toMatchObject({ done: true, r: 11 })
})

it('a stale Undo cannot complete a set already reopened in another tab', () => {
  const at = Date.now() - 10000
  mount([entry('0025', [row('a', { done: true, at }), row('b')])])
  expect(ticks(host)[0].getAttribute('aria-checked')).toBe('true')
  const other = structuredClone(state())
  other._ts = (state()._ts || 0) + 1000000
  Object.assign(other.active.entries[0].sets[0], { done: false, eat: at + 1 })
  localStorage.setItem('gym_state_v1', JSON.stringify(other))
  localStorage.setItem('gym_state_owner', '')
  localStorage.setItem('gym_state_wid', 'other-tab-undo')
  press(host, 0)
  expect(rows()[0]).toMatchObject({ done: false, r: 8 })
})

it('does not offer adding a routine or writing a live routine in Personal', () => {
  const cfg = { id: '0025', mode: 'reps', sets: 2, reps: 8, weight: 50, restSec: 90 }
  mount([{ ...entry('0025', [row('a'), row('b')], { ...cfg, restSec: 150 }), rid: 'r' }], 'list',
    { routines: [{ id: 'r', name: 'Push', ex: [cfg] }] })
  act(() => addRoutineToSessionSheet())
  expect(useUI.getState().sheets).toHaveLength(0)
  click(host.querySelector('button.iconbtn[title="More"]'))
  const sheet = useUI.getState().sheets.at(-1)
  expect(sheet).toBeTruthy()
  act(() => root.render(sheet.render(sheet.close)))
  expect(host.textContent).not.toContain('Update routine')
  expect(state().routines[0].ex[0].restSec).toBe(90)
})

it('assigns stable IDs to ordinary personal rows before and after adding ADP', () => {
  const ordinary = entry('0025', [{ w: 50, r: 8, done: true }, { w: 50, r: 8, done: false }])
  ordinary.planned = { policy: 'double' }
  mount([ordinary])
  act(() => store().update(s => { s.active.entries[0].sets[1].r = 9 }, false))
  const ids = rows().map(r => r.sid)
  expect(ids.every(id => typeof id === 'string')).toBe(true)
  act(() => store().update(s => { s.active.entries.push({ ...entry('0043', [{ w: 50, r: 8, done: false }]), planned: { policy: 'adp' } }) }, false))
  expect(rows().map(r => r.sid)).toEqual(ids)
  expect(new Set([...ids, rows(1)[0].sid]).size).toBe(3)
  expect(rows(1)[0].sid).toEqual(expect.any(String))
  expect(rows()[0]).toMatchObject({ done: true, w: 50, r: 8 })
})


it('an already queued, identified ADP zero remains a recorded fact after upgrade', () => {
  const at = Date.now() - 1000
  mount([{ ...entry('0025', [row('a'), row('b')]), planned: { policy: 'adp', repsMin: 6, reps: 8 } }])
  const event = { id: 'legacy-zero', wid: 'seq', exId: '0025', sid: 'a', entryIdx: 0, setIdx: 0,
    type: 'setDone', at, adp: { w: 50, r: 0, u: 'kg' } }
  act(() => { expect(applyLiveEvents([event], store, [])).toEqual([event.id]) })
  expect(rows()[0]).toMatchObject({ done: true, r: 0, w: 50, at })
})


it('does not turn an uncaptured zero draft into a pending completed fact', () => {
  mount([{ ...entry('0025', [row('a', { r: 0 }), row('b')]), planned: { policy: 'adp', repsMin: 6, reps: 8 } }])
  const event = { id: 'legacy-missing-reps', wid: 'seq', exId: '0025', sid: 'a', entryIdx: 0, setIdx: 0,
    type: 'setDone', at: Date.now() - 1000, adp: { w: 50, u: 'kg' } }
  act(() => { expect(applyLiveEvents([event], store, [])).toEqual([event.id]) })
  expect(rows()[0]).toMatchObject({ done: false, r: 0 })
})


it('preserves a validated pre-upgrade later ADP completion without inventing the first set', () => {
  const at = Date.now() - 1000
  mount([{ ...entry('0025', [row('first'), row('second')]), planned: { policy: 'adp', repsMin: 6, reps: 8 }, adpFirstSid: 'first' }])
  const event = { id: 'legacy-second', wid: 'seq', exId: '0025', sid: 'second', entryIdx: 0, setIdx: 1,
    type: 'setDone', at, adp: { w: 55, r: 10, u: 'kg' } }
  act(() => { expect(applyLiveEvents([event], store, [])).toEqual([event.id]) })
  expect(rows()[0]).toMatchObject({ done: false, w: 50, r: 8 })
  expect(rows()[1]).toMatchObject({ done: true, w: 55, r: 10, at })
  expect(state().active.entries[0].adpFirstSid).toBe('first')
})

it('retains an identified visible non-ADP zero confirmed by the old native card', () => {
  const at = Date.now() - 1000
  mount([entry('0025', [row('first', { r: 0 }), row('second')])])
  const event = { id: 'legacy-visible-zero', wid: 'seq', exId: '0025', sid: 'first', entryIdx: 0, setIdx: 0, type: 'setDone', at }
  act(() => { expect(applyLiveEvents([event], store, [])).toEqual([event.id]) })
  expect(rows()[0]).toMatchObject({ done: true, r: 0, at })
})

it('waits for the native queue before presenting the in-app Finish decision', async () => {
  let release, queue = []
  let delayed = false
  const drain = vi.fn(async () => delayed ? await new Promise(resolve => { release = () => { delayed = false; resolve({ events: queue }) } }) : { events: queue })
  const ack = vi.fn(async () => { queue = [] })
  const save = vi.fn(async () => true)
  _setLivePluginForTest({ drain, ack }, () => ({ ...store(), saveNow: save }))
  const at = Date.now() - 1000
  mount([entry('0025', [row('first', { done: true, at: at - 1000 }), row('second'), row('third')])])
  await act(async () => { await drainLiveEvents() })
  queue = [{ id: 'legacy-before-finish', wid: 'seq', exId: '0025', sid: 'second', entryIdx: 0, setIdx: 1, type: 'setDone', at }]
  delayed = true
  await act(async () => { void drainLiveEvents(); await Promise.resolve(); await Promise.resolve() })
  click([...host.querySelectorAll('button')].find(b => b.textContent === 'Finish'))
  expect(useUI.getState().sheets).toHaveLength(0)
  await act(async () => { release(); await drainLiveEvents(); await drainLiveEvents() })
  expect(ack).toHaveBeenCalledWith({ ids: ['legacy-before-finish'] })
  expect(save).toHaveBeenCalledBefore(ack)
  expect(rows()[1]).toMatchObject({ done: true, at })
  const sheet = useUI.getState().sheets.at(-1)
  expect(sheet).toBeTruthy()
  act(() => root.render(sheet.render(() => {})))
  click([...host.querySelectorAll('.menu-item')].find(b => b.textContent.includes('Finish and save')))
  expect(state().workouts.at(-1).entries[0].sets[1]).toMatchObject({ done: true, at })
})


it('retains the visible zero and positive limb from a legacy paired log', () => {
  const at = Date.now() - 1000
  const pair = makeSideSet(row('pair', { r: 16 }))
  pair.sides.L.r = 0
  mount([entry('0190', [pair, makeSideSet(row('next'))], { side: true })], 'list', { wc: { hideSuggestedReps: false } })
  const event = { id: 'legacy-pair-zero', wid: 'seq', exId: '0190', sid: 'pair', type: 'setDone', at }
  act(() => { expect(applyLiveEvents([event], store, [])).toEqual([event.id]) })
  expect(rows()[0].sides).toMatchObject({ L: { done: true, r: 0, at }, R: { done: true, r: 8, at } })
})

it('retains a captured ADP limb without inventing the hidden partner', () => {
  const at = Date.now() - 1000
  const e = entry('0190', [makeSideSet(row('pair', { r: 16 })), makeSideSet(row('next'))], { side: true })
  e.planned = { policy: 'adp', reps: 16, repsMin: 12 }
  mount([e], 'list', { wc: { hideSuggestedReps: true } })
  const event = { id: 'legacy-pair-blank', wid: 'seq', exId: '0190', sid: 'pair', type: 'setDone', at,
    blankR: ['R'], adp: { u: 'kg', L: { w: 50, r: 12 }, R: { w: 50, r: 8 } } }
  act(() => { expect(applyLiveEvents([event], store, [])).toEqual([event.id]) })
  expect(rows()[0].sides).toMatchObject({ L: { done: true, r: 12, at }, R: { done: false, r: 8 } })
  expect(rows()[0].done).toBe(false)
})

it('resumes at the validated legacy ADP tap rather than the time of replay', () => {
  const now = Date.now()
  const at = now - 5000
  mount([{ ...entry('0025', [row('first'), row('next')]), planned: { policy: 'adp', repsMin: 6, reps: 8 } }])
  act(() => store().update(s => { s.active.pausedAt = now - 10000 }, false))
  const event = { id: 'legacy-paused', wid: 'seq', exId: '0025', sid: 'first', type: 'setDone', at,
    adp: { w: 50, r: 8, u: 'kg' } }
  act(() => { expect(applyLiveEvents([event], store, [])).toEqual([event.id]) })
  expect(rows()[0]).toMatchObject({ done: true, at })
  expect(state().active.pauses).toEqual([{ from: now - 10000, to: at }])
})


it('does not re-tick a pair after newer Undo', () => {
  const at = Date.now() - 5000
  const e = entry('0190', [makeSideSet(row('pair', { r: 16 })), makeSideSet(row('next'))], { side: true })
  mount([e], 'list', { wc: { hideSuggestedReps: false } })
  for (const k of [0, 1, 0, 1]) press(host, k)
  const { L, R } = rows()[0].sides
  for (const side of [L, R]) { expect(side.done).toBe(false); expect(side.eat).toBeGreaterThan(at) }
  const ev = { id: 'legacy-older', wid: 'seq', exId: '0190', sid: 'pair', type: 'setDone', at }
  act(() => { expect(applyLiveEvents([ev], store, [])).toEqual([ev.id]) })
  expect(rows()[0].sides).toEqual({ L, R })
})

it('retains a newer in-app pause when replaying an older factual tap', () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const at = now - 5000
  mount([{ ...entry('0025', [row('first'), row('next')], { restSec: 120 }), planned: { policy: 'adp', repsMin: 6, reps: 8 } }])
  click(host.querySelector('[aria-label="Workout options"]'))
  const menu = useUI.getState().sheets.at(-1)
  const menuHost = document.createElement('div')
  const menuRoot = createRoot(menuHost)
  try {
    act(() => menuRoot.render(menu.render(() => {})))
    click([...menuHost.querySelectorAll('.menu-item')].find(b => b.textContent.includes('Pause workout')))
    expect(state().active.pausedAt).toBe(now)
    expect(useUI.getState().timer).toBeNull()
    clock.mockReturnValue(now + 1000)
    const event = { id: 'legacy-before-pause', wid: 'seq', exId: '0025', sid: 'first', type: 'setDone', at,
      adp: { w: 50, r: 8, u: 'kg' } }
    act(() => { expect(applyLiveEvents([event], store, [])).toEqual([event.id]) })
    expect(rows()[0]).toMatchObject({ done: true, at })
    expect(state().active.pausedAt).toBe(now)
    expect(useUI.getState().timer).toBeNull()
  } finally { act(() => menuRoot.unmount()) }
})
