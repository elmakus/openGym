// The phone's side of Forgotten workouts (lib/forgotten-workout.js decides, this follows): a check
// every 30 s while a workout runs and whenever the app comes to the front, the in-app card
// (components/ForgottenPrompt.jsx), a local notification planned for the moment the question is
// due (Keep going / Finish right on it), and the gym leave the native gym reminder noticed.
// The workout stays active until the lifter chooses to save or discard it.
import { PERSONAL_BUILD } from './personal-build.ts'
import { fmtClock } from './format.js'
import { MOBILE, isAndroid } from './mobile.js'
import { afterLiveEvents } from './live-activity.js'
import { t } from './i18n-core.js'
import { withoutAlarmPrompt } from './exact-alarm.js'
import {
  decideForgotten, honestEnd, lastSetOf, readForgottenPrefs, readForgottenState, writeForgottenState, keepGoingPatch, leaveGymOn,
} from './forgotten-workout.js'

export const ASK_NOTIFICATION_ID = 3100
export const LEFT_NOTIFICATION_ID = 3001   // posted by the native gym reminder (GymReminder.java, GymReminderPlugin.swift)
export const ASK_ACTIONS = 'og-forgotten'
export const LEFT_ACTIONS = 'og-left'
const CHECK_MS = 30 * 1000

let deps = null
let timer = null
let shown = null         // the card on screen: { wid, state }
let planned = null       // the notification planned last ("wid|at", '' for none, null: not known, as at launch)
let planning = Promise.resolve()

// Handed out inside an object: a Capacitor plugin proxy answers `then` with a native call that
// never settles, so a promise resolved with the bare proxy hangs (#42, the Coach's hang).
// `deps.notifications`: the tests' stand-in.
const ln = async () => {
  if (!MOBILE) return null
  if (deps?.notifications) return { L: deps.notifications }
  try { return { L: (await import('@capacitor/local-notifications')).LocalNotifications } } catch { return null }
}

/** The texts, in the app's language (also handed to the native gym reminder for its notification). */
export function forgottenCopy(prefs = readForgottenPrefs()) {
  return {
    askTitle: t('Still training?'),
    askBody: PERSONAL_BUILD ? t('No set for {0} minutes.', prefs.askMin) : t('No set for {0} minutes. If you’re done, I’ll wrap it up in {1} minutes, ending at your last set.', prefs.askMin, prefs.graceMin),
    leftTitle: t('Looks like you left the gym'),
    leftBody: PERSONAL_BUILD ? t('Your workout is still running.') : t('Finish the workout now? Otherwise it ends by itself in {0} minutes.', prefs.graceMin),
    keep: t('Keep going'),
    finish: t('Finish'),
    finishNow: PERSONAL_BUILD ? t('Finish') : t('Finish now'),
    discard: t('Discard'),
  }
}

let actionsRegistered = false
async function registerActions(L) {
  if (actionsRegistered || !L?.registerActionTypes) return
  const c = forgottenCopy()
  try {
    await L.registerActionTypes({ types: [
      // Open the app so the workout and the Finish choices are visible.
      { id: ASK_ACTIONS, actions: [{ id: 'keep', title: c.keep, foreground: true }, { id: 'finish', title: c.finish, foreground: true }] },
      { id: LEFT_ACTIONS, actions: [{ id: 'finish', title: c.finishNow, foreground: true }, { id: 'keep', title: c.keep, foreground: true }] },
    ] })
    actionsRegistered = true
  } catch { /* an older shell: the notification still opens the app */ }
}

/**
 * Keep the matching "Still training?" notification, or remove it when the question changes.
 * Only a future question needs scheduling. Never asks for permission.
 * One at a time, in order: a set and the watch's Finish right after it must not let the set's
 * schedule land after the finish's cancel (the question then came 45 minutes after the finish).
 */
