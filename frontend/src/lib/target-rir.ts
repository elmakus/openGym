// Prescribed effort belongs to the plan, never to the rating of a logged set.
import { fmtNum } from './format.js'

export interface TargetRir {
  rirMin: number
  rirMax: number
}

/** An optional pair, or null. Zero is a target; a partial or invalid pair is not. */
export function targetRirOf(value: unknown): TargetRir | null {
  if (!value || typeof value !== 'object' || !('rirMin' in value) || !('rirMax' in value)) return null
  const { rirMin, rirMax } = value
  if (typeof rirMin !== 'number' || typeof rirMax !== 'number' ||
      !Number.isFinite(rirMin) || !Number.isFinite(rirMax) ||
      rirMin < 0 || rirMax > 10 || rirMin > rirMax) return null
  return { rirMin, rirMax }
}

/** Display the plan in the preferred scale, without changing what is stored. */
export function targetRirLabel(value: unknown, scale: string): string {
  const goal = targetRirOf(value)
  if (!goal) return ''
  const rpe = scale === 'rpe'
  const min = rpe ? 10 - goal.rirMax : goal.rirMin
  const max = rpe ? 10 - goal.rirMin : goal.rirMax
  return (rpe ? 'RPE' : 'RIR') + ' ' + fmtNum(min) + (min === max ? '' : '–' + fmtNum(max))
}

/** ADP row cue: the first work set aims at the upper bound, later work sets at the lower one. */
export function adpRirCueLabel(value: unknown, scale: string, first: boolean): string {
  const goal = targetRirOf(value)
  if (!goal) return ''
  const v = first ? goal.rirMax : goal.rirMin
  const label = targetRirLabel({ rirMin: v, rirMax: v }, scale)
  return first ? label : label.replace(' ', scale === 'rpe' ? ' ≤ ' : ' ≥ ')
}
