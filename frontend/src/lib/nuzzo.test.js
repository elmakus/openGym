import { describe, expect, it } from 'vitest'
import { estimateRepsAtLoad, nuzzoFraction, nuzzoReps } from './nuzzo.ts'

describe('Nuzzo repetition estimates', () => {
  it.each([
    ['general', 87.79, 17.11, 3.28, 14.4721],
    ['bench', 127.49, 16.59, 2.59, 14.2762],
    ['leg', 100.30, 22.59, 7.04, 13.4980],
  ])('uses the %s curve and its inverse', (curve, low, mid, high, forecast) => {
    expect(nuzzoReps(0.15, curve)).toBe(low)
    expect(nuzzoReps(0.65, curve)).toBe(mid)
    expect(nuzzoReps(0.95, curve)).toBe(high)
    expect(nuzzoReps(1, curve)).toBe(1)
    expect(nuzzoFraction(low, curve)).toBe(0.15)
    expect(nuzzoFraction(mid, curve)).toBeCloseTo(0.65, 12)
    expect(nuzzoFraction(1, curve)).toBe(1)
    expect(estimateRepsAtLoad(15, 60, 65, curve)).toBeCloseTo(forecast, 4)
    for (let percent = 15; percent <= 100; percent++) {
      const p = percent / 100
      expect(nuzzoFraction(nuzzoReps(p, curve), curve)).toBeCloseTo(p, 12)
    }
  })

  it('keeps exact transformed endpoints despite floating-point roundoff', () => {
    expect(estimateRepsAtLoad(3, 248.25, 276.25)).toBe(1)
    expect(estimateRepsAtLoad(11, 99.5, 20.25)).toBe(87.79)
    expect(estimateRepsAtLoad(3, 248.25, 276.26)).toBeNull()
    expect(estimateRepsAtLoad(11, 99.5, 20.24)).toBeNull()
    expect(nuzzoReps(1 + Number.EPSILON)).toBeNull()
    expect(nuzzoReps(0.15 - Number.EPSILON)).toBeNull()
  })

  it('uses actual reps plus two at the same load without converting', () => {
    expect(estimateRepsAtLoad(12, 60, 60)).toBe(14)
    expect(estimateRepsAtLoad(100, 60, 60)).toBe(102)
  })

  it('models comparable effective assisted loads', () => {
    expect(estimateRepsAtLoad(12, 90 - 30, 90 - 25)).toBeCloseTo(10.9989, 4)
  })

  it('uses the general curve by default and never extrapolates', () => {
    expect(nuzzoReps(0.5, 'unknown')).toBe(nuzzoReps(0.5))
    expect(nuzzoReps(0.14999)).toBeNull()
    expect(nuzzoReps(1.00001)).toBeNull()
    expect(nuzzoFraction(88)).toBeNull()
    expect(nuzzoFraction(0.99)).toBeNull()
    expect(estimateRepsAtLoad(15, 60, 120)).toBeNull()
    expect(estimateRepsAtLoad(15, 60, 1)).toBeNull()
  })

  it.each([0, -1, null, undefined, NaN, Infinity])('rejects invalid observation/load %s', bad => {
    expect(estimateRepsAtLoad(bad, 60, 65)).toBeNull()
    expect(estimateRepsAtLoad(12, bad, 65)).toBeNull()
    expect(estimateRepsAtLoad(12, 60, bad)).toBeNull()
  })
})