function endSessionBy(wid, at) {
  if (PERSONAL_BUILD || !deps?.sessionDeadline) return
  const S = deps.useStore.getState().S
  if (!wid || !at || S?.active?.id !== wid) { deps.sessionDeadline({}); return }
  const endBy = at + readForgottenPrefs().graceMin * 60e3
  // A minute after the page's own finish (checked every 30 s): an awake page ends it first and still reads its heart rate.
  deps.sessionDeadline({ wid, endBy: endBy + 2 * CHECK_MS, at: honestEnd(S.active, { restSec: Number(S.restSec) || 0, now: endBy }), title: S.active.name })
}

function planNotification(wid, at, schedule = false) {
  planning = planning.then(() => planNow(wid, at, schedule), () => planNow(wid, at, schedule))
  return planning
}
async function planNow(wid, at, schedule) {
  const key = wid && at ? wid + '|' + at : ''
  if (key === planned) return
  const L = (await ln())?.L
  if (!L) return
  planned = key
  try {
    await L.cancel({ notifications: [{ id: ASK_NOTIFICATION_ID }] })   // a failed cancel leaves planned unknown, so the next look tries again
    await L.removeDeliveredNotificationsById({ ids: [ASK_NOTIFICATION_ID] })
    if (!schedule || (await L.checkPermissions()).display !== 'granted') {
      if (!PERSONAL_BUILD) { writeForgottenState(wid, { notifyAt: 0 }); endSessionBy() }
      return
    }
    await registerActions(L)
    const c = forgottenCopy()
    const list = await withoutAlarmPrompt(L, [{
      id: ASK_NOTIFICATION_ID, title: c.askTitle, body: c.askBody,
      schedule: { at: new Date(at), allowWhileIdle: true },
      actionTypeId: ASK_ACTIONS, extra: { forgotten: wid, askAt: at },
    }])
    // Planned for a workout that has ended since (the watch's start, sets and finish read in one go
    // as the page woke): its finish found nothing planned to take back, so this one must not go out.
    if (deps?.useStore.getState().S?.active?.id !== wid) { planned = ''; endSessionBy(); return }
    await L.schedule({ notifications: list })
    if (!PERSONAL_BUILD) { writeForgottenState(wid, { notifyAt: at }); endSessionBy(wid, at) }
  } catch {
    // Not known what is planned now (the next look tries again).
    planned = null
    endSessionBy()
  }
}

async function clearLeave(at) {
  if (!at || !await deps?.android) return
  try {
    const L = (await ln())?.L
    // A newer leave may have been posted while this one was being answered.
    await L?.removeDeliveredNotifications({ notifications: [{ id: LEFT_NOTIFICATION_ID, tag: String(at) }] })
  } catch { /* a later read of the native leave can try again */ }
}

/** The rest and hold counting down now (a paused or finished one is not). */
const counting = ui => [ui.timer && !ui.timer.ready && !ui.timer.paused && ui.timer, ui.work && !ui.work.paused && ui.work].filter(Boolean)

function decisionFor(A, now, leftAt, runs = counting(deps.useUI.getState())) {
  const prefs = readForgottenPrefs()
  const st = readForgottenState(A.id)
  // A rest or hold counting is the workout going on: idle counts from its end.
  // One past its end (overtime): not asked.
  const busyUntil = Math.max(0, ...runs.map(r => Number(r.endsAt) || 0))
  const leave = leftAt ?? st.leftAt
  return decideForgotten({
    A, now, prefs, leaveGym: leaveGymOn(prefs, deps.gymOn()), leftAt: leave > (A.pauses?.at(-1)?.to || 0) ? leave : 0,
    askedAt: st.askedAt || (st.notifyAt <= now ? st.notifyAt : 0), restSec: Number(deps.useStore.getState().S.restSec) || 0,
    snoozeAt: st.snoozeAt, activeAt: Math.max(Number(A.reopenedAt) || 0, busyUntil), resting: runs.length > 0 && busyUntil <= now,
  })
}

