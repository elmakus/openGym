// @vitest-environment happy-dom
// Finishing a workout while a timed hold counts down. Discard has stopped the hold since GL!59;
// Finish stopped only the rest timer, so the hold bar (app-wide, App.jsx) went on counting over
// the summary and Home, chimed at zero, and its callback then wrote into a workout that was gone.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import App from './App.jsx'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { finishWorkoutNow, finishWorkoutSheet } from './sheets.jsx'
import { EXDB } from './lib/exercises-data.js'
import { PERSONAL_BUILD } from './lib/personal-build.ts'
import { discardedFor } from './lib/watch-sync.js'
import Workout from './views/Workout.jsx'
import { startWidgetLinks } from './lib/widget-links.js'
import { buildLiveActivity, drainLiveEvents, requestLiveFinish, _resetLiveActivity, _setLivePluginForTest } from './lib/live-activity.js'
import { startForgotten, noteLeftGym, checkForgotten, LEFT_NOTIFICATION_ID, ASK_ACTIONS, ASK_NOTIFICATION_ID, _resetForgottenPhone } from './lib/forgotten-phone.js'

const app = vi.hoisted(() => ({ addListener: vi.fn(), getLaunchUrl: vi.fn() }))
const disk = vi.hoisted(() => ({ files: new Map(), full: false }))
vi.mock('@capacitor/app', () => ({ App: app }))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'DATA' },
  Encoding: { UTF8: 'utf8' },
  Filesystem: {
    writeFile: async ({ path, data }) => {
      if (disk.full && path.startsWith('opengym-state.')) throw Error('disk full')
      disk.files.set(path, data)
    },
    rename: async ({ from, to }) => { disk.files.set(to, disk.files.get(from)); disk.files.delete(from) },
  },
}))
vi.mock('./lib/mobile.js', async importOriginal => ({ ...await importOriginal(), MOBILE: true, isAndroid: async () => true }))
vi.mock('./lib/api.js', async importOriginal => ({ ...await importOriginal(), api: vi.fn(async () => ({})) }))
vi.mock('./lib/sound.js', async importOriginal => ({ ...await importOriginal(), beep: vi.fn() }))

const clone = v => JSON.parse(JSON.stringify(v))
const S = () => useStore.getState().S
const mounted = []

// Mounted before the click's own act(): a render nested inside it lands only once it is over.
function tapInTopSheet(text) {
  const sheet = useUI.getState().sheets.at(-1)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  const target = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text)
  expect(target, text).toBeTruthy()
  act(() => { target.click() })
}

function install(sets) {
  const st = clone(DEF)
  st.active = {
    id: 'fin', d: '2026-09-28', start: Date.now() - 20 * 60000, routineId: null, name: 'Core', bw: null, cur: 0,
    entries: [{ id: EXDB[0].id, target: { mode: 'reps', sets: sets.length, reps: 5, weight: 40 }, sets }]
  }
  useStore.setState({ S: st, user: null, ready: true })
}

// Shaped like the row's own callback in views/Workout.jsx: it writes what was held into the set.
const holdInto = set => vi.fn(elapsed => useStore.getState().update(s => { s.active.entries[0].sets[set].sec = elapsed }))

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  localStorage.clear()
  disk.files.clear()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  useUI.setState({ sheets: [], timer: null, work: null })
})
afterEach(() => {
  mounted.splice(0).forEach(r => act(() => r.unmount()))
  document.body.innerHTML = ''
  useUI.getState().stopWork()
  _resetLiveActivity()
  _resetForgottenPhone()
  vi.useRealTimers()
})

const render = element => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(element))
  return host
}
const sheetText = () => {
  const sheet = useUI.getState().sheets.at(-1)
  return render(sheet.render(() => useUI.getState().closeSheet(sheet.id)))
}
const tapItem = (host, text) => act(() => { [...host.querySelectorAll('.menu-item')].find(el => el.textContent.includes(text)).click() })

function offlineLog(at) {
  install([{ sid: 'lift', w: 40, r: 5 }, { sid: 'later', w: 40, r: 5 }])
  useStore.getState().update(s => { s.active.entries[0].planned = { policy: 'adp' } }, false)
  return { id: 'native-log', type: 'setDone', wid: 'fin', exId: S().active.entries[0].id, sid: 'lift',
    entryIdx: 0, setIdx: 0, at, adp: { w: 42.5, r: 7, u: 'kg' } }
}

