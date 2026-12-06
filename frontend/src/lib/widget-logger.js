// Log a set from the Home Screen widget (v1.4.5), the page's side. While a workout runs, the
// widget snapshot (lib/widgets.js) carries `logger`: the set to do now and the few after it, each
// with what its − and + buttons step through, worked out here with the workout screen's own rules
// (the exercise's weight step or the profile's, the dumbbells or the machine stack you own, reps
// in twos on a per-side exercise, five seconds on a hold). The widget only moves along those
// lists, so it never needs to know about plates, units or steps itself.
//
// A tap on − or + changes the widget's own copy at once (Android: WidgetLogger.java in a
// broadcast receiver; iPhone: an App Intent in the widget extension). Log set queues an event,
// { id, type: 'setDone', wid, exId, entryIdx, setIdx, sid, unit, mode, bw, w, r, sec, at, rir?,
// rpe? }, and moves the widget on to the next set. The row's sid names it after a move, `unit`
// is the profile unit its numbers were stored in, and mode/bw freeze its shape. The app applies
// the queue when it runs (applyWidgetEvents): through the workout screen's own tick when that
// screen is open (rest timer, PR check), else straight into the stored workout. Each event once,
// by its id, and only then acknowledged.
//
// Text only: no exercise animations or pictures (Gym visual licence). Phone app only.
import { MOBILE, nativePlatform } from './mobile.js'
import { EXIDX } from './exercises.js'
import { t } from './i18n.js'
import { fmtNum, exerciseNameText } from './format.js'
import { modeOf, isBw, repStep, bestWeightForEntry } from './history.js'
import { shownWeight, exUnitOf, profileUnit } from './ex-unit.js'
import { convertStoredLoad } from './units.js'
import { isWarmupRow, isSideSet, setSideField, markAdpRepEdited, sidOk, uniqueRowBySid, stampAdpUnverified } from './workout-model.js'
import { blankRepKeys, hideSuggestedRepsEnabled } from './workout-controls.js'
import { upcomingSets } from './live-activity.js'
import { weightLadder, LADDER, withNumbers, repSidesFor, partialWorkSide } from './live-adjust.js'
import { estimatedRepsForKeys } from './reps-forecast.ts'
import { glanceOf, detailsFor, kindOf } from './live-glance.js'
import { setValues, clip } from './live-tiles.js'
import { effortFrom, newerAdpEdit } from './watch-sync.js'
export { weightLadder, LADDER }

// The set now and this many after it: enough for a few Log set taps with the app asleep.
export const LOGGER_AHEAD = 5
// Steps either side of the set's weight the widget can walk without the app.
export const SEC_STEP = 5
const APPLIED_KEY = 'gym_widget_applied'
const APPLIED_MAX = 300

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
// Numeric RIR wins over RPE when both are present; use the watch's scale validation.
const ratingOf = ev => {
  for (const k of ['rir', 'rpe']) {
    const v = num(ev?.[k])
    if (v == null) continue
    const out = effortFrom({ [k]: v })
    if (out[k] != null) return out
  }
  return null
}
// The widget's numbers are captured in the stored profile unit; a profile switched since then
// needs them converted to the unit storage uses now.
const eventNums = (S, id, row, ev) => {
  const A = S.active
  const blankR = !A.backfill && Array.isArray(ev.blankR) ? ev.blankR : null
  const rSides = !A.backfill && ['L', 'R', 'LR'].includes(ev.rSides) ? ev.rSides : null
  // A combined Log captured before the phone ticked one limb cannot supply that pair's numbers.
  if (!rSides && !blankR?.length && partialWorkSide(A, row)) return {}
  const w = ev.unit != null && !['kg', 'lb'].includes(ev.unit) ? null : num(ev.w)
  const from = ev.unit === 'kg' || ev.unit === 'lb' ? ev.unit : null
  const to = profileUnit(S)
  return { w: w == null || !from || from === to ? w : convertStoredLoad(S, id, w, from, to), r: num(ev.r), sec: num(ev.sec), blankR, rSides }
}
const explicitZero = ev => ev.w === 0 && ev.zeroEntered === true ? true : (ev.unit === 'kg' || ev.unit === 'lb') ? false : undefined

