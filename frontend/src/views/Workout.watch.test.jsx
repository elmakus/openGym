// @vitest-environment happy-dom
// A set ticked on the Apple Watch runs the workout screen's own tick (lib/watch-sync.js): the
// weight and reps from the watch go into the row, the row is done, and the rest starts, exactly
// as a tap on the phone does it. Applied once, however often the event arrives.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout, { _resetHintQuiet } from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { ackedIds, applyEvents, bindWatchAppActions, buildSnapshot, ensureWatchSet, patchSetIn, _resetWatchSync } from '../lib/watch-sync.js'
import { garminSnapshot } from '../lib/garmin-snapshot.js'
import { GarminWatch, unpack } from '../../garmin/test/watch-model.mjs'
import { applyLiveEvents, liveActionEvent } from '../lib/live-activity.js'
import { applyWidgetEvents } from '../lib/widget-logger.js'
import { buildWidgetSnapshot } from '../lib/widgets.js'
import { finishWorkoutNow } from '../sheets.jsx'
import { buildCombinedEntries } from '../lib/session-merge.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { ensureSetIds } from '../lib/workout-model.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})), beacon: vi.fn(), appBase: () => '/' }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = v => JSON.parse(JSON.stringify(v))
let root, container

beforeEach(() => {
  _resetHintQuiet(); _resetWatchSync()
  vi.useFakeTimers()
  localStorage.clear()
  useUI.getState().stopRest()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null, swipeHint: null })
  const S = clone(DEF)
  S.hints = { swipeSets: true }
  S.restSec = 90
  S.active = { id: 'w-watch', d: '2026-10-13', start: Date.now(), routineIds: ['push'], structureUnlocked: false, name: 'Watch test', cur: 0,
    entries: [{ id: '0025', target: { sets: 2, reps: 8, weight: 60 }, sets: [{ w: 60, r: 8, done: false }, { w: 60, r: 8, done: false }] }] }
  useStore.setState({ S, user: null, ready: true })
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
})
afterEach(() => {
  act(() => root.unmount()); container.remove()
  useUI.getState().stopRest()
  vi.clearAllTimers(); vi.useRealTimers()
})

describe('a set ticked on the watch', () => {
  it('takes the watch\'s numbers, is ticked by the screen\'s own tick, and starts the rest', () => {
    const ev = { id: 'e1', type: 'setDone', wid: 'w-watch', exId: '0025', entryIdx: 0, setIdx: 0, w: 62.5, r: 7, at: Date.now() }
    act(() => { applyEvents([ev, ev], () => useStore.getState()) })
    const set = useStore.getState().S.active.entries[0].sets[0]
    expect(set).toMatchObject({ w: 62.5, r: 7, done: true })
    expect(typeof set.at).toBe('number')
    expect(useUI.getState().timer).toBeTruthy()           // the rest the tap would have started
    expect(useStore.getState().S.active.entries[0].sets[1].done).toBe(false)
    act(() => { applyEvents([ev], () => useStore.getState()) })
    expect(useStore.getState().S.active.entries[0].sets[0].done).toBe(true)   // not toggled back off
  })

  it('a row already ticked on the phone only takes the numbers', () => {
    act(() => { useStore.getState().update(s => { s.active.entries[0].sets[0].done = true }) })
    act(() => { applyEvents([{ id: 'e2', type: 'setDone', wid: 'w-watch', exId: '0025', entryIdx: 0, setIdx: 0, w: 65, r: 6 }], () => useStore.getState()) })
    expect(useStore.getState().S.active.entries[0].sets[0]).toMatchObject({ w: 65, r: 6, done: true })
  })

  it('keeps the watch\'s time on the set, and the watch\'s Finish saves the workout like Finish and save', () => {
    const at = Date.now() - 60000
    act(() => { applyEvents([{ id: 'e3', type: 'setDone', wid: 'w-watch', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, at }], () => useStore.getState()) })
    expect(useStore.getState().S.active.entries[0].sets[0].at).toBe(at)
    act(() => { applyEvents([{ id: 'f1', type: 'finish', wid: 'w-watch', at: at + 1000 }], () => useStore.getState()) })
    const S = useStore.getState().S
    expect(S.active).toBeNull()
    expect(S.workouts.at(-1)).toMatchObject({ id: 'w-watch' })
    expect(S.workouts.at(-1).entries[0].sets[0]).toMatchObject({ w: 60, r: 8, done: true, at })
  })

  it('a late limb tick after Finish updates only the finished workout, once', () => {
    const at = Date.now() - 5000
    const update = fn => act(() => useStore.getState().update(fn, false))
    update(s => {
      const e = s.active.entries[0]
      e.target.side = true
      e.sets = [{ sid: 'pair', w: 60, r: 10, done: false, sides: {
        L: { w: 60, r: 6, done: true, at }, R: { w: 60, r: 4, done: false },
      } }]
    })
    act(() => applyEvents([{ id: 'finish', type: 'finish', wid: 'w-watch', at: at + 4000 }], useStore.getState))
    const finished = () => useStore.getState().S.workouts.find(w => w.id === 'w-watch')
    expect(useStore.getState().S.active).toBeNull()
    expect(finished()).not.toHaveProperty('structureUnlocked')
    update(s => { s.active = { id: 'other', routineIds: ['push'], cur: 0, entries: [] } })
    const unbind = bindWatchAppActions({ patchSet: (where, fields, opts) => update(s => patchSetIn(s, where, fields, null, opts)) })
    try {
      const ev = { id: 'late-right', wid: 'w-watch', type: 'setDone', sid: 'pair', exId: '0025', entryIdx: 0, setIdx: 0,
        side: 'R', w: 55, r: 5, at: at + 1000, unit: 'kg' }
      expect(applyEvents([ev], useStore.getState)).toEqual([ev.id])
      const saved = finished()
      expect(saved.entries[0].sets[0]).toMatchObject({ at: at + 1000, sides: {
        L: { done: true, w: 60, r: 6, at }, R: { done: true, w: 55, r: 5 },
      } })
      expect(applyEvents([ev], useStore.getState)).toEqual([ev.id])
      expect(finished()).toBe(saved)
      expect(useStore.getState().S.active.entries).toEqual([])
    } finally { unbind() }
  })

  it('the watch\'s RPE goes on the set it ticked, and a later phone rating is not overwritten', () => {
    act(() => { applyEvents([{ id: 'r1', type: 'setDone', wid: 'w-watch', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, at: Date.now(), rpe: 8.5 }], () => useStore.getState()) })
    expect(useStore.getState().S.active.entries[0].sets[0]).toMatchObject({ done: true, rpe: 8.5 })
    expect(useStore.getState().S.active.entries[0].sets[0].rir).toBeUndefined()
    act(() => { useStore.getState().update(s => { Object.assign(s.active.entries[0].sets[1], { done: true, at: 9e12, rpe: 7 }) }) })
    act(() => { applyEvents([{ id: 'r2', type: 'setDone', wid: 'w-watch', exId: '0025', entryIdx: 0, setIdx: 1, w: 60, r: 8, at: 1000, rpe: 10 }], () => useStore.getState()) })
    expect(useStore.getState().S.active.entries[0].sets[1].rpe).toBe(7)
  })

  it('the watch\'s Discard drops the workout without saving it', () => {
    const before = useStore.getState().S.workouts.length
    act(() => { applyEvents([{ id: 'x1', type: 'discard', wid: 'w-watch', at: Date.now() }], () => useStore.getState()) })
    const S = useStore.getState().S
    expect(S.active).toBeNull()
    expect(S.workouts.length).toBe(before)
  })
})

