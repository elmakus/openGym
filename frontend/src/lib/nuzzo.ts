// Nuzzo et al., Sports Med 54:303–321 (2024), doi:10.1007/s40279-023-01937-7,
// Figs. 2–4. Mean repetitions at 15–95% 1RM in 5% steps; 100%/1 is the
// definitional endpoint, not a fitted point. Linear interpolation, no extrapolation.
const CURVES: Record<string, number[]> = {
  general: [87.79, 72.75, 60.48, 50.50, 42.37, 35.75, 30.37, 25.99, 22.43, 19.53, 17.11, 14.80, 12.37, 9.75, 7.15, 4.94, 3.28, 1],
  bench: [127.49, 100.02, 78.88, 62.62, 50.10, 40.45, 33.01, 27.25, 22.79, 19.34, 16.59, 14.08, 11.51, 8.82, 6.23, 4.11, 2.59, 1],
  leg: [100.30, 87.62, 76.41, 66.47, 57.67, 49.87, 42.96, 36.86, 31.47, 26.74, 22.59, 18.96, 15.79, 13.05, 10.69, 8.69, 7.04, 1],
}

const curveOf = (curve: string): number[] => CURVES[curve] || CURVES.general!

export function nuzzoFraction(reps: number, curve = 'general'): number | null {
  const points = curveOf(curve)
  if (!Number.isFinite(reps) || reps < 1 || reps > points[0]!) return null
  for (let i = 1; i < points.length; i++) {
    if (reps >= points[i]!) {
      const within = (points[i - 1]! - reps) / (points[i - 1]! - points[i]!)
      return (15 + 5 * (i - 1 + within)) / 100
    }
  }
  return null
}

export function nuzzoReps(fraction: number, curve = 'general'): number | null {
  if (!Number.isFinite(fraction) || fraction < 0.15 || fraction > 1) return null
  const points = curveOf(curve)
  if (fraction === 1) return 1
  const position = (fraction * 100 - 15) / 5
  const i = Math.floor(position)
  return points[i]! + (points[i + 1]! - points[i]!) * (position - i)
}

// Loads must already represent comparable positive effective resistance in the same unit.
// The two-rep reserve is an assumption, never a recorded effort rating.
export function estimateRepsAtLoad(actualReps: number, oldLoad: number, newLoad: number, curve = 'general'): number | null {
  if (![actualReps, oldLoad, newLoad].every(value => Number.isFinite(value) && value > 0)) return null
  const capacity = actualReps + 2
  if (oldLoad === newLoad) return capacity
  const fraction = nuzzoFraction(capacity, curve)
  if (fraction === null) return null
  const next = fraction * (newLoad / oldLoad)
  // Allow rounding at the endpoints, not extrapolation beyond the model.
  if (next < 0.15 - Number.EPSILON || next > 1 + Number.EPSILON) return null
  return nuzzoReps(Math.max(0.15, Math.min(1, next)), curve)
}