/** One set as the widget shows and steps it, or null for one it cannot log (cardio). */
export function loggerSet (S, A, { entryIdx, setIdx }) {
  const e = A.entries[entryIdx]
  const s = e?.sets?.[setIdx]
  if (!s) return null
  const cfg = { ...(e.target || {}), id: e.id }
  const mode = modeOf(cfg)
  if (mode === 'cardio') return null
  // A per-side set is two independent limbs, but the widget has one weight and one rep total.
  // Logging that combined scalar as ADP evidence would make the limbs equal, so leave it to the
  // app; ordinary per-side widget logging is unchanged.
  if (e.planned?.policy === 'adp' && (isSideSet(s) || !sidOk(s.sid) || (mode === 'reps' && (num(s.w) == null || num(s.r) == null)))) return null
  const unit = exUnitOf(S, e.id)
  const warm = !!isWarmupRow(s)
  const work = (e.sets || []).filter(x => !isWarmupRow(x))
  const n = warm ? (e.sets || []).filter(isWarmupRow).indexOf(s) + 1 : work.indexOf(s) + 1
  const out = {
    k: `${A.id || ''}:${entryIdx}:${setIdx}`,
    exId: String(e.id),
    entryIdx,
    setIdx,
    name: EXIDX[e.id] ? exerciseNameText(EXIDX[e.id]) : String(cfg.name || e.name || e.id),
    line: warm ? t('Warm-up') + ' ' + n : t('Set {0} of {1}', n, work.length),
    mode,
    ...(sidOk(s.sid) ? { sid: s.sid } : {}),
    ...(e.planned?.policy === 'adp' && s.w === 0 && s.adpZero === true ? { zeroIntent: true } : {}),
    ...(isBw(cfg) ? { bw: true } : {}),
    ...(num(s.rir) != null ? { rir: s.rir } : {}),
    ...(num(s.rpe) != null ? { rpe: s.rpe } : {}),
  }
  // A timed hold's optional weight is left alone: it logs the seconds.
  if (mode === 'time') {
    out.sec = { v: Math.max(0, Math.round(num(s.sec) ?? num(cfg.sec) ?? 30)), step: SEC_STEP }
    out.secLabel = t('Seconds')
    return out
  }
  out.r = { v: Math.max(0, Math.round(num(s.r) ?? num(cfg.reps) ?? 0)), step: repStep(cfg) }
  out.rLabel = t('Reps')
  const partial = mode === 'reps' && partialWorkSide(A, s)
  const weight = partial ? s.sides[partial].w : s.w
  if (mode === 'reps') {
    const blankR = blankRepKeys(S, e, s)
    if (blankR.length) {
      out.blankR = blankR
      if (sidOk(s.sid)) {
        const forecast = estimatedRepsForKeys(S, entryIdx, setIdx, blankR, weight)
        if (Number.isInteger(forecast) && forecast > 0) out.r.forecastR = forecast
      }
    }
    if (partial || (hideSuggestedRepsEnabled(S) && !warm && isSideSet(s))) {
      const sides = repSidesFor(s, blankR)
      if (sides.length) {
        out.r.sides = sides.join('')
        out.r.open = Math.max(0, Math.round(sides.reduce((r, k) => r + (num(s.sides[k].r) ?? 0), 0)))
        if (sides.length === 1) out.rLabel += ` · ${t(sides[0])}`
      }
    }
  }
  const lad = weightLadder(S, cfg, weight)
  out.w = { v: lad.v, t: lad.v.map(x => `${fmtNum(shownWeight(S, e.id, x))} ${unit}`), i: lad.i }
  out.wLabel = isBw(cfg) ? t('Added') : t('Weight')
  return out
}

/** The widget's `logger` block, or null when no workout is running here. */
export function buildLogger (S) {
  const A = S?.active
  if (!A || !Array.isArray(A.entries) || !A.entries.length || A.editingWorkoutId) return null
  const sets = []
  const up = upcomingSets(S)
  // The set's details from Settings > Workout > Live widget (lib/live-glance.js), as one short
  // line under it: "RIR 2 · 2 more reps for a record". Only the set's own: a widget line waits for
  // the next update, so a heart rate there would be old news.
  let G = null
  try { G = glanceOf(S) } catch { G = null }
  for (const x of up) {
    if (sets.length > LOGGER_AHEAD) break
    let v = null
    try { v = loggerSet(S, A, x) } catch { v = null }
    if (v && G) {
      try {
        const e = A.entries[x.entryIdx]
        const keys = detailsFor(G, kindOf(e, e.sets[x.setIdx])).map(k => (k === 'record' ? 'pr' : k))
        const own = keys.length ? setValues(S, A, x.entryIdx, x.setIdx, keys, { blankR: v.blankR }) : {}
        if (own.partner) own.partner = t('Superset with {0}', own.partner)
        const info = keys.map(k => own[k]).filter(Boolean).join(' · ')
        if (info) v.info = clip(info, 80)
      } catch { /* the set without its line */ }
    }
    // A cardio set waits for the app: the widget stops at it.
    if (!v) break
    sets.push(v)
  }
  return {
    wid: String(A.id || ''),
    unit: profileUnit(S),
    // Any ADP snapshot whose carried rows or numbers change invalidates a local ladder index.
    ...(sets.some(x => A.entries[x.entryIdx].planned?.policy === 'adp') ? {
      revision: JSON.stringify(sets.map(x => {
        // The optional forecast may refresh without invalidating numbers already entered.
        const { forecastR: _forecast, ...r } = x.r || {}
        return [x.sid, x.k, x.exId, x.mode, x.bw, x.w, x.r ? r : x.r, x.sec, x.zeroIntent, x.rir, x.rpe, x.blankR]
      })),
    } : {}),
    sets,
    // Sets are left after the ones carried: once those are logged the widget says to open the app.
    more: up.length > sets.length,
    labels: {
      logSet: t('Log set'),
      allDone: t('All sets done'),
      openApp: t('Open openGym for the next set'),
      less: t('Decrease'),
      more: t('Increase'),
    },
  }
}