// The watch starts its rest when Done is pressed; the phone hears of the set a moment later, or
// much later when it slept in a pocket or was out of reach. Its rest counts from the tick too.
describe('the rest after a set ticked on the watch', () => {
  const tick = (at, over = {}) => ({ id: 'r' + at, type: 'setDone', wid: 'w-watch', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, at, ...over })

  it('heard at once: the whole rest', () => {
    act(() => { applyEvents([tick(Date.now() - 400)], () => useStore.getState()) })
    expect(useUI.getState().timer.left).toBe(90)
  })

  it('heard half a minute late: ends when the watch\'s does', () => {
    const at = Date.now() - 30_000
    act(() => { applyEvents([tick(at)], () => useStore.getState()) })
    const tm = useUI.getState().timer
    expect(tm.left).toBe(60)
    expect(tm.endsAt).toBe(at + 90_000)
  })

  it('a set done twenty minutes ago (the phone was away) starts no rest now', () => {
    act(() => { applyEvents([tick(Date.now() - 20 * 60_000)], () => useStore.getState()) })
    expect(useUI.getState().timer).toBeNull()
    expect(useStore.getState().S.active.entries[0].sets[0].done).toBe(true)
  })

  it('a watch whose clock runs ahead leaves the phone\'s rest as it is', () => {
    act(() => { applyEvents([tick(Date.now() + 45_000)], () => useStore.getState()) })
    expect(useUI.getState().timer.left).toBe(90)
  })

  it('a whole backlog drained at once leaves no rest running and every set done', () => {
    const t = Date.now() - 15 * 60_000
    act(() => { applyEvents([tick(t), tick(t + 120_000, { setIdx: 1 })], () => useStore.getState()) })
    expect(useUI.getState().timer).toBeNull()
    expect(useStore.getState().S.active.entries[0].sets.map(s => s.done)).toEqual([true, true])
  })
})

describe('the same set on both sides', () => {
  it('a tick from the watch older than the phone\'s own keeps the phone\'s numbers, and its heart rate lands', () => {
    act(() => { useStore.getState().update(s => { Object.assign(s.active.entries[0].sets[0], { w: 70, r: 5, done: true, at: 5000 }) }) })
    act(() => { applyEvents([{ id: 'old', type: 'setDone', wid: 'w-watch', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, at: 4000, hr: { avg: 120, max: 130 } }], () => useStore.getState()) })
    expect(useStore.getState().S.active.entries[0].sets[0]).toMatchObject({ w: 70, r: 5, done: true, at: 5000, hr: { avg: 120, max: 130 } })
  })
})

// Every kind of set the watch logs: one side of a per-side set at a time, a hold with its seconds.
describe('sets of every kind from the watch', () => {
  const sideRow = () => ({ w: 20, r: 16, done: false, sides: { L: { w: 20, r: 8, done: false }, R: { w: 20, r: 8, done: false } } })
  const load = entries => act(() => { useStore.getState().update(s => { s.active.entries = entries }) })

  it('a per-side set: each side ticked on its own, the row done with both', () => {
    load([{ id: 'split', target: { sets: 1, reps: 16, weight: 20, side: true }, sets: [sideRow()] }])
    act(() => { applyEvents([{ id: 'l', type: 'setDone', wid: 'w-watch', exId: 'split', entryIdx: 0, setIdx: 0, side: 'L', w: 22.5, r: 8, at: 10 }], () => useStore.getState()) })
    let row = useStore.getState().S.active.entries[0].sets[0]
    expect(row.sides.L).toMatchObject({ w: 22.5, r: 8, done: true })
    expect(row.sides.R.done).toBe(false)
    expect(row.done).toBe(false)
    act(() => { applyEvents([{ id: 'r', type: 'setDone', wid: 'w-watch', exId: 'split', entryIdx: 0, setIdx: 0, side: 'R', w: 20, r: 7, at: 20 }], () => useStore.getState()) })
    row = useStore.getState().S.active.entries[0].sets[0]
    expect(row.sides.R).toMatchObject({ w: 20, r: 7, done: true })
    expect(row).toMatchObject({ done: true, r: 15, w: 22.5 })
    // the same side again changes nothing
    act(() => { applyEvents([{ id: 'r2', type: 'setDone', wid: 'w-watch', exId: 'split', entryIdx: 0, setIdx: 0, side: 'R', w: 20, r: 7, at: 20 }], () => useStore.getState()) })
    expect(useStore.getState().S.active.entries[0].sets[0].sides.R.done).toBe(true)
  })

  it('a hold: done with the seconds it lasted on the watch', () => {
    load([{ id: 'plank', target: { sets: 1, sec: 45, mode: 'time' }, sets: [{ sec: 45, done: false }] }])
    act(() => { applyEvents([{ id: 'h', type: 'setDone', wid: 'w-watch', exId: 'plank', entryIdx: 0, setIdx: 0, sec: 52, at: 30 }], () => useStore.getState()) })
    expect(useStore.getState().S.active.entries[0].sets[0]).toMatchObject({ sec: 52, done: true })
  })
})

