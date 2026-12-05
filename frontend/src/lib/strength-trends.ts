import type { State, Entry, Workout, SetRow } from '../types/model.ts'
import { entryExcluded, entryRoutineId, workoutAt } from './history.js'
import { canonicalExId, exerciseOf } from './exercises.js'
import { bodyLoadOf } from './bw-load.js'
import { entryAs, entryDbLoad, isBellEx } from './dumbbells.js'
import { entryContext, isGymSplit, matchesContext } from './gym-split.js'
import { isSideSet, isWarmupRow, modeForSet, setType } from './workout-model.js'
import { curveFor, effectiveLoad, forecastStart, hasBands, loadMode, priorBodyweight } from './reps-forecast.ts'
import { nuzzoFraction } from './nuzzo.ts'
import { MUSCLES, primaryGroupsOf } from './muscles.js'
import { isBackoff } from './backoff.js'
import { isPyramid, pyramidTargetAt } from './pyramid.js'

interface Point { at: number; index: number }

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

// Subtracting near-full assistance magnifies binary noise. Clean only the final ratio, never the muscle mean's inputs.
export const trendRatio = (change: number) => Number((change / 100).toFixed(13))
export function trendStatus(change: number) {
  const ratio = trendRatio(change)
  return ratio >= 0.02 ? 'Rising' : ratio <= -0.02 ? 'Falling' : 'Stable'
}