/* ---------- applying the widget's taps ---------- */

let handlers = null   // the workout screen's, while it is open: setDone (its own tick)
const readApplied = () => { try { return JSON.parse(localStorage.getItem(APPLIED_KEY)) || [] } catch { return [] } }
const writeApplied = ids => { try { localStorage.setItem(APPLIED_KEY, JSON.stringify(ids.slice(-APPLIED_MAX))) } catch { /* the queue's ack is what counts */ } }

function entryIndexOf (A, ev) {
  if (A.entries[ev.entryIdx] && String(A.entries[ev.entryIdx].id) === String(ev.exId)) return ev.entryIdx
  return A.entries.findIndex(e => String(e.id) === String(ev.exId))
}
// The row a widget event means: by its own sid wherever it moved, or else by its old place. A
// row the sid names that is gone, repeated or belongs to another exercise is no other row.
function rowOf (A, ev) {
  if (ev?.sid != null) return sidOk(ev.sid) ? uniqueRowBySid(A, ev.sid, ev.exId) : null
  const idx = entryIndexOf(A, ev)
  return idx >= 0 && A.entries[idx].sets?.[ev.setIdx] ? [idx, ev.setIdx] : null
}

function canLog(A, entry, row, ev) {
  if (!row || row.done || (!A.backfill && row.sides?.[ev.rSides]?.done)) return false
  // The combined Home logger cannot establish ADP limb facts, or supersede a newer ADP edit.
  return entry.planned?.policy !== 'adp' || (!isSideSet(row) && !newerAdpEdit(row, null, num(ev.at)))
}

/**
 * One widget tick applied to a store draft `s` without the workout screen: the numbers, the tick,
 * when it happened, and the exercise's best weight once all its sets are done (as the screen's own
 * tick does). Returns false when there is nothing to do (another workout, a set gone or done).
 */
export function applyWidgetSet (s, ev) {
  const A = s?.active
  if (!A || !Array.isArray(A.entries) || A.editingWorkoutId || (ev.wid && String(A.id) !== String(ev.wid))) return false
  const hit = rowOf(A, ev)
  const idx = hit ? hit[0] : -1
  const setIdx = hit ? hit[1] : -1
  const e = hit ? A.entries[idx] : null
  const row = hit ? e.sets[setIdx] : null
  if (!canLog(A, e, row, ev)) return false
  // The converted numbers with the blank-rep keys the widget tick carries, if any.
  const nums = eventNums(s, e.id, row, ev)
  let next = { ...widgetNumbers(e, row, nums, explicitZero(ev), ratingOf(ev)), at: num(ev.at) || Date.now() }
  if (isSideSet(next)) {
    for (const side of nums.rSides || 'LR') next = setSideField(next, side, 'done', true)
  } else next.done = true
  if (next.done) delete next.planSec
  const sets = e.sets.map((x, i) => (i === setIdx ? next : x))
  const entry = { ...e, sets }
  if (sets.every(x => x.done)) entry.topW = bestWeightForEntry(entry) || null
  s.active = { ...A, entries: A.entries.map((x, i) => (i === idx ? entry : x)) }
  return true
}

/**
 * Applies the events not applied yet, in order, and returns the ids done with: applied now,
 * applied before, or about a workout that is not running any more.
 */
function widgetNumbers(entry, row, nums, entered, rating) {
  const adp = entry.planned?.policy === 'adp'
  let next = withNumbers(row, nums, { adp, entered })
  if (!adp) return next
  // ADP side rows are rejected by both widget entry points.
  if (nums.w == null) delete next.adpZero
  if (nums.r != null && !nums.blankR?.includes('set') && !isWarmupRow(row)) next = markAdpRepEdited(next)
  stampAdpUnverified(next, nums.w, nums.r)
  if (rating) { delete next.rir; delete next.rpe; Object.assign(next, rating) }
  return next
}

