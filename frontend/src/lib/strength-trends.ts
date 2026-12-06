import type { State, Entry, Workout, SetRow } from '../types/model.ts'
import { entryExcluded, workoutAt, workoutDay } from './history.js'
import { isoOf } from './format.js'
import { exerciseOf, isBuiltinEx, isOneLimb } from './exercises.js'
import { bodyLoadOf, recordedAdpBw } from './bw-load.js'
import { readingAt } from './weigh-ins.js'
import { entryAs, entryDbLoad, isBellEx } from './dumbbells.js'
import { hasCompletedWork, isSideSet, isWarmupRow, modeForSet, setType } from './workout-model.js'
import { curveFor, forecastStart, loadMode, priorBodyweight } from './reps-forecast.ts'
import { nuzzoFraction } from './nuzzo.ts'
import { MUSCLES, primaryGroupsOf } from './muscles.js'
import { setBandsOf } from './bands.js'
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
  if (!Number.isFinite(w.start)) return w
  const start = forecastStart(w)
  let cutoff = start
  // Moving a workout to a later date retains its old ticks.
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

function trendLoad(ex: Exercise, mode: NonNullable<ReturnType<typeof loadMode>>, weight: SetRow['w'], bodyweight: () => number | null) {
  if (mode === 'bodyweight') return bodyLoadOf(ex)?.share === 1 ? bodyweight() ?? 'missingBodyweight' : null
  if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) return null
  if (mode === 'external') return weight
  const mass = bodyweight()
  if (mass === null) return 'missingBodyweight'
  if (mode === 'weighted-body') return mass + weight
  const net = mass - weight
  // Remove subtraction noise at stored load precision without rounding a positive load to zero.
  return Number(net.toFixed(EXACT_STORE)) || net
}

function firstObservation(entry: Entry, ex: Exercise, bodyweight: () => number | null) {
  if (entryDbLoad(entry) !== 'as' && !isBellEx(ex)) return
  const e = entryAs(entry, 'each') as Entry
  const needsPair = e.target?.side || (isBuiltinEx(ex) && isOneLimb(ex))
  const bandTarget = setBandsOf(e.target).length > 0
  const ordinary = (v: SetRow) => !isWarmupRow(v) && setType(v) === 'straight' && !v.cluster && modeForSet(v, e.target) === 'reps'
  let fallback
  for (const row of e.sets || []) {
    if (!hasCompletedWork(row) || !ordinary(row)) continue
    const side = isSideSet(row)
    const limbs = side ? [row.sides!.L, row.sides!.R] : [row]
    const bands = bandTarget || setBandsOf(row).length > 0 || (side && limbs.some(v => setBandsOf(v).length > 0))
    const mode = ex.eq && !bands ? loadMode(e, ex, limbs[0]!) : null
    const shape = { mode, side: side || !!e.target?.side } as const
    const indexFor = (v: SetRow) => {
      if (!mode || (!side && (row.sides || needsPair))) return null
      if (v.done !== true || typeof v.r !== 'number' || v.r <= 0 || row.adpUnverified === true || v.adpUnverified === true ||
        (v.w === 0 && v.adpZero !== true && e.planned?.policy === 'adp') ||
        (side && (!ordinary(v) || loadMode(e, ex, v) !== mode))) return null
      const fraction = nuzzoFraction(v.r + 2, curveFor(ex))
      if (!fraction) return null
      const load = trendLoad(ex, mode, v.w, bodyweight)
      if (load === 'missingBodyweight') return load
      return load !== null && load > 0 && Number.isFinite(load / fraction) ? load / fraction : null
    }
    const first = indexFor(limbs[0]!)
    const second = side ? indexFor(limbs[1]!) : first
    if (typeof first === 'number' && typeof second === 'number') return { ...shape, value: (first + second) / 2 }
    const gap: Gap = first === 'missingBodyweight' && first === second ? 'missingBodyweight' : 'incomparable'
    fallback ??= { ...shape, value: gap }
  }
  return fallback
}

interface Chain {
  id: string; catalogue: Exercise; muscles: string[]
  mode: ReturnType<typeof loadMode>; side: boolean; points: Point[]; reasons: Set<Gap>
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
    let mass: number | null | undefined
    const bodyweight = () => {
      if (mass === undefined) mass = massFor(w)
      return mass
    }
    // Pick once per session, in logged order. Prefer a measurable occurrence to a missing load.
    const picked = new Map<string, { chain: Chain; value: number | Gap }>()
    const incompatible = new Set<Chain>()
    for (const e of w.entries || []) {
      if (!e?.id || entryExcluded(w, e)) continue
      const ex = exerciseOf(e.id)
      const id = ex?.id // Drawing aliases resolve to the same catalogue exercise.
      if (!id || typeof picked.get(id)?.value === 'number') continue
      const sample = firstObservation(e, ex, bodyweight)
      if (!sample) continue
      const { mode, side, value } = sample
      const chain = chains.get(id)
      if (chain && (mode !== chain.mode || side !== chain.side)) {
        incompatible.add(chain)
        continue
      }
      if (typeof value === 'number' || !picked.has(id)) picked.set(id, {
        chain: chain || { id, catalogue: ex, muscles: primaryGroupsOf(ex), mode, side, points: [], reasons: new Set() },
        value,
      })
    }
    // A rejected occurrence is a gap only if no comparable occurrence replaced it in that session.
    for (const chain of incompatible) if (!picked.has(chain.id)) chain.reasons.add('incomparable')
    for (const [id, { chain, value }] of picked) {
      if (typeof value === 'number') chain.points.push({ at, d, index: value })
      else chain.reasons.add(value)
      chains.set(id, chain)
    }
  }
  const exercises = [...chains.values()].map(chain => {
    const result = endpoints(chain.points.reverse())
    return { ...chain, ...result, reasons: result.change === null ? [...chain.reasons] : [] }
  })
  return [...MUSCLES, ''].flatMap(muscle => {
    const rows = exercises.filter(e => muscle ? e.muscles.includes(muscle) : !e.muscles.length)
    const values = rows.flatMap(e => e.change === null ? [] : [e.change])
    return rows.length ? [{ muscle, rows, valid: values.length, change: muscle && values.length >= 2
      ? values.reduce((a, b) => a + b, 0) / values.length : null }] : []
  })
}
