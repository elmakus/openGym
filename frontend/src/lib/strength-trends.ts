import type { State, Entry, Workout, SetRow } from '../types/model.ts'
import { entryExcluded, entryRoutineId, workoutAt, workoutDay } from './history.js'
import { isoOf } from './format.js'
import { canonicalExId, exerciseOf, isBuiltinEx, isOneLimb } from './exercises.js'
import { bodyLoadOf, recordedAdpBw } from './bw-load.js'
import { readingAt } from './weigh-ins.js'
import { entryAs, entryDbLoad, isBellEx } from './dumbbells.js'
import { entryContext, isGymSplit, matchesContext } from './gym-split.js'
import { hasCompletedWork, isSideSet, isWarmupRow, modeForSet, setType } from './workout-model.js'
import { legacySyncKey } from './workout-date.js'
import { curveFor, forecastStart, loadMode, priorBodyweight } from './reps-forecast.ts'
import { nuzzoFraction } from './nuzzo.ts'
import { MUSCLES, primaryGroupsOf } from './muscles.js'
import { isBackoff } from './backoff.js'
import { isPyramid, pyramidTargetAt } from './pyramid.js'
import { setBandsOf, usesBands } from './bands.js'
import { plannedOf } from './progression.js'
import { EXACT_STORE } from './units.js'

interface Point { at: number; d: string; index: number }
type Gap = 'missingBodyweight' | 'incomparable'

const DAY = 86400000
const weekBucket = (at: number) => Math.floor(at / (7 * DAY))

function endpoints(points: Point[]) {
  const n = points.length >= 6 ? 3 : 2
  if (points.length < 4) return { change: null, early: [], recent: [] }
  const early = points.slice(0, n), recent = points.slice(-n)
  const median = (window: Point[]) => {
    const values = window.map(p => p.index).sort((a, b) => a - b)
    return n === 3 ? values[1]! : (values[0]! + values[1]!) / 2
  }
  const base = median(early)
  return { early, recent, change: 100 * (median(recent) / base - 1) }
}

export function trendRatio(change: number) {
  const ratio = change / 100
  // Half-tenths include both the display ties and ±2%. Each endpoint can divide and average twice.
  const boundary = Math.round(change * 20) / 2000
  const roundoff = 4 * Number.EPSILON * Math.max(1, 1 + ratio)
  return Math.abs(ratio - boundary) <= roundoff ? boundary : ratio
}
export function trendStatus(change: number) {
  const ratio = trendRatio(change)
  return ratio >= 0.02 ? 'Rising' : ratio <= -0.02 ? 'Falling' : 'Stable'
}

// A pause can move the saved start past a real tick. The tick bounds the weigh-in, not the workout date.
function workoutForMassLookup(w: Workout): Workout {
  if (!Number.isFinite(w.start) || Object.hasOwn(w, 'adpBw')) return w
  // The first move of an id-less record can freeze its old clock without stamping _f.start.
  if (typeof w.id === 'string' && w.id.includes('|') && w.id !== legacySyncKey(w)) {
    const [d, time] = w.id.split('|')
    const start = new Date(Number(time)).getTime()
    if (workoutDay({ d }) && Number.isFinite(start) && w.id === legacySyncKey({ d, start })) return w
  }
  const start = forecastStart(w)
  let cutoff = start
  // A saved start correction retains old ticks, even when it only moved the time of day.
  const dayStart = Date.parse(`${w.d}T00:00:00`) || 0
  const edited = w._f?.start
  const earliest = typeof edited === 'number' && Number.isFinite(edited) ? Math.max(dayStart, edited) : dayStart
  const tick = (at?: number) =>
    typeof at === 'number' && Number.isFinite(at) && at > 0 && at >= earliest ? at : undefined
  for (const e of w.entries || []) {
    for (const row of e?.sets || []) {
      const limbs = isSideSet(row) ? [row.sides!.L, row.sides!.R] : [row]
      for (const limb of limbs) {
        if (limb?.done === true) cutoff = Math.min(cutoff, tick(limb.at) ?? tick(row.at) ?? start)
      }
    }
  }
  return cutoff < start ? { ...w, start: cutoff, pausedMs: 0 } : w
}