export function applyWidgetEvents (events, getState) {
  if (!Array.isArray(events)) return []
  const applied = readApplied()
  const done = []
  for (const ev of events) {
    if (!ev || typeof ev.id !== 'string') continue
    if (applied.includes(ev.id)) { done.push(ev.id); continue }
    const st = getState()
    const A = st?.S?.active
    if (ev.type === 'setDone' && A && Array.isArray(A.entries) && !A.editingWorkoutId && (!ev.wid || ev.wid === String(A.id))) {
      const hit = rowOf(A, ev)
      const idx = hit ? hit[0] : -1
      const setIdx = hit ? hit[1] : -1
      const set = hit ? A.entries[idx].sets?.[setIdx] : null
      if (canLog(A, A.entries[idx], set, ev)) {
        if (handlers) {
          const nums = eventNums(st.S, A.entries[idx].id, set, ev)
          const entered = explicitZero(ev)
          const rating = ratingOf(ev)
          if (A.entries[idx].planned?.policy === 'adp') {
            const logged = widgetNumbers(A.entries[idx], set, nums, entered, rating)
            const beforeTick = s => { s.active.entries[idx].sets[setIdx] = logged }
            handlers.setDone(idx, setIdx, { at: num(ev.at), beforeTick })
          } else {
            // The numbers first, then the screen's own tick (rest timer, the end-of-workout sheet).
            st.update(s => {
              const a = s.active
              s.active = { ...a, entries: a.entries.map((x, k) => (k === idx ? { ...x, sets: x.sets.map((y, i) => (i === setIdx ? widgetNumbers(x, y, nums, entered, rating) : y)) } : x)) }
            })
            handlers.setDone(idx, setIdx, { at: num(ev.at), ...(nums.rSides ? { sides: nums.rSides } : {}) })
          }
        } else {
          st.update(s => { applyWidgetSet(s, ev) })
        }
      }
    }
    applied.push(ev.id)
    done.push(ev.id)
  }
  writeApplied(applied)
  return done
}

/** The workout screen hands over its tick while it is open. Returns the unbind. */
export function bindWidgetActions (h) {
  handlers = h
  drainWidgetEvents()
  return () => { if (handlers === h) handlers = null }
}

/* ---------- the native queue ---------- */

let pluginP = null
// Inside an object: a Capacitor plugin proxy answers `then` (the Coach hang, #42).
const plugin = () => pluginP || (pluginP = (async () => {
  if (!MOBILE) return null
  const platform = await nativePlatform()
  if (platform !== 'ios' && platform !== 'android') return null
  const { registerPlugin } = await import('@capacitor/core')
  return { WidgetBridge: registerPlugin('WidgetBridge') }
})().catch(() => null))

let getStateRef = null
let draining = null
const storeReady = () => getStateRef?.()?.ready !== false

/** Takes the widget's taps from the native queue, applies them, acks them once they are on disk. */
export function drainWidgetEvents () {
  if (draining) return draining
  draining = (async () => {
    try {
      const p = await plugin()
      if (!p || !getStateRef || !storeReady()) return []
      const { events = [] } = (await p.WidgetBridge.drain()) || {}
      const done = applyWidgetEvents(events, getStateRef)
      if (done.length) await getStateRef()?.saveNow?.()
      if (done.length) await p.WidgetBridge.ack({ ids: done })
      return done
    } catch { return [] } finally { draining = null }
  })()
  return draining
}

/**
 * Started once by the app: drains when the app starts, comes back to the front, the store has its
 * copy back, or the native side says a tap came in (Android, while the app runs). Resolves with
 * the stop function.
 */
export async function startWidgetActions ({ useStore }) {
  const p = await plugin()
  if (!p) return () => {}
  getStateRef = () => useStore.getState()
  const off = useStore.subscribe((s, prev) => { if (s.ready && !prev.ready) drainWidgetEvents() })
  const sub = await p.WidgetBridge.addListener('widgetEvent', () => { drainWidgetEvents() }).catch(() => null)
  const onVisible = () => { if (document.visibilityState === 'visible') drainWidgetEvents() }
  document.addEventListener('visibilitychange', onVisible)
  drainWidgetEvents()
  return () => { off(); sub?.remove?.(); document.removeEventListener('visibilitychange', onVisible) }
}

// Test seams.
export function _setWidgetActionsForTest (bridge, getState) { pluginP = Promise.resolve(bridge ? { WidgetBridge: bridge } : null); getStateRef = getState || null }
export function _resetWidgetActions () { handlers = null; pluginP = null; getStateRef = null; draining = null }