/** One look at the running workout. Exported for the tests. */
export function checkForgotten(now = Date.now()) {
  if (!deps) return null
  const A = liveWorkout()
  if (!A) { hide(); if (planned !== '') planNotification(null, 0); return null }
  const d = decisionFor(A, now)
  if (!PERSONAL_BUILD && d.state === 'end') {
    hide()
    planNotification(null, 0)
    writeForgottenState(null)
    deps.finish({ end: d.endAt, auto: d.reason })
    return d
  }
  // A due question can keep its matching notification; if superseded, the in-app card is enough.
  planNotification(A.id, d.askAt, d.state === 'active' && !!d.askAt)
  if (d.state === 'ask' || d.state === 'left') {
    if (!PERSONAL_BUILD && d.askNow) writeForgottenState(A.id, { askedAt: now })
    show(A.id, d)
    return d
  }
  hide()
  return d
}

function show(wid, d) {
  if (shown && shown.wid === wid && shown.state === d.state) return
  hide()
  shown = { wid, state: d.state, handle: deps.openPrompt({
    state: d.state, copy: forgottenCopy(), deadline: d.deadline, clock: fmtClock,
    onKeep: () => answer(wid, 'keep'),
    onFinish: () => answer(wid, 'finish'),
    onDiscard: () => answer(wid, 'discard'),
  }) }
}
function hide() {
  if (!shown) return
  try { shown.handle?.close?.() } catch { /* gone already */ }
  shown = null
}

function liveWorkout() {
  const st = deps?.useStore.getState()
  const A = st?.S?.active
  return A && !st.tourSandbox && !A.editingWorkoutId && !A.backfill ? A : null
}

/** "Keep going", from the card, the notification or a watch (`at`: when it was tapped). */
export function keepGoing(at = Date.now()) {
  const A = liveWorkout()
  if (!A) return
  clearLeave(readForgottenState(A.id).leftAt)
  writeForgottenState(A.id, keepGoingPatch(at))
  hide()
  deps.noteUse?.(A.id, at)
  checkForgotten()
}

function answer(wid, action) {
  if (!wid || liveWorkout()?.id !== wid) return
  // Closing the Finish choice or discard confirmation should return to the workout.
  keepGoing()
  if (action === 'finish') PERSONAL_BUILD ? deps.finish(wid) : deps.finish()
  else if (action === 'discard') deps.discard(wid)
}

/**
 * The native gym reminder saw the phone leave a gym during `wid`; `action`: what was tapped on its
 * notification ('finish', 'keep'), if the app was opened from one of its buttons.
 */
export function noteLeftGym(at, action, wid) {
  const A = liveWorkout()
  if (!wid || !(at > 0)) return
  if (!A || wid !== String(A.id)) { clearLeave(at); return }
  const st = readForgottenState(A.id)
  const now = Date.now()
  const eligible = d => d.state === 'left' || (d.state === 'end' && d.reason === 'left')
  if (at < st.leftAt || !eligible(decisionFor(A, now, at, []))) { clearLeave(at); return }
  if (at > st.leftAt) writeForgottenState(A.id, { leftAt: at })
  // A counting rest/hold defers this valid leave, not its factual timestamp.
  if (!eligible(decisionFor(A, now, at))) { checkForgotten(now); return }
  if (action === 'finish' || action === 'keep') { answer(A.id, action); return }
  checkForgotten()
}

/**
 * Starts looking after forgotten workouts. `opts`: finish(wid), discard(wid), openWorkout() to
 * mount the screen that drains native Android taps, openPrompt(props)
 * returning { close }, gymOn() (the gym reminder set up here), noteUse(wid) for the watches,
 * readLeft() → the native side's last gym leave { at, wid, answer } or null, onLeft(cb) → stop.
 */
