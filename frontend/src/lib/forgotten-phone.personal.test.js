// @vitest-environment happy-dom
// The phone's side of Forgotten workouts: reminders, Keep going and finish choices.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ln = vi.hoisted(() => ({ scheduled: [], pending: [], delivered: [], cancelled: 0, listeners: {}, granted: true, types: null, android: false }))
vi.mock('./mobile.js', () => ({ MOBILE: true, isAndroid: async () => ln.android }))
const fakeNotifications = {
    checkPermissions: async () => ({ display: ln.granted ? 'granted' : 'denied' }),
    schedule: async ({ notifications }) => { ln.scheduled.push(...notifications); ln.pending = [...notifications] },
    cancel: async () => { ln.cancelled++; ln.pending = [] },
    removeDeliveredNotificationsById: async ({ ids }) => { ln.delivered = ln.delivered.filter(n => !ids.includes(n.id)) },
    removeDeliveredNotifications: async ({ notifications }) => {
      ln.delivered = ln.delivered.filter(n => !notifications.some(x => n.id === x.id && n.tag === x.tag))
    },
    registerActionTypes: async ({ types }) => { ln.types = types },
    addListener: async (name, fn) => { ln.listeners[name] = fn; return { remove () {} } },
}

import { startForgotten, checkForgotten, noteLeftGym, _resetForgottenPhone, forgottenCopy, LEFT_NOTIFICATION_ID } from './forgotten-phone.js'
import { readForgottenState, writeForgottenPrefs, FORGOTTEN_STATE_KEY } from './forgotten-workout.js'

const MIN = 60000
const T0 = Date.UTC(2026, 10, 7, 17, 0)
const last = T0 + 11 * MIN
const flush = () => new Promise(r => setTimeout(r, 0))

function makeStores (active) {
  let S = { restSec: 90, active }
  const subs = new Set()
  const useStore = {
    getState: () => ({ S, tourSandbox: false }),
    subscribe: fn => { subs.add(fn); return () => subs.delete(fn) },
    set (next) { const prev = { S }; S = next; for (const f of subs) f({ S }, prev) },
  }
  let ui = { timer: null, work: null }
  const uiSubs = new Set()
  const useUI = {
    getState: () => ui,
    subscribe: fn => { uiSubs.add(fn); return () => uiSubs.delete(fn) },
    setState (patch) { const prev = ui; ui = { ...ui, ...patch }; for (const f of uiSubs) f(ui, prev) },
  }
  return { useStore, useUI }
}
const workout = () => ({ id: 'w1', start: T0, entries: [{ id: 'bench', target: { restSec: 120 }, sets: [
  { w: 60, r: 8, done: true, at: T0 + 5 * MIN }, { w: 60, r: 8, done: true, at: last }, { w: 60, r: 8 },
] }] })

let stop = () => {}
beforeEach(() => { localStorage.clear(); ln.scheduled = []; ln.pending = []; ln.delivered = []; ln.cancelled = 0; ln.listeners = {}; ln.granted = true; ln.android = false; vi.useFakeTimers({ toFake: ['Date'] }) })
afterEach(async () => {
  stop()
  // Wait for the stopped test's queued native promises before the next fake notification store.
  await _resetForgottenPhone()
  _resetForgottenPhone()
  vi.useRealTimers()
})

function start (A = workout()) {
  const st = makeStores(A)
  const calls = { finish: [], prompts: [], closed: 0, discard: 0, used: [] }
  stop = startForgotten({
    ...st,
    finish: wid => { calls.finish.push(wid) },
    discard: () => { calls.discard++ },
    openPrompt: p => { calls.prompts.push(p); return { close: () => { calls.closed++ } } },
    gymOn: () => true,
    noteUse: (wid, at) => calls.used.push([wid, at]),
    readLeft: async () => null,
    onLeft: () => () => {},
    notifications: fakeNotifications,
  })
  return { st, calls }
}