describe('finishing while a timed hold runs', () => {
  it('projects a running overtime hold for gym leave without moving the card countdown target', () => {
    install([{ sec: 5 }])
    useStore.getState().update(s => { s.timedSetOvertime = true }, false)
    useUI.getState().startWork(5, 'Plank', holdInto(0))
    const target = useUI.getState().work.endsAt
    vi.advanceTimersByTime(6000)
    const { work } = useUI.getState()
    expect(work.left).toBe(-1)
    const snapshot = () => buildLiveActivity(S(), null, { work: useUI.getState().work }).state
    expect(snapshot()).toMatchObject({ holdEndsAt: target, holdBusyUntil: target + 15 * 60000 })
    useUI.getState().stopWork()
    expect(snapshot()).not.toHaveProperty('holdBusyUntil')
  })

  it('stops the hold, which then never calls back into the finished workout', () => {
    install([{ w: 40, r: 5, done: true }])
    const held = holdInto(0)
    useUI.getState().startWork(45, 'Plank', held)

    act(() => finishWorkoutSheet(S().active.id, true))
    tapItem(sheetText(), 'Finish and save')

    expect(S().active).toBeNull()
    expect(S().workouts).toHaveLength(1)
    expect(useUI.getState().work).toBeNull()
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow()
    expect(held).not.toHaveBeenCalled()
  })

  it('stops it too when the hold is the set left unchecked and Finish early is confirmed', () => {
    install([{ w: 40, r: 5, done: true }, { w: 40, r: 5 }])
    const held = holdInto(1)
    useUI.getState().startWork(45, 'Plank', held)

    act(() => finishWorkoutSheet(S().active.id, true))
    tapItem(sheetText(), 'Finish and save')

    expect(S().active).toBeNull()
    expect(useUI.getState().work).toBeNull()
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow()
    expect(held).not.toHaveBeenCalled()
  })
})