describe('hidden reps in the mounted workout', () => {
  const state = () => useStore.getState().S
  const row = () => state().active.entries[0].sets[0]
  const reps = () => container.querySelector('input[aria-label="Set 1: Reps"]')
  const toggle = () => act(() => container.querySelector('[aria-label="Set 1 done"]').click())
  const step = () => act(() => reps().closest('.stp').querySelector('button').click())
  const configure = adp => act(() => useStore.getState().update(s => {
    s.wc.hideSuggestedReps = true
    if (adp) s.active.entries[0].planned = { policy: 'adp', reps: 10, repsMin: 6 }
  }))
  const snapshotTo = watch => watch.onPhone(garminSnapshot({ ...buildSnapshot(state()), acked: ackedIds() }))
  const deliver = packed => act(() => applyEvents([unpack(packed)], useStore.getState))

  it.each([
    ['phone', false], ['live card', false],
    ['phone', true], ['live card', true],
  ])('reveals reps from %s (repeated exercise: %s)', (surface, repeated) => {
    configure(false)
    act(() => useStore.getState().update(s => {
      const slot = { id: '0861', sets: 1, reps: 8, weight: 60 }
      s.routines = [{ id: 'r', prog: 'off', ex: repeated ? [slot, slot] : [slot] }]
      s.startFrom = 'plan'
      const start = (id, at) => {
        const { entries, routineIds } = buildCombinedEntries(s, ['r'])
        return { id, start: at, d: new Date(at).toISOString().slice(0, 10), entries, routineIds }
      }
      for (const d of [2, 1]) {
        const past = start('past-' + d, s.active.start - d * 86400000)
        Object.assign(past.entries[0].sets[0], { done: true, r: 12 })
        s.workouts.push(buildCompletedWorkout(past, { end: past.start + 60000 }))
      }
      Object.assign(s.active, start(s.active.id, s.active.start))
      ensureSetIds(s.active)
    }))
    expect(reps().value).toBe('')
    if (surface === 'phone') step()
    else {
      const event = liveActionEvent('rUp', state())
      expect(event).toMatchObject({ sid: row().sid })
      if (repeated) expect(event).not.toHaveProperty('forecast')
      else expect(event).toMatchObject({ forecast: { r: 12, w: 60, unit: 'kg' } })
      act(() => useStore.getState().update(s => { s.workouts = [] }))
      act(() => applyLiveEvents([event], useStore.getState))
    }
    const expected = repeated ? 8 : 12
    expect(reps().value).toBe(String(expected))
    expect(row()).toMatchObject({ w: 60, r: expected, done: false, repEntered: { set: true } })
    if (repeated) expect(state().active.entries[1].sets[0]).toMatchObject({ r: 8, done: false })
  })

  it.each(['phone', 'widget', 'watch', 'live'])('restores an untouched blank after a %s completion', surface => {
    configure(surface !== 'phone')
    expect(reps().value).toBe('')
    const event = { id: 'blank', wid: 'w-watch', type: 'setDone', exId: '0025', sid: row().sid,
      entryIdx: 0, setIdx: 0, unit: 'kg', w: 60, r: 0, at: Date.now() }
    if (surface === 'phone') toggle()
    if (surface === 'widget') act(() => applyWidgetEvents([{ ...event, blankR: ['set'] }], useStore.getState))
    if (surface === 'watch') act(() => applyEvents([{ ...event, blankR: true }], useStore.getState))
    if (surface === 'live') act(() => applyLiveEvents([liveActionEvent('log', state())], useStore.getState))
    expect(row()).toMatchObject({ done: true, r: 0 })
    expect(reps().value).toBe('0')
    toggle()
    expect(row().done).toBe(false)
    expect(reps().value).toBe('')
    expect(row()).not.toHaveProperty('repEntered')
    expect(row().adpReps?.manual).not.toBe(true)
    if (surface === 'phone') act(() => useStore.getState().update(s => {
      s.workouts = [1, 2].map(d => {
        const start = s.active.start - d * 86400000
        return { id: 'past-' + d, start, d: new Date(start).toISOString().slice(0, 10),
          entries: [{ id: '0025', sets: [{ w: 60, r: 12, done: true }] }] }
      })
    }))
    step()
    expect(reps().value).toBe(surface === 'phone' ? '12' : '8')
    toggle(); toggle()
    expect(reps().value).toBe(surface === 'phone' ? '12' : '8')
  })

  it.each([
    ['blank before ACK', null, 'pending', false, ''],
    ['blank after ACK', null, 'acked', false, ''],
    ['correction before the blank tick', null, 'reversed', false, ''],
    ['zero entered over a blank', null, 'pending', true, '0'],
    ['logged zero before ACK', 0, 'reversed', false, '0'],
    ['logged zero after ACK', 0, 'acked', false, '0'],
    ['logged reps before ACK', 7, 'reversed', false, '7'],
    ['logged reps after ACK', 7, 'acked', false, '7'],
  ])('keeps the reps draft on Undo after a Garmin Previous set correction: %s', (_, logged, order, repsEdited, draft) => {
    configure(true)
    const watch = new GarminWatch({ radio: { transmit() {} } })
    const beforeDone = garminSnapshot(buildSnapshot(state()))
    snapshotTo(watch)
    const shown = watch.entryAt(0).sets[0]
    expect(shown).toMatchObject({ sid: expect.any(String), hideR: true })
    const tick = watch.tickNext({ r: logged, hr: [120, 130] })
    expect(tick).toMatchObject({ sid: shown.sid, unit: 'kg', w: 60, r: logged ?? 0 })
    const original = watch.s.ob[0]
    if (order !== 'reversed') deliver(original)
    if (order === 'acked') snapshotTo(watch)
    watch.fix(0, 0, 65, watch.entryAt(0).sets[0].r, { repsEdited })
    if (order === 'acked') {
      watch.onPhone(beforeDone)
      expect(watch.entryAt(0).sets[0]).toMatchObject({ sid: shown.sid, done: true, w: 65, r: logged ?? 0 })
    }
    deliver(watch.s.ob.at(-1))
    if (order === 'reversed') deliver(original)
    expect(row()).toMatchObject({ sid: shown.sid, w: 65, r: logged ?? 0, done: true, hr: { avg: 120, max: 130 } })
    if (logged != null) expect(row().adpUnverified).not.toBe(true)
    snapshotTo(watch)
    toggle()
    expect(reps().value).toBe(draft)
    expect(row()).toMatchObject({ w: 65, r: draft === '' ? 8 : Number(draft), done: false })
    snapshotTo(watch)
    expect(watch.entryAt(0).sets[0].hideR === true).toBe(draft === '')
    expect(watch.setIndex(0)).toBe(0)
  })

  it.each([[null, ''], [7, '7']])('rates a non-ADP noProg set on Garmin without changing its confirmed reps: %s', (logged, draft) => {
    configure(false)
    act(() => useStore.getState().update(s => {
      s.active.entries[0].noProg = true
      ensureSetIds(s.active)
    }))
    const watch = new GarminWatch({ radio: { transmit() {} } })
    snapshotTo(watch)
    expect(watch.entryAt(0).sets[0].hideR).toBe(true)
    watch.tickNext({ r: logged, hr: [120, 130] })
    deliver(watch.s.ob[0])
    snapshotTo(watch)
    const rate = watch.fix(0, 0, 60, watch.entryAt(0).sets[0].r, { eff: ['rir', 0] })
    if (logged != null) expect(rate.r).toBe(logged)
    deliver(watch.s.ob[0])
    expect(row()).toMatchObject({ w: 60, r: logged ?? 0, done: true, rir: 0, hr: { avg: 120, max: 130 } })
    toggle()
    expect(reps().value).toBe(draft)
  })

  it('does not verify an inherited ADP rep count with a Garmin load-only correction', () => {
    configure(true)
    act(() => useStore.getState().update(s => { s.wc.hideSuggestedReps = false }))
    const watch = new GarminWatch({ radio: { transmit() {} } })
    snapshotTo(watch)
    watch.tick(0, 0, 60, null)
    deliver(watch.s.ob[0])
    expect(row()).toMatchObject({ done: true, r: 8, adpUnverified: true })
    snapshotTo(watch)
    watch.fix(0, 0, 65, watch.entryAt(0).sets[0].r, { repsEdited: false })
    deliver(watch.s.ob[0])
    expect(row()).toMatchObject({ w: 65, r: 8, done: true, adpUnverified: true })
  })

  it('undoes a blank watch completion on a new active row', () => {
    configure(true)
    const unbind = bindWatchAppActions({ ensureSet: (where, fields, opts) =>
      useStore.getState().update(s => ensureWatchSet(s, where, null, fields, null, opts)) })
    try {
      const ev = { id: 'watch-added', wid: 'w-watch', type: 'setDone', exId: '0025', sid: 'new-row',
        entryIdx: 0, setIdx: 2, unit: 'kg', w: 60, r: 0, blankR: true, at: Date.now() }
      act(() => applyEvents([ev], useStore.getState))
      expect(state().active.entries[0].sets[2]).toMatchObject({ sid: 'new-row', done: true, r: 0 })
      act(() => container.querySelector('[aria-label="Set 3 done"]').click())
      expect(container.querySelector('input[aria-label="Set 3: Reps"]').value).toBe('')
      expect(state().active.entries[0].sets[2]).toMatchObject({ sid: 'new-row', done: false, r: 8 })
    } finally { unbind() }
  })

  it('keeps a typed zero on its own limb when the other blank is undone', () => {
    configure(true)
    act(() => useStore.getState().update(s => {
      const e = s.active.entries[0]
      e.target.side = true
      e.sets[0].sides = { L: { r: 5, w: 60, done: false }, R: { r: 7, w: 60, done: false } }
    }))
    const fields = () => [...container.querySelectorAll('input[aria-label*="Reps"]')]
    act(() => {
      const left = fields()[0]
      Object.getOwnPropertyDescriptor(left.constructor.prototype, 'value').set.call(left, '0')
      left.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const click = side => act(() => container.querySelector(`[aria-label="Set 1 (${side}) done"]`).click())
    click('Left'); click('Right')
    expect(row()).toMatchObject({ r: 0, done: true })
    click('Right'); click('Left')
    expect(fields().slice(0, 2).map(x => x.value)).toEqual(['0', ''])
    expect(row().sides.R.r).toBe(7)
  })

  it.each([[false, 55, 9], [false, 60, 8], [true, 65, 9]])(
    'saves both limbs after an untouched Home widget Log (Hide %s, left %i kg, right %i reps)', (hide, leftKg, reps) => {
      const left = { w: leftKg, r: 0, done: true, at: 1000 }
      act(() => useStore.getState().update(s => {
        Object.assign(s.wc, { hideSuggestedReps: hide, hideSuggestedRepsWidgets: !hide })
        const e = s.active.entries[0]
        e.target.side = true
        Object.assign(e.sets[0], { sid: 'home-pair', w: Math.max(leftKg, 60), r: reps, repEntered: { L: true },
          sides: { L: left, R: { w: 60, r: reps, done: false } } })
      }))
      const { logger } = buildWidgetSnapshot(state())
      const [set] = logger.sets
      const weight = set.w.v[set.w.i]
      // WidgetLogger.press("log") with no local +/-: only unscoped rows send the displayed numbers.
      const event = { id: 'home-log', type: 'setDone', src: 'widget', wid: logger.wid, unit: logger.unit, sid: set.sid,
        exId: set.exId, entryIdx: set.entryIdx, setIdx: set.setIdx, at: Date.now(), ...(set.blankR ? { blankR: set.blankR } : {}),
        ...(set.r.sides ? { rSides: set.r.sides } : { w: weight, r: set.blankR ? 0 : set.r.v }) }
      act(() => applyWidgetEvents([event], useStore.getState))
      const sides = { L: left, R: { w: 60, r: hide ? 0 : reps, done: true } }
      expect(row()).toMatchObject({ sid: event.sid, done: true, sides })
      expect(set).toMatchObject({ sid: 'home-pair', r: { open: reps, sides: 'R' }, rLabel: 'Reps · R' })
      expect(weight).toBe(60)
      const toggleRight = () => act(() => container.querySelector('[aria-label="Set 1 (Right) done"]').click())
      toggleRight()
      expect(row().sides).toMatchObject({ L: left, R: { done: false, r: reps } })
      expect(row().repEntered?.R).toBe(hide ? undefined : true)
      toggleRight()
      act(() => finishWorkoutNow())
      expect(state().active).toBeNull()
      expect(state().workouts.at(-1).entries[0].sets[0]).toMatchObject({ sid: event.sid, done: true, sides })
    })

  it.each([true, false])('logs only the captured right limb after the phone reopens the left (mounted=%s)', mounted => {
    act(() => useStore.getState().update(s => {
      const e = s.active.entries[0]
      Object.assign(e.target, { side: true, inc: 2.5 })
      Object.assign(e.sets[0], { sid: 'late-pair', r: 9, sides: {
        L: { w: 55, r: 0, rir: 2, done: true }, R: { w: 60, r: 9, done: false },
      } })
    }))
    const { logger } = buildWidgetSnapshot(state())
    const [set] = logger.sets
    const event = { id: 'right-log', type: 'setDone', wid: logger.wid, unit: logger.unit, sid: set.sid,
      exId: set.exId, entryIdx: set.entryIdx, setIdx: set.setIdx, at: Date.now(),
      rSides: set.r.sides, w: set.w.v[set.w.i + 1], r: 0 }
    expect(event).toMatchObject({ sid: 'late-pair', rSides: 'R', w: 62.5 })
    vi.setSystemTime(event.at + 1000)
    act(() => container.querySelector('[aria-label="Set 1 (Left) done"]').click())
    act(() => container.querySelector('[aria-label="Set 1 (Left): Weight (kg): Increase"]').click())
    const left = { ...row().sides.L }
    expect(left).toMatchObject({ done: false, w: 57.5, r: 0, rir: 2 })
    if (!mounted) act(() => root.render(null))

    const deliver = () => act(() => { expect(applyWidgetEvents([event], useStore.getState)).toEqual([event.id]) })
    deliver()
    expect(row()).toMatchObject({ sid: event.sid, done: false, at: event.at, repEntered: { L: true, R: true },
      sides: { L: left, R: { w: 62.5, r: 0, done: true } } })
    // Another delivery after an undo must not tick R again.
    if (!mounted) act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
    act(() => container.querySelector('[aria-label="Set 1 (Right) done"]').click())
    if (!mounted) act(() => root.render(null))
    deliver()
    expect(row().sides).toMatchObject({ L: left, R: { done: false, w: 62.5, r: 0 } })
  })

  it('keeps the zero visible if phone hiding is turned off before undo', () => {
    configure(true)
    toggle()
    act(() => useStore.getState().update(s => { s.wc.hideSuggestedReps = false }))
    toggle()
    expect(row()).toMatchObject({ done: false, r: 0 })
    expect(reps().value).toBe('0')
  })

  it('honours a queued blank on deload and keeps its logged zero visible on undo', () => {
    configure(false)
    act(() => useStore.getState().update(s => {
      s.weekStart = 1
      s.deloadCycle = { extra: ['2026-10-12'] }
      s.routines = [{ id: 'r', ex: [{ id: '0025', prog: 'adp', sets: 3, reps: 8, weight: 60 }] }]
      s.active.entries = buildCombinedEntries(s, ['r']).entries
      ensureSetIds(s.active)
    }))
    expect(reps().value).toBe('8')
    const captured = { id: 'old-blank', wid: 'w-watch', type: 'setDone', exId: '0025', sid: row().sid,
      entryIdx: 0, setIdx: 0, unit: 'kg', w: 60, r: 0, blankR: true, at: Date.now() }
    act(() => applyEvents([captured], useStore.getState))
    expect(row()).toMatchObject({ done: true, r: 0, repEntered: { set: { beforeBlank: 8 } } })
    toggle()
    expect(row()).toMatchObject({ done: false, r: 0, repEntered: { set: true } })
    expect(reps().value).toBe('0')
  })

  it('keeps a zero explicitly re-entered over the completed blank', () => {
    configure(true)
    toggle()
    act(() => reps().dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: '0' })))
    toggle()
    expect(reps().value).toBe('0')
  })
})

