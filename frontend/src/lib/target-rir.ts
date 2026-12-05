// Prescribed effort belongs to the plan, never to the rating of a logged set.
import { localiseNumber } from './number-input.js'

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

// Keep the stored number's significant digits in plain decimal, then use the UI's separator.
const plainDecimal = new Intl.NumberFormat('en', { maximumSignificantDigits: 17 })
function boundLabel(rir: number, rpe: boolean): string {
  const text = plainDecimal.format(rir + 0)
  if (!rpe) return localiseNumber(text)
  const [whole, fraction] = text.split('.')
  if (!fraction) return String(10 - rir)
  // Complement the decimal digits: binary subtraction can turn two different RIR aims into RPE 10.
  const remaining = 10n ** BigInt(fraction.length) - BigInt(fraction)
  return localiseNumber(`${9 - Number(whole)}.${String(remaining).padStart(fraction.length, '0')}`)
}

/** Display the plan in the preferred scale, without changing what is stored. */
export function targetRirLabel(value: unknown, scale: string): string {
  const goal = targetRirOf(value)
  if (!goal) return ''
  const rpe = scale === 'rpe'
  const first = rpe ? goal.rirMax : goal.rirMin
  const last = rpe ? goal.rirMin : goal.rirMax
  return (rpe ? 'RPE ' : 'RIR ') + boundLabel(first, rpe) + (first === last ? '' : '–' + boundLabel(last, rpe))
}

/** ADP row cue: the first work set aims at the upper bound, later work sets at the lower one. */
export function adpRirCueLabel(value: unknown, scale: string, first: boolean): string {
  const goal = targetRirOf(value)
  if (!goal) return ''
  const v = first ? goal.rirMax : goal.rirMin
  const label = targetRirLabel({ rirMin: v, rirMax: v }, scale)
  return first ? label : label.replace(' ', scale === 'rpe' ? ' ≤ ' : ' ≥ ')
}