describe('forgotten workouts on the phone', () => {
  it('plans the notification for when the question is due, with its buttons', async () => {
    vi.setSystemTime(last + MIN)
    start()
    await vi.waitFor(() => expect(ln.scheduled).toHaveLength(1))
    expect(ln.scheduled[0].schedule.at.getTime()).toBe(last + 45 * MIN)
    expect(ln.scheduled[0].actionTypeId).toBe('og-forgotten')
    expect(ln.types.map(x => x.id)).toEqual(['og-forgotten', 'og-left'])
    // Android 14 without "Alarms & reminders": inexact, so the plugin opens no settings screen (QA66).
    expect(ln.scheduled[0].isExactNotification).toBe(false)
  })

  it('a cancel delayed between workouts leaves the new workout’s notification in place', async () => {
    vi.setSystemTime(last + MIN)
    const { st } = start()
    await vi.waitFor(() => expect(ln.pending.at(-1)?.extra.forgotten).toBe('w1'))
    const cancel = fakeNotifications.cancel
    let release = null
    fakeNotifications.cancel = () => new Promise(r => { release = r })
    try {
      st.useStore.set({ ...st.useStore.getState().S, active: null })   // its plan waits on the cancel
      await vi.waitFor(() => expect(release).not.toBeNull())
      fakeNotifications.cancel = cancel
      st.useStore.set({ ...st.useStore.getState().S, active: { ...workout(), id: 'w2' } })
      // Plans run one at a time, in order: the newer one waits for the older, then has the last word.
      for (let i = 0; i < 10; i++) await flush()
      expect(ln.pending.at(-1)?.extra.forgotten).toBe('w1')
      release()
      await vi.waitFor(() => expect(ln.pending.at(-1)?.extra.forgotten).toBe('w2'))
      for (let i = 0; i < 10; i++) await flush()
      expect(ln.pending.at(-1)?.extra.forgotten).toBe('w2')
    } finally { fakeNotifications.cancel = cancel }
  })

  it('a long hold pushes the notification past its end; when over, it counts from the last set', async () => {
    vi.setSystemTime(last + 40 * MIN)
    const { st } = start()
    const pendingAt = () => ln.pending.at(-1)?.schedule.at.getTime()
    await vi.waitFor(() => expect(pendingAt()).toBe(last + 45 * MIN))
    const endsAt = last + 55 * MIN   // a 15-minute hold, 40 minutes after the last set
    st.useUI.setState({ work: { left: 900, total: 900, endsAt } })
    await vi.waitFor(() => expect(pendingAt()).toBe(endsAt + 45 * MIN))
    // Its every tick changes nothing.
    const n = ln.scheduled.length
    st.useUI.setState({ work: { left: 899, total: 900, endsAt } })
    await flush()
    expect(ln.scheduled.length).toBe(n)
    st.useUI.setState({ work: null })
    await vi.waitFor(() => expect(pendingAt()).toBe(last + 45 * MIN))
  })

  it('a hold past its end (overtime) suppresses the notification', async () => {
    vi.setSystemTime(last + 40 * MIN)
    const { st } = start()
    await vi.waitFor(() => expect(ln.pending).toHaveLength(1))
    st.useUI.setState({ work: { left: -60, total: 60, endsAt: last + 39 * MIN, overtime: true } })
    await vi.waitFor(() => expect(ln.pending).toEqual([]))
  })

  it('an older schedule finishing late does not replace the newer notification', async () => {
    vi.setSystemTime(last + MIN)
    const real = fakeNotifications.schedule
    let release
    const gate = new Promise(r => { release = r })
    let first = true
    fakeNotifications.schedule = async o => { if (first) { first = false; await gate } return real(o) }
    try {
      const { st } = start()
      await vi.waitFor(() => expect(first).toBe(false))
      const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + 5 * MIN }
      st.useStore.set({ ...st.useStore.getState().S, active: A })
      release()
      await vi.waitFor(() => expect(ln.pending.at(-1)?.schedule.at.getTime()).toBe(last + 50 * MIN))
      for (let i = 0; i < 10; i++) await flush()
      expect(ln.pending.at(-1)?.schedule.at.getTime()).toBe(last + 50 * MIN)
    } finally { fakeNotifications.schedule = real }
  })

  // Both plans use the one notification id: an older plan that schedules last would put back its earlier time.
  it('an older plan that waits on the permission check is followed by the newer one, which stays', async () => {
    vi.setSystemTime(last + MIN)
    const real = fakeNotifications.checkPermissions
    let release
    const gate = new Promise(r => { release = r })
    let first = true
    fakeNotifications.checkPermissions = async () => { if (first) { first = false; await gate } return real() }
    try {
      const { st } = start()
      await vi.waitFor(() => expect(first).toBe(false))
      const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + 5 * MIN }
      st.useStore.set({ ...st.useStore.getState().S, active: A })
      release()
      // In order: the older time first, then the newer one replaces it (one id, so one is pending).
      await vi.waitFor(() => expect(ln.scheduled).toHaveLength(2))
      for (let i = 0; i < 10; i++) await flush()
      expect(ln.scheduled.map(n => n.schedule.at.getTime())).toEqual([last + 45 * MIN, last + 50 * MIN])
      expect(ln.pending.map(n => n.schedule.at.getTime())).toEqual([last + 50 * MIN])
    } finally { fakeNotifications.checkPermissions = real }
  })

  it('retries a failed schedule on the next look', async () => {
    vi.setSystemTime(last + MIN)
    const real = fakeNotifications.schedule
    try {
      const { st } = start()
      await vi.waitFor(() => expect(ln.pending).toHaveLength(1))
      fakeNotifications.schedule = async () => { throw new Error('refused') }
      const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + 5 * MIN }
      st.useStore.set({ ...st.useStore.getState().S, active: A })
      await vi.waitFor(() => expect(ln.pending).toEqual([]))
      fakeNotifications.schedule = real
      checkForgotten()
      await vi.waitFor(() => expect(ln.pending.at(-1)?.schedule.at.getTime()).toBe(last + 50 * MIN))
    } finally { fakeNotifications.schedule = real }
  })

  it('a workout nobody was asked about stays running even without notification permission', async () => {
    vi.setSystemTime(last + MIN)
    ln.granted = false
    const { calls, st } = start()
    await vi.waitFor(() => expect(ln.cancelled).toBe(1))
    expect(ln.pending).toEqual([])
    vi.setSystemTime(last + 3 * 3600e3)
    checkForgotten()
    expect(st.useStore.getState().S.active).toEqual(workout())
    expect(calls.finish).toEqual([])
    expect(calls.discard).toBe(0)
  })

  it('an unanswered on-screen reminder leaves the workout running and Finish opens its choice', () => {
    vi.setSystemTime(last + 45 * MIN)
    ln.granted = false
    const { calls, st } = start()
    expect(calls.prompts.at(-1).state).toBe('ask')
    vi.setSystemTime(last + 3 * 3600e3)
    checkForgotten()
    expect(calls.finish).toEqual([])
    expect(calls.discard).toBe(0)
    expect(st.useStore.getState().S.active).toEqual(workout())
    calls.prompts[0].onFinish()
    expect(calls.finish).toEqual(['w1'])
    expect(st.useStore.getState().S.active).toEqual(workout())
    expect(calls.closed).toBeGreaterThan(0)
  })

  it('a phone woken long after the notification keeps the workout and asks on screen', () => {
    vi.setSystemTime(last + MIN)
    localStorage.setItem(FORGOTTEN_STATE_KEY, JSON.stringify({ wid: 'w1', notifyAt: last + 45 * MIN }))
    const { calls, st } = start()
    vi.setSystemTime(last + 3 * 3600e3)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(calls.finish).toEqual([])
    expect(st.useStore.getState().S.active).toEqual(workout())
    expect(calls.prompts.at(-1).state).toBe('ask')
  })

  it('Keep going: the card goes, idle counts from then, the watches hear the phone was used', () => {
    vi.setSystemTime(last + 46 * MIN)
    ln.granted = false
    const { calls } = start()
    expect(calls.prompts).toHaveLength(1)
    calls.prompts[0].onKeep()
    expect(calls.used).toEqual([['w1', last + 46 * MIN]])
    expect(readForgottenState('w1').snoozeAt).toBe(last + 46 * MIN)
    vi.setSystemTime(last + 60 * MIN)
    expect(checkForgotten().state).toBe('active')
    expect(calls.finish).toEqual([])
  })

  it('a gym leave is reminder-only; the notification’s Finish opens its choice', () => {
    vi.setSystemTime(last + 3 * MIN)
    const { calls, st } = start()
    noteLeftGym(last + 2 * MIN, '', 'w1')
    expect(calls.prompts.at(-1).state).toBe('left')
    vi.setSystemTime(last + 3 * 3600e3)
    expect(checkForgotten().state).toBe('left')
    expect(calls.finish).toEqual([])
    expect(calls.discard).toBe(0)
    noteLeftGym(last + 2 * MIN, 'finish', 'w1')
    expect(calls.finish).toEqual(['w1'])
    expect(st.useStore.getState().S.active).toEqual(workout())
  })

  it('a leave from before the workout or before Keep going is old news', () => {
    vi.setSystemTime(last + 3 * MIN)
    const { calls } = start()
    noteLeftGym(T0 - MIN, '', 'w1')
    expect(calls.prompts).toHaveLength(0)
  })

  it('with the gym switch off a leave changes nothing', () => {
    writeForgottenPrefs({ leaveGym: false })
    vi.setSystemTime(last + 3 * MIN)
    const { calls } = start()
    noteLeftGym(last + 2 * MIN, '', 'w1')
    expect(calls.prompts).toHaveLength(0)
  })

  it.each(['another set', 'workout pause', 'rest', 'hold'])('a gym leave cannot open Finish over %s', cause => {
    vi.setSystemTime(last + 4 * MIN)
    const { calls, st } = start()
    const A = workout()
    if (cause === 'another set') A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + 3 * MIN }
    if (cause === 'workout pause') A.pausedAt = last + 3 * MIN
    st.useStore.set({ active: A })
    if (cause === 'rest') st.useUI.setState({ timer: { endsAt: last + 5 * MIN } })
    if (cause === 'hold') st.useUI.setState({ work: { endsAt: last + 5 * MIN } })
    noteLeftGym(last + 2 * MIN, 'finish', 'w1')
    expect(calls.finish).toEqual([])
    expect(readForgottenState('w1').snoozeAt).toBe(0)
  })

  it.each(['timer', 'work'])('retains a valid gym leave while %s is counting, then reminds', key => {
    vi.setSystemTime(last + 4 * MIN)
    const { calls, st } = start()
    const at = last + 3 * MIN
    st.useUI.setState({ [key]: { endsAt: last + 5 * MIN } })
    noteLeftGym(at, '', 'w1')
    expect(readForgottenState('w1').leftAt).toBe(at)
    expect(calls.prompts).toHaveLength(0)
    expect(calls.finish).toEqual([])
    vi.setSystemTime(last + 6 * MIN)
    st.useUI.setState({ [key]: null })
    expect(calls.prompts.at(-1).state).toBe('left')
    expect(calls.finish).toEqual([])
  })

  it('a set logged moves the question and takes the card away', () => {
    vi.setSystemTime(last + 46 * MIN)
    ln.granted = false
    const { st, calls } = start()
    expect(calls.prompts).toHaveLength(1)
    const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + 46 * MIN }
    st.useStore.set({ ...st.useStore.getState().S, active: A })
    expect(calls.closed).toBeGreaterThan(0)
    expect(checkForgotten().state).toBe('active')
  })

  it('notification buttons answer only the current question for their workout', async () => {
    vi.setSystemTime(last + 46 * MIN)
    const { calls, st } = start()
    await vi.waitFor(() => expect(ln.listeners.localNotificationActionPerformed).toBeTruthy())
    const tap = ln.listeners.localNotificationActionPerformed
    vi.setSystemTime(last + 46 * MIN)
    tap({ actionId: 'finish', notification: { id: 3000 } })
    expect(calls.finish).toEqual([])
    const notification = { id: 3100, extra: { forgotten: 'w1', askAt: last + 45 * MIN } }
    tap({ actionId: 'tap', notification })
    expect(calls.finish).toEqual([])
    await tap({ actionId: 'keep', notification })
    expect(readForgottenState('w1').snoozeAt).toBe(last + 46 * MIN)
    await tap({ actionId: 'finish', notification })
    expect(calls.finish).toEqual([])
    vi.setSystemTime(last + 91 * MIN)
    await tap({ actionId: 'finish', notification: { ...notification, extra: { ...notification.extra, askAt: last + 91 * MIN } } })
    expect(calls.finish).toEqual(['w1'])
    const next = { ...workout(), id: 'w2' }
    st.useStore.set({ ...st.useStore.getState().S, active: next })
    await tap({ actionId: 'finish', notification })
    noteLeftGym(last + MIN, 'finish', 'w1')
    expect(calls.finish).toEqual(['w1'])
    expect(st.useStore.getState().S.active).toBe(next)
  })

  it('a new logged set removes a delivered idle reminder and rejects its actions even when idle again', async () => {
    vi.setSystemTime(last + MIN)
    const { calls, st } = start()
    await vi.waitFor(() => expect(ln.pending).toHaveLength(1))
    const [old] = ln.pending.splice(0)
    ln.delivered = [{ id: 347 }, old]
    vi.setSystemTime(last + 46 * MIN)
    const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: Date.now() }
    st.useStore.set({ active: A })
    await vi.waitFor(() => expect(ln.pending[0]?.schedule.at.getTime()).toBe(last + 91 * MIN))
    expect(ln.delivered).toEqual([{ id: 347 }])
    vi.setSystemTime(last + 92 * MIN)
    const tap = ln.listeners.localNotificationActionPerformed
    await tap({ actionId: 'finish', notification: old })
    expect(calls.finish).toEqual([])
    await tap({ actionId: 'finish', notification: ln.pending[0] })
    expect(calls.finish).toEqual(['w1'])
  })

  it.each(['Keep going', 'workout end', 'a later set'])('removes the delivered gym leave on %s without dismissing a newer leave', async transition => {
    ln.android = true
    const at = last + 2 * MIN
    vi.setSystemTime(at + MIN)
    const { calls, st } = start()
    const old = { id: LEFT_NOTIFICATION_ID, tag: String(at) }
    ln.delivered = [old]
    noteLeftGym(at, '', 'w1')
    expect(calls.prompts.at(-1).state).toBe('left')

    if (transition === 'Keep going') calls.prompts.at(-1).onKeep()
    else if (transition === 'workout end') st.useStore.set({ active: null })
    else {
      const A = workout()
      A.entries[0].sets[2] = { w: 62.5, r: 7, done: true, at: Date.now() }
      st.useStore.set({ active: A })
      expect(calls.closed).toBe(1)
    }
    // A new native delivery can land while the earlier one is being removed.
    const newerAt = at + 2 * MIN
    const newer = { id: LEFT_NOTIFICATION_ID, tag: String(newerAt) }
    ln.delivered.push(newer)
    if (transition === 'a later set') {
      vi.setSystemTime(newerAt + MIN)
      noteLeftGym(newerAt, '', 'w1')
      expect(checkForgotten().state).toBe('left')
    }
    await vi.waitFor(() => expect(ln.delivered).toEqual([newer]))
  })

  it('the words name the minutes chosen', () => {
    const c = forgottenCopy({ askMin: 60 })
    expect(c.askBody).toBe('No set for 60 minutes.')
    expect(c.leftBody).toBe('Your workout is still running.')
  })

  // The watch's last set and its Finish land back to back: the notification is not left planned
  // for a workout already saved (the 45-minute "Still training?" after a finish).
  it('a set and the finish right after it leave no notification planned', async () => {
    vi.setSystemTime(last + MIN)
    const { st } = start()
    await vi.waitFor(() => expect(ln.pending).toHaveLength(1))
    const A = workout(); A.entries[0].sets[2] = { w: 60, r: 8, done: true, at: last + MIN }
    st.useStore.set({ ...st.useStore.getState().S, active: A })
    st.useStore.set({ ...st.useStore.getState().S, active: null })
    for (let i = 0; i < 20; i++) await flush()
    expect(ln.pending).toEqual([])
  })

  // Reported 2026-11-16 (#1280): started on the watch, finished on the watch with the phone open,
  // and "Still training?" still came. A finish that lands before the workout's own plan has run
  // must not leave that plan to schedule a question for a workout already saved.
  it('a workout finished before its plan ran leaves no notification planned', async () => {
    vi.setSystemTime(last + MIN)
    const { st } = start(null)
    await vi.waitFor(() => expect(ln.cancelled).toBe(1))
    st.useStore.set({ ...st.useStore.getState().S, active: workout() })
    st.useStore.set({ ...st.useStore.getState().S, active: null })
    for (let i = 0; i < 20; i++) await flush()
    expect(ln.pending).toEqual([])
  })

  it('no workout at launch: a notification the last run left planned is taken back', async () => {
    start(null)
    await vi.waitFor(() => expect(ln.cancelled).toBe(1))
  })

  it('a cancel that fails is tried again on the next look', async () => {
    const cancel = fakeNotifications.cancel
    fakeNotifications.cancel = async () => { ln.cancelled++; throw new Error('busy') }
    try {
      start(null)
      await vi.waitFor(() => expect(ln.cancelled).toBe(1))
      fakeNotifications.cancel = cancel
      for (let i = 0; i < 5; i++) await flush()
      checkForgotten()
      await vi.waitFor(() => expect(ln.cancelled).toBe(2))
    } finally { fakeNotifications.cancel = cancel }
  })
})