// The header's Finish pill (v1.3.11): a sheet with Finish and save and Discard workout, the
// unchecked-sets warning as its subtitle, and no second question after Finish and save.
describe('the Finish sheet', () => {
  it('the bottom Finish button offers the manual choice before saving', async () => {
    install([{ w: 40, r: 5, done: true }])
    const drain = vi.fn(async () => ({ events: [] }))
    _setLivePluginForTest({ drain, ack: vi.fn() }, useStore.getState)
    const screen = render(<MemoryRouter><Workout /></MemoryRouter>)
    await act(async () => { await drainLiveEvents() })
    drain.mockClear()
    await act(async () => {
      [...screen.querySelectorAll('button')].find(b => b.textContent === 'Finish workout').click()
      await drainLiveEvents()
    })
    if (PERSONAL_BUILD) expect(drain).toHaveBeenCalled()
    expect(S().workouts).toEqual([])
    tapItem(sheetText(), 'Finish and save')
    expect(S().workouts[0].entries[0].sets[0]).toMatchObject({ w: 40, r: 5, done: true })
  })

  it.each([['fin', 1], ['old', 0]])('handles Android notification Finish for %s during an ordinary restore', async (wid, afterRestore) => {
    const listeners = new Set()
    const tapFinish = id => {
      const url = `opengym://start?do=finish&wid=${id}`
      for (const cb of listeners) cb({ url })
    }
    app.addListener.mockImplementation(async (name, cb) => {
      if (name === 'appUrlOpen') listeners.add(cb)
      return { remove: () => listeners.delete(cb) }
    })
    app.getLaunchUrl.mockResolvedValue(undefined) // Opened from the launcher, not this notification.
    const boot = useStore.getState().boot
    const hash = window.location.hash
    window.location.hash = '#/home'
    localStorage.setItem('gym_guest', '1')
    useStore.setState({ S: clone(DEF), ready: false, boot: vi.fn() })
    _setLivePluginForTest({ drain: async () => ({ events: [] }) }, useStore.getState)
    try {
      render(<App />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0); tapFinish(wid) })
      expect(useUI.getState().sheets).toHaveLength(0)
      await act(async () => { install([{ w: 40, r: 5, done: true }]) })
      if (afterRestore) await act(async () => { await vi.waitFor(() => expect(useUI.getState().sheets).toHaveLength(1)) })
      expect(useUI.getState().sheets).toHaveLength(afterRestore)
      if (afterRestore) act(() => useUI.getState().closeSheet(useUI.getState().sheets.at(-1).id))
      else expect(window.location.hash).toBe('#/home')

      await act(async () => { tapFinish('fin') })
      await act(async () => { await vi.waitFor(() => expect(useUI.getState().sheets).toHaveLength(1)) })
      expect(window.location.hash).toBe('#/workout')
    } finally {
      act(() => mounted.pop().unmount())
      useStore.setState({ boot })
      window.location.hash = hash
    }
  })

  it.each([['is already mounted', true], ['mounts after the link', false]])('Android Finish waits for the queued Log set when the screen %s', async (screen, retained) => {
    install([{ sid: 'lift', w: 40, r: 5, done: false }, { sid: 'next', w: 40, r: 5, done: false }])
    useStore.getState().update(s => { s.active.entries[0].planned = { policy: 'adp' } }, false)
    const A = S().active
    const at = Date.now() - 1000
    const events = [{ id: 'native-log', type: 'setDone', wid: A.id, exId: A.entries[0].id, entryIdx: 0, setIdx: 0, sid: 'lift', at, adp: { w: 42.5, r: 7, u: 'kg' } }]
    const read = Promise.withResolvers()
    const started = Promise.withResolvers()
    const ack = vi.fn(async () => { events.length = 0 })
    const drain = vi.fn()
      .mockImplementationOnce(() => { started.resolve(); return read.promise })
      .mockImplementation(async () => ({ events: [...events] }))
    _setLivePluginForTest({ drain, ack }, useStore.getState)
    const mountWorkout = () => render(<MemoryRouter><Workout /></MemoryRouter>)
    if (retained) mountWorkout()
    const inFlight = drainLiveEvents()
    await started.promise

    const url = 'opengym://start?do=finish&wid=fin'
    let onUrl
    app.addListener.mockImplementation(async (_name, cb) => { onUrl = cb; if (retained) cb({ url }); return { remove: vi.fn() } })
    app.getLaunchUrl.mockResolvedValue({ url })
    const navToWorkout = vi.fn()
    let stop
    await act(async () => { stop = await startWidgetLinks({ useStore, navToWorkout, finishSheet: requestLiveFinish }) })
    if (!retained) mountWorkout()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(navToWorkout).toHaveBeenCalledOnce()

    // The earlier read missed Log set; the request must cause a further read.
    await act(async () => { read.resolve({ events: [] }); await inFlight; await drainLiveEvents() })
    expect(ack).toHaveBeenCalledExactlyOnceWith({ ids: ['native-log'] })
    expect(useUI.getState().sheets).toHaveLength(1)
    expect(S().active.entries[0].sets[0]).toMatchObject({ w: 42.5, r: 7, done: true, at })
    act(() => useUI.getState().closeSheet(useUI.getState().sheets.at(-1).id))
    await act(async () => { onUrl({ url }); await drainLiveEvents() })
    expect(useUI.getState().sheets).toHaveLength(1)
    tapItem(sheetText(), 'Finish and save')
    expect(S().workouts[0].entries[0].sets[0]).toMatchObject({ w: 42.5, r: 7, done: true, at })
    stop()
  })

  it.each([['before', -1000, false], ['after', 1000, true]])('a delayed non-ADP Log from %s the leave uses the original time on its first write', async (_, offset, obsolete) => {
    install([{ sid: 'lift', w: 40, r: 5 }, { sid: 'next', w: 40, r: 5 }])
    useStore.getState().update(s => {
      s.restSec = 0
      s.active.entries[0].target.restOff = true
    }, false)
    const leftAt = Date.now() - 2000
    const at = leftAt + offset
    const event = { id: 'native-log', type: 'setDone', wid: 'fin', exId: S().active.entries[0].id,
      entryIdx: 0, setIdx: 0, sid: 'lift', at }
    const events = [event]
    const remove = vi.fn(async () => {})
    const stop = startForgotten({
      useStore, useUI, gymOn: () => true, openPrompt: () => ({}),
      readLeft: async () => null,
      notifications: {
        cancel: async () => {}, removeDeliveredNotificationsById: async () => {},
        removeDeliveredNotifications: remove, addListener: async () => ({ remove: () => {} }),
      },
    })
    try {
      await act(async () => { noteLeftGym(leftAt, '', 'fin'); await vi.advanceTimersByTimeAsync(0) })
      expect(checkForgotten().state).toBe('left')
      _setLivePluginForTest({
        drain: async () => ({ events: [...events] }),
        ack: async () => { events.length = 0 },
      }, useStore.getState)
      render(<MemoryRouter><Workout /></MemoryRouter>)
      await act(async () => { await drainLiveEvents(); await vi.advanceTimersByTimeAsync(0) })
      expect(S().active.entries[0].sets[0]).toMatchObject({ done: true, at })
      expect(checkForgotten().state).toBe(obsolete ? 'active' : 'left')
      if (obsolete) expect(remove).toHaveBeenCalledExactlyOnceWith({ notifications: [{ id: LEFT_NOTIFICATION_ID, tag: String(leftAt) }] })
      else expect(remove).not.toHaveBeenCalled()
    } finally { stop() }
  })

  it('does not ACK or show Android Finish after a failed local save; the retry saves the native facts once', async () => {
    const at = Date.now() - 1000
    const event = offlineLog(at)
    await useStore.getState().saveNow()
    const localRow = () => JSON.parse(disk.files.get('opengym-state.json')).active.entries[0].sets[0]
    const write = localStorage.setItem.bind(localStorage)
    const webWrite = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'gym_state_v1') throw new DOMException('quota', 'QuotaExceededError')
      return write(key, value)
    })
    disk.full = true
    const events = [event]
    let savedAtAck
    const ack = vi.fn(async () => { savedAtAck = localRow(); events.length = 0 })
    const drain = vi.fn(async () => ({ events: [...events] }))
    _setLivePluginForTest({ drain, ack }, useStore.getState)
    requestLiveFinish('fin')
    try {
      render(<MemoryRouter><Workout /></MemoryRouter>)
      await act(async () => { await drainLiveEvents() })
      const row = S().active.entries[0].sets[0]
      expect(row).toMatchObject({ w: 42.5, r: 7, at, done: true })
      expect(drain).toHaveBeenCalledOnce()
      expect(ack).not.toHaveBeenCalled()
      expect(localRow().done).toBeFalsy()
      expect(JSON.parse(localStorage.getItem('gym_state_v1')).active.entries[0].sets[0].done).toBeFalsy()
      expect(JSON.parse(localStorage.getItem('gym_live_applied') || '[]')).not.toContain('native-log')
      expect(useUI.getState().sheets).toHaveLength(0)

      disk.full = false
      await act(async () => { await drainLiveEvents() })
      expect(ack).toHaveBeenCalledExactlyOnceWith({ ids: [event.id] })
      expect(S().active.entries[0].sets[0]).toBe(row)
      expect(savedAtAck).toMatchObject({ w: 42.5, r: 7, at, done: true })
      expect(useUI.getState().sheets).toHaveLength(1)
    } finally { disk.full = false; webWrite.mockRestore() }
  })

  it.each([
    ['idle', 'log'], ['idle', 'pause'], ['idle', 'none'], ['gym leave', 'log'], ['gym leave', 'none'],
  ])('rechecks Android %s Finish after a deferred workout drains: %s', async (source, kind) => {
    const now = Date.now()
    const event = offlineLog(now - 1000)
    useStore.getState().update(s => { s.active.start = now - 46 * 60000 }, false)
    const events = kind === 'log' ? [event] : kind === 'pause' ? [{ id: 'pause', wid: 'fin', type: 'pause', on: true }] : []
    const ack = vi.fn(async () => { events.length = 0 })
    _setLivePluginForTest({ drain: async () => ({ events: [...events] }), ack }, useStore.getState)
    let notificationAction
    const openWorkout = vi.fn()
    const stop = startForgotten({
      useStore, useUI, openWorkout, finish: finishWorkoutSheet, openPrompt: () => ({}),
      gymOn: () => true,
      readLeft: async () => source === 'gym leave' ? { at: now - 2000, wid: 'fin', answer: 'finish' } : null,
      notifications: {
        cancel: async () => {}, removeDeliveredNotificationsById: async () => {}, removeDeliveredNotifications: async () => {},
        addListener: async (_name, fn) => { notificationAction = fn },
      },
    })
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      if (source === 'idle') await act(async () => {
        notificationAction({ actionId: 'finish', notification: { id: ASK_NOTIFICATION_ID, actionTypeId: ASK_ACTIONS,
          extra: { forgotten: 'fin', askAt: now - 60000 } } })
      })
      expect(useUI.getState().sheets).toHaveLength(0)
      expect(openWorkout).toHaveBeenCalledOnce()
      render(<MemoryRouter><Workout /></MemoryRouter>)
      await act(async () => { await drainLiveEvents() })

      if (kind === 'log') expect(S().active.entries[0].sets[0]).toMatchObject({ w: 42.5, r: 7, at: event.at, done: true })
      if (kind === 'pause') expect(S().active.pausedAt).toBeGreaterThan(0)
      if (kind === 'none') expect(sheetText().textContent).toContain('Nothing logged yet')
      else expect(useUI.getState().sheets).toHaveLength(0)
    } finally { stop() }
  })

  it('all sets done: opens a choice and only saves once, keeping the native result and summary', async () => {
    install([{ w: 40, r: 5, done: true }])
    const id = S().active.entries[0].id
    act(() => finishWorkoutSheet(S().active.id, true))
    const host = sheetText()
    expect(host.querySelector('h3').textContent).toBe('Finish workout?')
    expect([...host.querySelectorAll('.menu-item .tt')].map(e => e.textContent)).toEqual(['Finish and save', 'Discard workout'])
    expect(host.querySelector('.menu-item.danger').textContent).toContain('Discard workout')
    expect(S().workouts).toEqual([])
    tapItem(host, 'Finish and save')
    tapItem(host, 'Finish and save')
    expect(S().active).toBeNull()
    expect(S().workouts).toHaveLength(1)
    expect(S().workouts[0]).toMatchObject({ id: 'fin', prs: [id], entries: [{ id, sets: [{ w: 40, r: 5, done: true }] }] })
    expect(S().exWeights[id]).toMatchObject({ w: 40 })
    let summary
    await act(async () => { summary = sheetText() })
    expect(summary.textContent).toContain('Workout complete!')
    expect(summary.textContent).toContain('Today: 40 kg × 5')
  })

  it('keeps the early-finish warning and preserves work and timers until discard is confirmed', () => {
    install([{ w: 40, r: 5, done: true }, { w: 40, r: 5 }, { w: 40, r: 5 }])
    useUI.getState().startRest(90, 0)
    useUI.getState().startWork(45, 'Plank', holdInto(1))
    const { timer, work } = useUI.getState()
    act(() => finishWorkoutSheet(S().active.id, true))
    const host = sheetText()
    expect(host.querySelector('h3').textContent).toBe('Finish early?')
    expect(host.textContent).toContain('2 sets still unchecked. Finish the workout now?')
    tapItem(host, 'Discard workout')
    tapInTopSheet('Cancel')
    expect(discardedFor()).not.toContain('fin')
    expect(S().active.entries[0].sets[0].done).toBe(true)
    expect(useUI.getState().timer).toBe(timer)
    expect(useUI.getState().work).toBe(work)
    act(() => finishWorkoutSheet(S().active.id, true))
    tapItem(sheetText(), 'Discard workout')
    tapInTopSheet('Discard')
    expect(S().active).toBeNull()
    expect(S().workouts).toEqual([])
    expect(S().exWeights).toEqual({})
    expect(discardedFor()).toContain('fin')
    expect(useUI.getState().timer).toBeNull()
    expect(useUI.getState().work).toBeNull()
  })

  it('nothing checked: offers only Continue and Discard', () => {
    install([{ w: 40, r: 5 }])
    act(() => finishWorkoutSheet(S().active.id, true))
    const host = sheetText()
    expect(host.querySelector('h3').textContent).toBe('Nothing logged yet')
    expect([...host.querySelectorAll('.menu-item .tt')].map(e => e.textContent)).toEqual(['Continue workout', 'Discard workout'])
    tapItem(host, 'Continue workout')
    expect(S().active.id).toBe('fin')
    expect(S().workouts).toEqual([])
  })

  it('a delayed save or discard confirmation cannot end a different workout', () => {
    install([{ w: 40, r: 5, done: true }])
    act(() => finishWorkoutSheet(S().active.id, true))
    const host = sheetText()
    tapItem(host, 'Discard workout')
    useStore.getState().update(s => { s.active.id = 'replacement' })
    tapInTopSheet('Discard')
    tapItem(host, 'Finish and save')
    expect(S().active.id).toBe('replacement')
    expect(S().workouts).toEqual([])
  })

  it.each([
    ['warmup', { warmup: true, w: 15, r: 5, done: true }],
    ['hold', { sec: 30, done: true }],
    ['distance', { m: 25, done: true }],
    ['one side', { done: false, sides: { L: { w: 15, r: 5, done: true }, R: { w: 15, r: 0, done: false } } }],
  ])('saves %s as actual work without changing its logged values', (_kind, actual) => {
    install([{ ...actual }, { w: 40, r: 5, done: false }])
    act(() => finishWorkoutSheet(S().active.id, true))
    tapItem(sheetText(), 'Finish and save')
    expect(S().workouts[0].entries[0].sets).toEqual([actual, { w: 40, r: 5, done: false }])
  })

  it('a direct Finish with planned rows only follows the build policy', () => {
    install([{ w: 40, r: 5, done: false }])
    useUI.getState().startWork(45, 'Plank', holdInto(0))
    act(() => finishWorkoutNow())
    if (PERSONAL_BUILD) {
      expect(S().active.id).toBe('fin')
      expect(S().workouts).toEqual([])
      expect(useUI.getState().work).not.toBeNull()
    } else {
      expect(S().active).toBeNull()
      expect(S().workouts).toHaveLength(1)
      expect(useUI.getState().work).toBeNull()
    }
  })
})
