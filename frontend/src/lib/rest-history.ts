import { isSideSet } from './workout-model.js'
import { setSpanAt } from './history.js'
import { pausedBetween, pauseSpans } from './workout-pause.js'

export type RestPlan = { at: number; sec: number }

type Tick = { at?: number; done?: boolean }
type Set = Tick & { sides?: { L: Tick; R: Tick }; restPlan?: RestPlan | null }
type Workout = {
  entries?: { sets?: Set[] }[]
  pauses?: { from: number; to: number }[]
  restUndos?: number[]
  circuits?: unknown[]
}

export const validTick = (at: unknown): at is number => typeof at === 'number' && Number.isSafeInteger(at) && at > 0
export const validRestPlan = (sec: unknown): sec is number => typeof sec === 'number' && Number.isFinite(sec) && sec >= 0

const laterTick = (L: Tick, R: Tick) => validTick(L.at) && validTick(R.at) ? Math.max(L.at, R.at) : null

// A pair can be one reps row or a native timed L/R span. Incomplete pairs are not completions.
export function restCompletion(sets: Set[], i: number) {
  const [setIdx, count] = setSpanAt(sets, i)
  const set = sets[setIdx]
  if (!set) return
  if (count === 2) {
    const other = sets[setIdx + 1]
    if (set.done !== true || other?.done !== true) return
    const at = laterTick(set, other)
    const ambiguous = set.at === other.at || set.restPlan === null || other.restPlan === null
    return { setIdx, at, plan: ambiguous ? null : (set.at === at ? set : other).restPlan }
  }
  if (isSideSet(set) && set.sides) {
    const { L, R } = set.sides
    if (L.done !== true || R.done !== true) return
    return { setIdx, at: laterTick(L, R), plan: set.restPlan }
  }
  if (set.done === true) return { setIdx, at: validTick(set.at) ? set.at : null, plan: set.restPlan }
}

export function restCompletions(workout: Workout) {
  return (workout.entries ?? []).flatMap(({ sets = [] }, entryIdx) =>
    sets.flatMap((_, i) => {
      const tick = restCompletion(sets, i)
      return tick?.setIdx === i ? [{ ...tick, entryIdx }] : []
    }))
}

export function restIntervals(workout: Workout) {
  if (workout.circuits?.length) return []
  const ticks = restCompletions(workout)
  const timed = ticks.filter((tick): tick is typeof tick & { at: number } => tick.at !== null)
  // An unplaced completion could fall inside any otherwise adjacent pair.
  const unplaced = timed.length !== ticks.length
  timed.sort((a, b) => a.at - b.at)
  const spans = pauseSpans(workout)
  const undos = Array.isArray(workout.restUndos) ? workout.restUndos.filter(validTick) : []
  return timed.slice(1).flatMap((to, i) => {
    const from = timed[i]
    if (!from || from.at === to.at || timed[i - 1]?.at === from.at || timed[i + 2]?.at === to.at) return []
    const actual = (to.at - from.at) / 1000
    const planned = !unplaced && from.plan?.at === from.at && validRestPlan(from.plan.sec) ? from.plan.sec : null
    const interrupted = to.plan === null || pausedBetween(spans, from.at, to.at) > 0
      || undos.some(at => from.at <= at && at <= to.at)
    return [{ from, to, actual, planned, delta: planned === null || interrupted ? null : actual - planned }]
  })
}