interface Exercise { eq?: string; n?: string }

function assistedLoad(mass: number, help: number) {
  // Subtract integer units only on a grid that round-trips BOTH saved numbers, including finer imports.
  for (let scale = 10 ** EXACT_STORE; Number.isSafeInteger(scale); scale *= 10) {
    const body = Math.round(mass * scale), assistance = Math.round(help * scale)
    if (!Number.isSafeInteger(body) || !Number.isSafeInteger(assistance)) break
    if (body / scale === mass && assistance / scale === help) return (body - assistance) / scale
  }
  return mass - help
}

function trendLoad(ex: Exercise, mode: NonNullable<ReturnType<typeof loadMode>>, weight: SetRow['w'], bodyweight: () => number | null) {
  if (mode === 'bodyweight') return bodyLoadOf(ex)?.share === 1 ? bodyweight() ?? 'missingBodyweight' : null
  if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) return null
  if (mode === 'external') return weight
  const mass = bodyweight()
  if (mass === null) return 'missingBodyweight'
  return mode === 'assisted' ? assistedLoad(mass, weight) : mass + weight
}

function firstObservation(S: State, bodyweight: () => number | null, entry: Entry, ex: Exercise, at: number, samePlace: boolean) {
  const explicitBell = entryDbLoad(entry) !== 'as'
  const conflictingBell = explicitBell && !isBellEx(ex)
  const eq = conflictingBell ? undefined : ex.eq
  const e = explicitBell && !conflictingBell ? entryAs(entry, 'each') as Entry : entry
  const needsPair = e.target?.side || (isBuiltinEx(ex) && isOneLimb(ex))
  const laterSwitch = (S.edited?.[`bandEx.${e.id}`] ?? 0) > at
  const bandSetup = usesBands(laterSwitch ? {} : S, e.id, e.target) || setBandsOf(e.target).length > 0
  const weight = e.target?.weight
  const weightedSetup = explicitBell || (typeof weight === 'number' && Number.isFinite(weight) && weight > 0)
  const pyramid = isPyramid(e.target) ? e.target?.pyramid : undefined
  const prefix: (string | boolean | number)[][] = []
  const backoff = isBackoff(e.target)
  let work = 0
  let fallback
  for (const row of e.sets || []) {
    if (isWarmupRow(row)) continue
    work++
    const side = isSideSet(row)
    // Every work row occupies a pyramid position, even an unchecked drop or rest-pause.
    if (pyramid) prefix.push([pyramidTargetAt(pyramid, work - 1), side])
    const limbs = side ? [row.sides!.L, row.sides!.R] : [row]
    const type = setType(row), rowMode = modeForSet(row, e.target)
    if (type !== 'straight' || row.cluster || rowMode !== 'reps') {
      // A side row's summary can carry the special type of an unfinished limb.
      for (const [i, v] of limbs.entries()) {
        if (v.done !== true) continue
        const kind = v.cluster ? 'cluster' : setType(v)
        if (rowMode !== 'reps' || (kind !== 'straight' && typeof v.r === 'number' && v.r > 0)) {
          prefix.push([rowMode, kind, side ? i : 'both'])
        }
      }
      continue
    }
    if (!hasCompletedWork(row)) continue
    if (!samePlace) return 'otherPlace'
    // Chips and plan defaults do not record a band selection. A bare scalar in that context is ambiguous.
    const bands = setBandsOf(row).length > 0 || (side && limbs.some(v => setBandsOf(v).length > 0))
    const ambiguous = bandSetup && !(weightedSetup && limbs.every(v => typeof v.w === 'number' && v.w > 0))
    const mode = conflictingBell || ambiguous ? null : loadMode(e, ex, limbs[0]!)
    const loadShape = [bands ? 'bands' : mode, explicitBell, side || !!e.target?.side, backoff ? work : null]
    const indexFor = (v: SetRow) => {
      if (!mode || bands || (!side && (row.sides || needsPair))) return null
      if (v.done !== true || typeof v.r !== 'number' || v.r <= 0 || row.adpUnverified === true || v.adpUnverified === true ||
        (v.w === 0 && v.adpZero !== true && e.planned?.policy === 'adp') ||
        setType(v) !== 'straight' || v.cluster || isWarmupRow(v) || modeForSet(v, e.target) !== 'reps' ||
        loadMode(e, ex, v) !== mode) return null
      const fraction = nuzzoFraction(v.r + 2, curveFor(ex))
      if (!fraction) return null
      const load = trendLoad(ex, mode, v.w, bodyweight)
      if (load === 'missingBodyweight') return load
      return load !== null && load > 0 && Number.isFinite(load / fraction) ? load / fraction : null
    }
    const first = indexFor(limbs[0]!)
    const second = side ? indexFor(limbs[1]!) : first
    if (typeof first === 'number' && typeof second === 'number') return { eq, prefix, loadShape, value: (first + second) / 2 }
    const gap: Gap = first === 'missingBodyweight' && first === second ? 'missingBodyweight' : 'incomparable'
    fallback ??= { eq, prefix: prefix.slice(), loadShape, value: gap }
  }
  return fallback
}