describe('ADP per-limb completion times on the mounted workout', () => {
  const limb = () => ({ w: 20, r: 8, done: false })
  const pair = () => ({ w: 20, r: 16, done: false, sides: { L: limb(), R: limb() } })
  const load = sets => act(() => useStore.getState().update(s => {
    s.active.entries = [{
      id: '0190', target: { sets: sets.length, reps: 24, repsMin: 16, weight: 20, side: true },
      planned: { policy: 'adp', reps: 24, repsMin: 16, weight: 20 }, sets,
    }]
  }))
  const tick = (id, setIdx, side, at, extra = {}) => act(() => applyEvents([{
    id, type: 'setDone', wid: 'w-watch', exId: '0190', entryIdx: 0, setIdx, side, w: 20, r: 8, at, unit: 'kg', ...extra,
  }], useStore.getState))
  const rows = () => useStore.getState().S.active.entries[0].sets

  it('stamps a phone tick on its limb and clears it on undo', () => {
    load([pair()])
    const check = () => container.querySelector('[aria-label="Set 1 (Left) done"]')
    act(() => check().click())
    expect(rows()[0].sides.L).toMatchObject({ done: true })
    expect(typeof rows()[0].sides.L.at).toBe('number')
    act(() => check().click())
    expect(rows()[0].sides.L).not.toHaveProperty('at')
  })

  it('keeps each limb time and judges a correction against that limb', () => {
    load([pair()])
    tick('l30', 0, 'L', 30)
    tick('r10', 0, 'R', 10)
    expect(rows()[0].sides.L.at).toBe(30)
    expect(rows()[0].sides.R.at).toBe(10)
    tick('l20', 0, 'L', 20, { r: 7 })
    expect(rows()[0].sides.L).toMatchObject({ r: 8, at: 30 })
    tick('l40', 0, 'L', 40, { r: 7 })
    expect(rows()[0].sides.L).toMatchObject({ r: 7, at: 40 })
    tick('r15', 0, 'R', 15, { r: 9 })
    expect(rows()[0].sides.R).toMatchObject({ r: 9, at: 15 })
  })

  it('keeps a legacy shared row stamp for the limb a partner correction did not change', () => {
    load([pair()])
    act(() => useStore.getState().update(s => {
      const set = s.active.entries[0].sets[0]
      set.at = 20
      set.done = true
      set.sides.L.done = true
      set.sides.R.done = true
    }))
    tick('legacy-r', 0, 'R', 40, { r: 10 })
    expect(rows()[0].sides.R).toMatchObject({ r: 10, at: 40 })
    expect(rows()[0].at).toBe(20)
    tick('legacy-l', 0, 'L', 30, { r: 9 })
    expect(rows()[0].sides.L).toMatchObject({ r: 9, at: 30 })
    expect(rows()[0].r).toBe(19)
    tick('legacy-l-again', 0, 'L', 30, { r: 9 })
    expect(rows()[0].sides.L).toMatchObject({ r: 9, at: 30 })
    tick('legacy-l-old', 0, 'L', 10, { r: 7 })
    expect(rows()[0].sides.L).toMatchObject({ r: 9, at: 30 })
  })

  it('uses the later limb completion for the replacement anchor, in either arrival order', () => {
    for (const order of [['L', 'R'], ['R', 'L']]) {
      load([pair(), pair(), pair()])
      tick(`${order}-anchor-l`, 0, 'L', 1); tick(`${order}-anchor-r`, 0, 'R', 2)
      const A = { L: 30, R: 10 }, B = { L: 20, R: 25 }
      tick(`${order}-a1`, 1, order[0], A[order[0]])
      tick(`${order}-a2`, 1, order[1], A[order[1]])
      tick(`${order}-b1`, 2, order[0], B[order[0]])
      tick(`${order}-b2`, 2, order[1], B[order[1]])
      expect(rows()[0].adpAnchor).toBe(true)
      act(() => useStore.getState().update(s => {
        const r = s.active.entries[0].sets[0]
        r.sides.L.done = false
        r.sides.R.done = false
        r.done = false
      }))
      expect(rows()[2].adpAnchor).toBe(true)
    }
  })
})