export function startForgotten({ useStore, useUI, ...rest }) {
  if (!MOBILE) return () => {}
  const android = isAndroid()
  deps = { useStore, useUI, android, gymOn: () => false, ...rest }
  let gone = false
  const afterNativeAction = async (wid, run) => {
    const drain = await android
    const id = liveWorkout()?.id
    if (gone || !wid || String(id ?? '') !== String(wid)) return
    if (!drain) { run(); return }
    afterLiveEvents(id, () => { if (!gone) run() })
    deps.openWorkout()
  }
  const onNativeLeft = (at, action, wid) => {
    if (action === 'finish' || action === 'keep') afterNativeAction(wid, () => noteLeftGym(at, action, wid))
    else noteLeftGym(at, action, wid)
  }
  let lastId = useStore.getState().S?.active?.id || null
  const tick = () => {
    clearTimeout(timer)
    const run = !!useStore.getState().S?.active
    if (run) timer = setTimeout(() => { checkForgotten(); tick() }, CHECK_MS)
  }
  const readLeft = async () => {
    try { const r = await deps.readLeft?.(); if (!gone && r?.at) onNativeLeft(Number(r.at), r.answer, r.wid) } catch { /* no gym reminder here */ }
  }
  const offStore = useStore.subscribe((s, prev) => {
    if (s.S === prev.S) return
    const id = s.S?.active?.id || null
    // Another workout (or none): this one's question and leave are not its business.
    if (id !== lastId) {
      clearLeave(readForgottenState(lastId).leftAt)
      lastId = id
      hide()
      if (!id) writeForgottenState(null)
    }
    // Something changed in the workout (a set): the planned question moves, a shown card goes.
    if (id && s.S.active !== prev.S?.active) {
      const leftAt = readForgottenState(id).leftAt
      if (leftAt && lastSetOf(s.S.active)?.at >= leftAt && !(lastSetOf(prev.S?.active)?.at >= leftAt)) clearLeave(leftAt)
      checkForgotten()
    } else if (!id) checkForgotten()
    tick()
  })
  // A rest or hold started, ended or moved (not its every tick): the question moves with it.
  const runKey = u => JSON.stringify(counting(u).map(r => r.endsAt || 0))
  const offUI = useUI.subscribe((u, prev) => { if (runKey(u) !== runKey(prev)) checkForgotten() })
  const onVisible = () => { if (document.visibilityState === 'visible') { readLeft(); checkForgotten(); tick() } }
  document.addEventListener('visibilitychange', onVisible)
  let offLeft = () => {}
  try { offLeft = deps.onLeft?.(onNativeLeft) || (() => {}) } catch { /* none */ }
  // The notification's buttons (and a tap on it, which just opens the app on the card).
  let handle = null
  ln().then(x => x?.L && Promise.resolve(x.L.addListener('localNotificationActionPerformed', e => {
    const n = e?.notification
    if (n?.id === LEFT_NOTIFICATION_ID) { onNativeLeft(Number(n.extra?.leftAt), e.actionId, n.extra?.wid); return }
    if (n?.id !== ASK_NOTIFICATION_ID || !['keep', 'finish', 'tap'].includes(e.actionId)) return
    return afterNativeAction(n.extra?.forgotten, () => {
      const A = liveWorkout()
      if (!A || n.extra.forgotten !== A.id) return
      const d = decisionFor(A, Date.now())
      if (d.state !== 'ask' || n.extra.askAt !== d.askAt) return
      if (e.actionId === 'tap') checkForgotten()
      else answer(A.id, e.actionId)
    })
  })).then(h => { if (gone) h?.remove?.(); else handle = h })).catch(() => {})
  readLeft()
  checkForgotten()
  tick()
  return () => {
    gone = true
    clearTimeout(timer)
    offStore(); offLeft(); offUI()
    document.removeEventListener('visibilitychange', onVisible)
    try { handle?.remove?.() } catch { /* gone */ }
    hide()
    deps = null
  }
}

/** For the tests. */
export function _resetForgottenPhone() {
  const pending = planning
  deps = null; shown = null; planned = null; planning = Promise.resolve(); actionsRegistered = false; clearTimeout(timer)
  return pending
}