interface Chain {
  key: string; id: string; name: string; catalogue?: Exercise; eq?: string
  place: ReturnType<typeof entryContext>; gym: string | null
  muscles: string[]; shape: string; points: (Point & { plan?: string; dated?: boolean })[]
  reasons: Set<Gap>
  missingOnOtherPlan?: boolean
  knownBrand: string; knownFirst?: boolean
  rid: string | null; repeated: boolean; plan?: string; rank: number; copies: number; possiblyCompacted?: boolean
}

const archivedCustom = (e: Entry) => e.muscleSnapshot && Object.keys(e.muscleSnapshot).length > 0 && isBuiltinEx(exerciseOf(e.id))

// Only the frozen request and saved setup, never a prescribed or achieved weight.
const planKey = (p: Entry['planned'], target: Entry['target']) => p && JSON.stringify([
  p.sets, p.reps, p.repsMin, p.setsMax, p.weight, !!target?.side, isPyramid(target) ? target?.pyramid : null,
])

// Deferred ADP occurrences occupy gaps in entries (watch-sync.js restoreDeferredAdpEntry).
// An explicitly removed occurrence is evidence of a peer, but has no original position.
function orderAmongPeers(w: Workout, e: Entry, peers: Entry[]) {
  const index = w.entries.indexOf(e)
  let before = 0
  for (const peer of peers) {
    const visible = w.entries.indexOf(peer)
    if (visible >= 0) {
      if (visible < index) before++
    } else {
      const pos = peer.position
      if (peer.removed || typeof pos !== 'number' || !Number.isInteger(pos) || pos < 0 || !Array.isArray(w.adpDeferred)) return
      const earlier = w.adpDeferred.filter(p => Number.isInteger(p?.position) && p.position < pos).length
      if (pos - earlier <= index) before++
    }
  }
  return before
}

function routineSlot(S: State, w: Workout, occurrences: Entry[], e: Entry, rid: string | null, setupAt: number, key?: string, first?: boolean) {
  if (!rid || !e.id) return
  const ex = exerciseOf(e.id)
  const sameExercise = (id: string) => id === e.id || (ex && exerciseOf(id) === ex)
  const peers = occurrences.filter(other => other && other !== e && sameExercise(other.id) &&
    !archivedCustom(other) && entryRoutineId(w, other) === rid)
  const candidates = peers.filter(other => first !== true && !(first === false && other.planned?.first === true))
  if ((!key && peers.some(other => other.planned)) || (key && candidates.some(other => !other.planned))) return { kind: 'ambiguous' }
  const tied = key ? candidates.filter(other => planKey(other.planned, other.target) === key) : []
  const copies = tied.length + 1

  // A routine edited later (or never dated) cannot identify slots in an older workout.
  const routine = S.routines?.find(r => r.id === rid)
  const since = routine?._f?.ex ?? routine?._ts
  let dated = false
  if (Array.isArray(routine?.ex) && typeof since === 'number' && since > 0 && since <= setupAt) {
    const slots = routine.ex.filter(slot => sameExercise(slot.id))
    if (slots.length === 1 && !peers.length) return { kind: 'single', dated: true }
    if (slots.length > 1) {
      const matches = slots.filter(slot => !(first === false && slot === routine.ex[0]) && planKey(plannedOf(slot), slot) === key)
      if (!matches.length || (first !== true && matches.length !== copies)) return { kind: 'ambiguous' }
      dated = true
    }
  }
  if (key && (peers.length || dated)) {
    const rank = orderAmongPeers(w, e, tied)
    if (rank === undefined) return { kind: 'ambiguous' }
    return { kind: 'repeated', copies, rank, dated }
  }
}