describe('ADP watch and live edits through the mounted workout', () => {
  const configure = () => act(() => useStore.getState().update(s => {
    s.effort = 'rir'
    s.active.entries[0].planned = { policy: 'adp', reps: 8, repsMin: 6 }
  }))
  const row = () => useStore.getState().S.active.entries[0].sets[0]

  it('keeps a phone rating clear against an older wrist tick, but takes a newer rating', () => {
    configure()
    const send = (id, at, fields = {}) => act(() => applyEvents([{
      id, type: 'setDone', wid: 'w-watch', exId: '0025', sid: row().sid,
      entryIdx: 0, setIdx: 0, unit: 'kg', w: 60, r: 8, at, rir: 0, ...fields,
    }], useStore.getState))
    const clearAt = Date.now()
    send('initial', clearAt - 2000)
    act(() => container.querySelector('[aria-label="Set 1: RIR"]').click())
    const sheet = useUI.getState().sheets.at(-1)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const picker = createRoot(host)
    try {
      act(() => picker.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
      act(() => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Clear rating').click())
    } finally {
      act(() => picker.unmount())
      host.remove()
    }
    expect(row()).not.toHaveProperty('rir')
    send('older', clearAt - 1000, { hr: { avg: 120, max: 130 } })
    expect(row()).not.toHaveProperty('rir')
    expect(row().hr).toEqual({ avg: 120, max: 130 })
    send('newer', clearAt + 1000)
    expect(row()).toMatchObject({ rir: 0, done: true, at: clearAt + 1000 })
  })

  it('does not re-tick an explicitly unticked row from an older wrist tick', () => {
    configure()
    const now = Date.now()
    const send = (id, at) => act(() => applyEvents([{
      id, type: 'setDone', wid: 'w-watch', exId: '0025', sid: row().sid,
      entryIdx: 0, setIdx: 0, unit: 'kg', w: 60, r: 9, at,
    }], useStore.getState))
    send('initial', now - 2000)
    act(() => container.querySelector('[aria-label="Set 1 done"]').click())
    expect(row().done).toBe(false)
    send('older', now - 1000)
    expect(row().done).toBe(false)
    send('newer', now + 1000)
    expect(row()).toMatchObject({ done: true, at: now + 1000, r: 9 })
  })

  it('does not turn an unproven modern live zero adjustment into explicit evidence', () => {
    configure()
    const sid = row().sid
    expect(row().w).toBeGreaterThan(0)
    act(() => applyLiveEvents([{ id: 'unknown-zero-adjust', type: 'adjust', wid: 'w-watch', sid,
      exId: '0025', entryIdx: 0, setIdx: 0, field: 'w', value: 0, unit: 'kg' }], useStore.getState))
    expect(row().w).toBe(0)
    expect(row()).not.toHaveProperty('adpZero')
    act(() => applyLiveEvents([{ id: 'known-zero-adjust', type: 'adjust', wid: 'w-watch', sid,
      exId: '0025', entryIdx: 0, setIdx: 0, field: 'w', value: 0, unit: 'kg', zeroEntered: true }], useStore.getState))
    expect(row().adpZero).toBe(true)
  })

})

describe('ADP explicit zero in mounted watch replay', () => {
  it('accepts a proven zero, not a default zero, and clears it on a newer positive edit', () => {
    act(() => useStore.getState().update(s => {
      s.active.entries[0].planned = { policy: 'adp', reps: 8, repsMin: 6 }
    }))
    const row = () => useStore.getState().S.active.entries[0].sets[0]
    const send = (id, extra) => act(() => applyEvents([{ id, type: 'setDone', wid: 'w-watch', exId: '0025', entryIdx: 0, setIdx: 0, w: 0, r: 8, ...extra }], useStore.getState))
    send('default-z', {})
    expect(row()).not.toHaveProperty('adpZero')
    send('explicit-z', { zeroEntered: true })
    expect(row()).toMatchObject({ done: true, w: 0, adpZero: true })
    send('positive-z', { w: 5, unit: 'kg' })
    expect(row()).not.toHaveProperty('adpZero')
  })
})

describe('ADP load evidence in the mounted set list', () => {
  it('records typed zero, not blank, and does not mark a different policy', () => {
    act(() => useStore.getState().update(s => {
      s.active.entries[0].planned = { policy: 'adp', reps: 8, repsMin: 6 }
    }))
    const row = () => useStore.getState().S.active.entries[0].sets[0]
    const type = value => act(() => {
      const input = container.querySelector('input[aria-label^="Set 1: Weight"]')
      expect(input).toBeTruthy()
      Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    type('')
    expect(row()).not.toHaveProperty('adpZero')
    type('0')
    expect(row()).toMatchObject({ w: 0, adpZero: true })
    type('5')
    expect(row()).not.toHaveProperty('adpZero')
    act(() => useStore.getState().update(s => { s.active.entries[0].planned.policy = 'double' }))
    type('0')
    expect(row()).not.toHaveProperty('adpZero')
  })
})


describe('ADP intended zero through the real store', () => {
  const rows = () => useStore.getState().S.active.entries[0].sets
  const setup = () => act(() => useStore.getState().update(s => {
    s.active.adpBw = 80
    s.active.entries[0] = {
      id: '0841',
      target: { sets: 3, reps: 12, repsMin: 8, weight: 5, inc: 2.5 },
      planned: { policy: 'adp', reps: 12, repsMin: 8 },
      sets: [{ w: 5, r: 6, done: true, at: 1000 }, { w: 5, r: 12, done: false }, { w: 5, r: 12, done: false }],
    }
  }))
  const tick = (kind, extra) => {
    const event = { id: 'adp-' + kind, type: 'setDone', wid: 'w-watch', exId: '0841', entryIdx: 0, setIdx: 1, r: 12, at: Date.now(), ...extra }
    act(() => (kind === 'watch' ? applyEvents : applyWidgetEvents)([event], useStore.getState))
  }
  it.each(['watch', 'widget'])('does not turn an omitted native weight into factual zero (%s)', kind => {
    setup()
    expect(rows()[1]).toMatchObject({ w: 0, adpZero: true, done: false })
    tick(kind, {})
    expect(rows()[1].done).toBe(true)
    expect(rows()[1]).not.toHaveProperty('adpZero')
    expect(rows()[0].adpAnchor).toBe(true)
  })
  it('does not turn a current watch tick without proof into a factual zero', () => {
    setup()
    expect(rows()[1]).toMatchObject({ w: 0, adpZero: true, done: false })
    tick('watch', { w: 0, unit: 'kg' })
    expect(rows()[1]).toMatchObject({ w: 0, r: 12, done: true })
    expect(rows()[1]).not.toHaveProperty('adpZero')
  })
  it.each(['watch', 'widget'])('accepts a numeric zero matching the deliberate recommendation (%s)', kind => {
    setup()
    expect(rows()[1]).toMatchObject({ w: 0, adpZero: true, done: false })
    tick(kind, { w: 0, unit: 'kg', zeroEntered: true })
    expect(rows()[1]).toMatchObject({ w: 0, r: 12, done: true, adpZero: true })
  })
  it.each(['watch', 'widget'])('a missing-weight tick cannot replace an undone anchor (%s)', kind => {
    setup()
    tick(kind, {})
    act(() => useStore.getState().update(s => { s.active.entries[0].sets[0].done = false }))
    expect(rows().some(row => row.adpAnchor)).toBe(false)
    expect(rows()[2].w).toBe(5)
  })
  it.each(['watch', 'widget'])('a verified zero can replace an undone anchor (%s)', kind => {
    setup()
    tick(kind, { w: 0, unit: 'kg', zeroEntered: true })
    act(() => useStore.getState().update(s => { s.active.entries[0].sets[0].done = false }))
    expect(rows()[1]).toMatchObject({ done: true, w: 0, adpZero: true, adpAnchor: true })
  })
  it('a combined widget tick leaves both ADP limbs untouched', () => {
    setup()
    act(() => useStore.getState().update(s => {
      s.active.entries[0].sets[1] = { w: 0, r: 12, done: false, sides: {
        L: { w: 0, r: 6, done: true, adpZero: true },
        R: { w: 0, r: 6, done: false, adpZero: true },
      } }
    }))
    const before = structuredClone(rows()[1])
    tick('widget', {})
    expect(rows()[1].sides.L).toMatchObject({ w: 0, r: 6, done: true, adpZero: true })
    expect(rows()[1]).toEqual(before)
  })
  it('a newer native tick updates the numbers and retains the logged failure', () => {
    setup()
    act(() => useStore.getState().update(s => {
      Object.assign(s.active.entries[0].sets[0], { failure: true, at: 1000 })
    }))
    act(() => applyEvents([{ id: 'replace', type: 'setDone', wid: 'w-watch', exId: '0841', entryIdx: 0, setIdx: 0, w: 5, r: 8, at: 2000, unit: 'kg' }], useStore.getState))
    expect(rows()[0]).toMatchObject({ done: true, w: 5, r: 8, failure: true })
  })
})

describe('ADP watch facts with a missing number', () => {
  const rows = () => useStore.getState().S.active.entries[0].sets
  const setup = () => act(() => useStore.getState().update(s => {
    s.active.entries[0] = {
      id: '0841',
      target: { sets: 2, reps: 12, repsMin: 8, weight: 5, inc: 2.5 },
      planned: { policy: 'adp', reps: 12, repsMin: 8 },
      sets: [{ w: 5, r: 12, done: false }, { w: 5, r: 12, done: false }],
    }
  }))
  const tick = (id, extra) => act(() => applyEvents([{
    id, type: 'setDone', wid: 'w-watch', exId: '0841', entryIdx: 0, setIdx: 0, unit: 'kg', ...extra,
  }], useStore.getState))

  it('keeps the delayed row but does not make it an ADP anchor without the watch reps', () => {
    setup()
    tick('missing-reps', { w: 5, at: 1000 })
    expect(rows()[0]).toMatchObject({ done: true, w: 5, r: 12, adpUnverified: true })
    expect(rows()[0].adpAnchor).not.toBe(true)
    expect(rows()[1].w).toBe(5)
  })

  it('does not treat an omitted load on a positive plan as the planned weight', () => {
    setup()
    tick('missing-load', { r: 12, at: 1000 })
    expect(rows()[0]).toMatchObject({ done: true, w: 5, r: 12, adpUnverified: true })
    expect(rows()[0].adpAnchor).not.toBe(true)
  })

  it('undoes the anchor without letting the incomplete row take its place', () => {
    setup()
    tick('anchor', { w: 5, r: 12, at: 1000 })
    expect(rows()[0].adpAnchor).toBe(true)
    tick('missing-reps', { setIdx: 1, w: 5, at: 2000 })
    act(() => useStore.getState().update(s => { s.active.entries[0].sets[0].done = false }))
    expect(rows().some(row => row.adpAnchor)).toBe(false)
    expect(rows()[1]).toMatchObject({ done: true, adpUnverified: true })
  })

  it('lets a later complete watch log establish the fact', () => {
    setup()
    tick('missing-reps', { w: 5, at: 1000 })
    expect(rows()[0]).toMatchObject({ done: true, w: 5, adpUnverified: true })
    tick('complete', { w: 7.5, r: 10, at: 2000 })
    expect(rows()[0]).toMatchObject({ done: true, w: 7.5, r: 10 })
    expect(rows()[0]).not.toHaveProperty('adpUnverified')
    expect(rows()[0].adpAnchor).toBe(true)
  })

  it('keeps an incomplete fact unverified after a single manual edit, until an explicit retick', () => {
    setup()
    tick('missing-reps', { w: 5, at: 1000 })
    act(() => {
      const input = container.querySelector('input[aria-label^="Set 1: Weight"]')
      expect(input).toBeTruthy()
      Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, '7.5')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(rows()[0]).toMatchObject({ done: true, w: 7.5, adpUnverified: true })
    expect(rows()[0].adpAnchor).not.toBe(true)
    const click = () => act(() => {
      const check = container.querySelector('[aria-label="Set 1 done"]')
      expect(check).toBeTruthy()
      check.click()
    })
    click()
    expect(rows()[0].done).toBe(false)
    click()
    expect(rows()[0]).toMatchObject({ done: true, w: 7.5, adpAnchor: true })
    expect(rows()[0]).not.toHaveProperty('adpUnverified')
  })

  it('keeps the unverified fact in the saved history', () => {
    setup()
    tick('missing-reps', { w: 5, at: 1000 })
    tick('second', { setIdx: 1, w: 5, r: 12, at: 2000 })
    act(() => applyEvents([{ id: 'finish', type: 'finish', wid: 'w-watch', at: 3000 }], useStore.getState))
    const saved = useStore.getState().S.workouts.at(-1)
    expect(saved.entries[0].sets[0]).toMatchObject({ done: true, w: 5, adpUnverified: true })
  })

  it('marks only the limb the watch completed without a number', () => {
    act(() => useStore.getState().update(s => {
      s.active.entries[0] = {
        id: '0190',
        target: { sets: 1, reps: 16, repsMin: 12, weight: 20, inc: 2.5, side: true },
        planned: { policy: 'adp', reps: 16, repsMin: 12 },
        sets: [{ w: 20, r: 16, done: false, sides: { L: { w: 20, r: 8, done: false }, R: { w: 20, r: 8, done: false } } }],
      }
    }))
    tick('left', { exId: '0190', side: 'L', w: 20, r: 8, at: 1000 })
    tick('right-missing-reps', { exId: '0190', side: 'R', w: 20, at: 2000 })
    let row = rows()[0]
    expect(row.sides.L).toMatchObject({ done: true, w: 20, r: 8 })
    expect(row.sides.L).not.toHaveProperty('adpUnverified')
    expect(row.sides.R).toMatchObject({ done: true, w: 20, r: 8, adpUnverified: true })
    expect(row.adpAnchor).not.toBe(true)
    tick('right-complete', { exId: '0190', side: 'R', w: 20, r: 7, at: 3000 })
    row = rows()[0]
    expect(row.sides.R).toMatchObject({ done: true, w: 20, r: 7 })
    expect(row.sides.R).not.toHaveProperty('adpUnverified')
    expect(row.adpAnchor).toBe(true)
  })
})

describe('ADP mounted delayed unit and shape', () => {
  const row = () => useStore.getState().S.active.entries[0].sets[0]
  const setup = () => act(() => useStore.getState().update(s => {
    s.unit = 'lb'
    s.active.entries[0].planned = { policy: 'adp', reps: 8, repsMin: 6 }
  }))
  const send = extra => act(() => applyEvents([{ id: 'unit-test', type: 'setDone', wid: 'w-watch', exId: '0025', entryIdx: 0, setIdx: 0, w: 50, r: 8, ...extra }], useStore.getState))
  it('converts a delayed kg tick after the profile changed to lb', () => {
    setup()
    send({ unit: 'kg' })
    expect(row()).toMatchObject({ w: 110, r: 8, done: true })
    expect(row()).not.toHaveProperty('unit')
  })
  it('keeps a missing positive load unit conservative', () => {
    setup()
    const w = row().w
    send({})
    expect(row()).toMatchObject({ w, r: 8, done: true, adpUnverified: true })
  })
  it('never turns a limb tick into a whole ADP row', () => {
    setup()
    const before = structuredClone(row())
    send({ unit: 'kg', side: 'L' })
    expect(row()).toEqual(before)
  })
})


it('does not let a newer unitless watch correction replace verified mounted ADP facts', () => {
  act(() => useStore.getState().update(s => {
    s.active.entries[0].planned = { policy: 'adp', reps: 12, repsMin: 8 }
  }))
  const row = () => useStore.getState().S.active.entries[0].sets[0]
  const send = (id, fields) => act(() => applyEvents([{ id, type: 'setDone', wid: 'w-watch', exId: '0025', entryIdx: 0, setIdx: 0, ...fields }], useStore.getState))
  send('verified', { w: 50, r: 12, unit: 'kg', at: 1000, rir: 0 })
  const before = structuredClone(row())
  send('ambiguous', { w: 110, r: 6, at: 2000, rpe: 8 })
  expect(row()).toEqual(before)
  send('verified-new', { w: 55, r: 10, unit: 'kg', at: 3000, rpe: 8 })
  expect(row()).toMatchObject({ w: 55, r: 10, rpe: 8, done: true })
  expect(row()).not.toHaveProperty('rir')
})
