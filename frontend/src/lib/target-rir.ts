// Prescribed effort belongs to the plan, never to the rating of a logged set.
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