/** All values are in the profile's stored unit, including exercises pinned to another display unit. */
export function strengthTrends(S: State, months: number, today: Date) {
  const year = today.getFullYear(), month = today.getMonth()
  const end = isoOf(today)
  const last = new Date(year, month - months + 1, 0).getDate()
  const start = months ? isoOf(new Date(year, month - months, Math.min(today.getDate(), last))) : ''
  const sessions = (S.workouts || []).flatMap(w => {
    const d = workoutDay(w)
    if (!d || d < start || d > end || (S.active?.id && w.id === S.active.id && w.id !== S.active.editingWorkoutId)) return []
    // workoutDay could only recover a malformed day from an actual start.
    return [{ w, d, at: d === w.d ? workoutAt(w) : Number(w.start) }]
  }).sort((a, b) => b.at - a.at)
  let weighInsByWeek: Map<number, unknown[]> | undefined
  function massFor(w: Workout) {
    if (Object.hasOwn(w, 'adpBw') || recordedAdpBw(w)) return priorBodyweight(S, w)
    if (!Array.isArray(S.bodyweight) || !S.bodyweight.length) return null
    const lookup = workoutForMassLookup(w)
    const at = Number.isFinite(lookup.start) ? forecastStart(lookup) : Date.parse(`${lookup.d}T00:00:00`)
    if (!Number.isFinite(at)) return null
    if (!weighInsByWeek) {
      weighInsByWeek = new Map()
      for (const b of S.bodyweight) {
        const noon = readingAt(b?.d, null)
        // Allow either side of local noon plus 30 days. Native lookup keeps exact clocks and first ties in log order.
        const last = weekBucket(noon + 31 * DAY)
        for (let week = weekBucket(noon - DAY); week <= last; week++) {
          const rows = weighInsByWeek.get(week)
          if (rows) rows.push(b)
          else weighInsByWeek.set(week, [b])
        }
      }
    }
    return priorBodyweight({ ...S, bodyweight: weighInsByWeek.get(weekBucket(at)) }, lookup)
  }
  const chains = new Map<string, Chain>()
  for (const { w, at, d } of sessions) {
    // With no recorded clock, only a setup already in effect at the start of the day is certain.
    const setupAt = Number.isFinite(w.start) ? at : Date.parse(`${d}T00:00:00`)
    let mass: number | null | undefined
    const bodyweight = () => {
      if (mass === undefined) mass = massFor(w)
      return mass
    }
    const entries = w.entries || []
    const occurrences: Entry[] = Array.isArray(w.adpDeferred)
      ? entries.concat(w.adpDeferred.filter(e => e && !e.rowRemoval)) : entries
    // Pick once per session, in logged order. Prefer a measurable occurrence to a missing load.
    const picked = new Map<string, { chain: Chain; value: number | Gap; brand: string; first?: boolean; plan?: string; dated?: boolean }>()
    const observedChains = new Set<Chain>()
    for (const e of entries) {
      if (!e?.id || entryExcluded(w, e)) continue
      // Finish snapshots customs only. The reused ID must not feed catalogue defaults into loadMode either.
      const archived = archivedCustom(e)
      const catalogue = archived ? undefined : exerciseOf(e.id)
      const observed = archived ? { ...e, id: '' } : e
      const ex = catalogue || { ...observed, ...e.muscleSnapshot }
      const canonical = canonicalExId(e.id)
      // A custom may shadow the destination while an old drawing still names the built-in.
      const id = canonical !== e.id && exerciseOf(canonical) !== ex ? e.id : canonical
      const key = isBuiltinEx(ex) ? 'catalogue:' + canonical : 'logged:' + id
      if (typeof picked.get(key)?.value === 'number') continue
      const chain = chains.get(key)
      const rid = entryRoutineId(w, e)
      const place = entryContext(w, e)
      const brand = place.brand
      const sameGym = place.gym === chain?.place.gym
      const samePlace = !chain || ((!brand || !chain.knownBrand || brand.toLocaleLowerCase() === chain.knownBrand.toLocaleLowerCase()) &&
        (sameGym || (!archived && isGymSplit(S, id))) &&
        (matchesContext(place, chain.place) || (sameGym && !place.brand && !chain.place.brand)))
      const sample = firstObservation(S, bodyweight, observed, ex, at, samePlace)
      if (sample && chain) observedChains.add(chain)
      if (sample === 'otherPlace' || (chain && chain.rid !== rid)) continue
      if (!sample && (!chain || !samePlace)) continue
      const plan = planKey(e.planned, e.target)
      // On A+B, B's first slot is stamped false even if it would lead B alone.
      const lead = w.routineIds?.[0] ?? w.routineId
      const position = (!lead || lead === rid) && typeof e.planned?.first === 'boolean' ? e.planned.first : undefined
      const slot = routineSlot(S, w, occurrences, observed, rid, setupAt, plan, position)
      const first = slot?.kind === 'single' ? undefined : position
      if (first !== undefined && chain?.knownFirst !== undefined && first !== chain.knownFirst) continue
      const copies = slot?.copies ?? 1, rank = slot?.rank ?? 0
      // Both requests survived Finish even if neither performed the latest work shape.
      if (chain && plan === chain.plan && copies > chain.copies) {
        chain.repeated = true
        chain.possiblyCompacted = true
      }
      if (!sample) continue
      const shape = JSON.stringify([sample.eq, ...sample.loadShape, sample.prefix, slot?.kind === 'ambiguous'])
      if (chain && shape !== chain.shape) continue
      if (chain && slot?.kind === 'repeated') chain.repeated = true
      if (chain?.repeated && chain.plan !== plan) continue
      if (chain && (rank !== chain.rank || copies !== chain.copies)) continue
      const value = slot?.kind === 'ambiguous' ? 'incomparable' : sample.value
      if (typeof value === 'number' || !picked.has(key)) picked.set(key, {
        chain: chain || { key, id, catalogue, name: ex.n || id, eq: sample.eq, place, gym: w.gym?.name || place.gym,
          muscles: primaryGroupsOf(ex), shape, points: [], reasons: new Set(), knownBrand: '', repeated: slot?.kind === 'repeated',
          rid, plan, rank, copies },
        value, brand, first, plan, dated: slot?.dated,
      })
    }
    // A rejected occurrence is a gap only if no comparable occurrence replaced it in that session.
    for (const chain of observedChains) if (!picked.has(chain.key)) chain.reasons.add('incomparable')
    for (const [key, { chain, value, brand, first, plan, dated }] of picked) {
      if (typeof value === 'number') chain.points.push({ at, d, index: value, plan, dated })
      else if (value === 'missingBodyweight' && plan !== chain.plan) chain.missingOnOtherPlan = true
      else chain.reasons.add(value)
      // A missing label can match known evidence, but cannot bridge two conflicting labels.
      chain.knownBrand ||= brand
      chain.knownFirst ??= first
      chains.set(key, chain)
    }
  }
  const exercises = [...chains.values()].map(({ missingOnOtherPlan, ...chain }) => {
    // An older workout may be the first one where both competing requests survived Finish.
    const points = (chain.repeated ? chain.points.filter(p => p.plan === chain.plan && (!chain.possiblyCompacted || p.dated)) : chain.points).reverse()
    if (points.length !== chain.points.length) chain.reasons.add('incomparable')
    if (missingOnOtherPlan) chain.reasons.add(chain.repeated ? 'incomparable' : 'missingBodyweight')
    const result = endpoints(points)
    return { ...chain, points, ...result, reasons: result.change === null ? [...chain.reasons] : [] }
  })
  return [...MUSCLES, ''].flatMap(muscle => {
    const rows = exercises.filter(e => muscle ? e.muscles.includes(muscle) : !e.muscles.length)
    const values = rows.flatMap(e => e.change === null ? [] : [e.change])
    return rows.length ? [{ muscle, rows, valid: values.length, change: muscle && values.length >= 2
      ? values.reduce((a, b) => a + b, 0) / values.length : null }] : []
  })
}