// A pause can move the saved start past a real tick. The tick bounds the weigh-in, not the workout date.
function workoutForMassLookup(w: Workout): Workout {
  if (!Number.isFinite(w.start) || Object.hasOwn(w, 'adpBw')) return w
  const start = forecastStart(w)
  let cutoff = start
  // Moving a workout to another date retains its old row stamps.
  const dayStart = Date.parse(`${w.d}T00:00:00`) || 0
  const tick = (at?: number) =>
    typeof at === 'number' && Number.isFinite(at) && at > 0 && at >= dayStart ? at : undefined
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

function firstObservation(S: State, massLookup: Workout, entry: Entry, ex: Exercise) {
  const explicitBell = entryDbLoad(entry) !== 'as'
  const conflictingBell = explicitBell && !isBellEx(ex)
  const eq = conflictingBell ? undefined : ex.eq
  const e = explicitBell && !conflictingBell ? entryAs(entry, 'each') as Entry : entry
  const pyramid = isPyramid(e.target) ? e.target?.pyramid : undefined
  const prefix: (string | boolean | number)[][] = []
  let ordinary = 0
  let fallback
  for (const row of e.sets || []) {
    if (isWarmupRow(row)) continue
    const side = isSideSet(row)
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
    // Only a pyramid gives a skipped ordinary position a distinct planned target.
    if (pyramid) prefix.push([pyramidTargetAt(pyramid, ordinary++), side])
    if (!limbs.some(v => v.done === true && typeof v.r === 'number' && v.r > 0)) continue
    const mode = conflictingBell ? null : loadMode(e, ex, limbs[0]!)
    const bands = limbs.some(v => hasBands({}, e, row, v))
    const loadShape = [bands ? 'bands' : mode, explicitBell, side || !!e.target?.side]
    fallback ??= { eq, prefix: prefix.slice(), loadShape, index: null }
    if (!mode || bands || (!side && (row.sides || e.target?.side))) continue
    const indexFor = (v: SetRow) => {
      if (v.done !== true || typeof v.r !== 'number' || v.r <= 0 || row.adpUnverified === true || v.adpUnverified === true ||
        (v.w === 0 && v.adpZero !== true && e.planned?.policy === 'adp') ||
        setType(v) !== 'straight' || v.cluster || isWarmupRow(v) || modeForSet(v, e.target) !== 'reps' ||
        loadMode(e, ex, v) !== mode) return null
      const load = mode === 'bodyweight'
        ? bodyLoadOf(ex)?.share === 1 ? priorBodyweight(S, massLookup) : null
        : effectiveLoad(S, massLookup, v, mode)
      const fraction = nuzzoFraction(v.r + 2, curveFor(ex))
      return load && fraction && Number.isFinite(load / fraction) ? load / fraction : null
    }
    const first = indexFor(limbs[0]!)
    const second = side ? indexFor(limbs[1]!) : first
    if (first !== null && second !== null) return { eq, prefix, loadShape, index: (first + second) / 2 }
  }
  return fallback
}

interface Chain {
  id: string; name: string; eq?: string
  place: ReturnType<typeof entryContext>; gym: string | null
  muscles: string[]; shape: string; points: Point[]
  knownBrand: string; knownFirst?: boolean
}

/** All values are in the profile's stored unit, including exercises pinned to another display unit. */
export function strengthTrends(S: State, months: number, today: Date) {
  const year = today.getFullYear(), month = today.getMonth()
  const end = +new Date(year, month, today.getDate() + 1)
  const last = new Date(year, month - months + 1, 0).getDate()
  const start = months ? +new Date(year, month - months, Math.min(today.getDate(), last)) : -Infinity
  const sessions = (S.workouts || []).map(w => ({ w, at: workoutAt(w) }))
    .filter(({ w, at }) => at >= start && at < end &&
      (!S.active?.id || w.id !== S.active.id || w.id === S.active.editingWorkoutId))
    .sort((a, b) => b.at - a.at)
  const chains = new Map<string, Chain>()
  for (const { w, at } of sessions) {
    const massLookup = workoutForMassLookup(w)
    // Pick once per session, in logged order. Prefer a measurable occurrence to a missing load.
    const picked = new Map<string, { chain: Chain; index: number | null; brand: string; first?: boolean }>()
    for (const e of w.entries || []) {
      if (!e?.id || entryExcluded(w, e)) continue
      const ex = exerciseOf(e.id) || { ...e, ...e.muscleSnapshot }
      const canonical = canonicalExId(e.id)
      // A custom may shadow the destination while an old drawing still names the built-in.
      const id = canonical !== e.id && exerciseOf(canonical) !== ex ? e.id : canonical
      if (picked.get(id)?.index != null) continue
      const chain = chains.get(id)
      const first = typeof e.planned?.first === 'boolean' ? e.planned.first : undefined
      const place = entryContext(w, e)
      const brand = place.brand.toLocaleLowerCase()
      if (chain) {
        if (first !== undefined && chain.knownFirst !== undefined && first !== chain.knownFirst) continue
        if (brand && chain.knownBrand && brand !== chain.knownBrand) continue
        const sameGym = place.gym === chain.place.gym
        const samePlace = isGymSplit(S, id)
          ? matchesContext(place, chain.place) || (sameGym && !place.brand && !chain.place.brand)
          : sameGym && brand === chain.knownBrand
        if (!samePlace) continue
      }
      const sample = firstObservation(S, massLookup, e, ex)
      if (!sample) continue
      const shape = JSON.stringify([sample.eq, ...sample.loadShape, isBackoff(e.target), sample.prefix, entryRoutineId(w, e)])
      if (chain && shape !== chain.shape) continue
      if (sample.index !== null || !picked.has(id)) picked.set(id, {
        chain: chain || { id, name: ex.n || id, eq: sample.eq, place, gym: w.gym?.name || place.gym,
          muscles: primaryGroupsOf(ex), shape, points: [], knownBrand: '' },
        index: sample.index, brand, first,
      })
    }
    // An observed but unmeasurable new context must not resurrect an older machine.
    for (const [id, { chain, index, brand, first }] of picked) {
      if (index !== null) chain.points.push({ at, index })
      // A missing label can match known evidence, but cannot bridge two conflicting labels.
      chain.knownBrand ||= brand
      chain.knownFirst ??= first
      chains.set(id, chain)
    }
  }
  const exercises = [...chains.values()].map(chain => {
    chain.points.reverse()
    return { ...chain, ...endpoints(chain.points) }
  })
  return [...MUSCLES, ''].flatMap(muscle => {
    const rows = exercises.filter(e => muscle ? e.muscles.includes(muscle) : !e.muscles.length)
    const values = rows.flatMap(e => e.change === null ? [] : [e.change])
    return rows.length ? [{ muscle, rows, valid: values.length, change: muscle && values.length >= 2
      ? values.reduce((a, b) => a + b, 0) / values.length : null }] : []
  })
}
