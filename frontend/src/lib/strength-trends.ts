import type { State, Entry, Workout, SetRow } from '../types/model.ts'
import { entryExcluded, entryRoutineId, workoutAt } from './history.js'
import { exerciseOf } from './exercises.js'
import { bodyLoadOf } from './bw-load.js'
import { entryAs, entryDbLoad, isBellEx } from './dumbbells.js'
import { entryContext, isGymSplit, matchesContext } from './gym-split.js'
import { isSideSet, isWarmupRow, modeForSet, setType } from './workout-model.js'
import { curveFor, effectiveLoad, hasBands, loadMode, priorBodyweight, workShape } from './reps-forecast.ts'
import { nuzzoFraction } from './nuzzo.ts'
import { MUSCLES, primaryGroupsOf } from './muscles.js'
import { isBackoff } from './backoff.js'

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

// Allow machine rounding at the inclusive boundary after scaling the ratio by 100.
const threshold = 2 - 100 * Number.EPSILON
export const trendStatus = (change: number) => change >= threshold ? 'Rising' : change <= -threshold ? 'Falling' : 'Stable'

interface Exercise { eq?: string; n?: string }

function firstObservation(S: State, w: Workout, entry: Entry, ex: Exercise) {
  const explicitBell = isBellEx(ex) && entryDbLoad(entry) !== 'as'
  const e = explicitBell ? entryAs(entry, 'each') as Entry : entry
  let ordinary = 0
  let fallback
  for (const row of e.sets || []) {
    if (isWarmupRow(row) || setType(row) !== 'straight' || modeForSet(row, e.target) !== 'reps') continue
    const ordinal = ordinary++ // workShape counts ordinary row positions, including unfinished rows.
    if (row.cluster) continue
    const side = isSideSet(row)
    const limbs = side ? [row.sides!.L, row.sides!.R] : [row]
    if (!limbs.some(v => v.done === true && typeof v.r === 'number' && v.r > 0)) continue
    const mode = loadMode(e, ex, limbs[0]!)
    const bands = limbs.some(v => hasBands({}, e, row, v))
    const loadShape = [bands ? 'bands' : mode, explicitBell, side || !!e.target?.side]
    fallback ??= { ordinal, loadShape, index: null }
    if (!mode || bands || (!side && (row.sides || e.target?.side))) continue
    const indexFor = (v: SetRow) => {
      if (v.done !== true || typeof v.r !== 'number' || v.r <= 0 || row.adpUnverified === true || v.adpUnverified === true ||
        (v.w === 0 && v.adpZero !== true && e.planned?.policy === 'adp') ||
        setType(v) !== 'straight' || v.cluster || isWarmupRow(v) || modeForSet(v, e.target) !== 'reps' ||
        loadMode(e, ex, v) !== mode) return null
      const load = mode === 'bodyweight'
        ? bodyLoadOf(ex)?.share === 1 ? priorBodyweight(S, w) : null
        : effectiveLoad(S, w, v, mode)
      const fraction = nuzzoFraction(v.r + 2, curveFor(ex))
      return load && fraction && Number.isFinite(load / fraction) ? load / fraction : null
    }
    const first = indexFor(limbs[0]!)
    const second = side ? indexFor(limbs[1]!) : first
    if (first !== null && second !== null) return { ordinal, loadShape, index: (first + second) / 2 }
  }
  return fallback
}

function chainFor(w: Workout, e: Entry, ex: Exercise, shape: string) {
  const place = entryContext(w, e)
  return { id: e.id, name: ex.n || e.id, eq: ex.eq, place, gym: w.gym?.name || place.gym,
    muscles: primaryGroupsOf(ex), shape, points: [] as Point[] }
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
  const chains = new Map<string, ReturnType<typeof chainFor>>()
  for (const { w, at } of sessions) {
    // Pick once per session, in logged order. Prefer a measurable occurrence to a missing load.
    const picked = new Map<string, { chain: ReturnType<typeof chainFor>; index: number | null }>()
    for (const e of w.entries || []) {
      if (!e?.id || picked.get(e.id)?.index != null || entryExcluded(w, e)) continue
      const ex = exerciseOf(e.id) || { ...e, ...e.muscleSnapshot }
      const chain = chains.get(e.id)
      if (chain) {
        const place = entryContext(w, e)
        const sameGym = place.gym === chain.place.gym
        const samePlace = isGymSplit(S, e.id)
          ? matchesContext(place, chain.place) || (sameGym && !place.brand && !chain.place.brand)
          : sameGym && place.brand.toLocaleLowerCase() === chain.place.brand.toLocaleLowerCase()
        if (!samePlace) continue
      }
      const sample = firstObservation(S, w, e, ex)
      if (!sample) continue
      const shape = JSON.stringify([ex.eq, ...sample.loadShape, isBackoff(e.target), workShape(e, sample.ordinal), entryRoutineId(w, e)])
      if (chain && shape !== chain.shape) continue
      if (sample.index !== null || !picked.has(e.id)) picked.set(e.id, {
        chain: chain || chainFor(w, e, ex, shape), index: sample.index,
      })
    }
    // An observed but unmeasurable new context must not resurrect an older machine.
    for (const [id, { chain, index }] of picked) {
      if (index !== null) chain.points.push({ at, index })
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
