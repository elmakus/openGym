// @vitest-environment happy-dom
// The Android notification / Live Activity path for shared unilateral weight: − + on an open
// pair changes both limbs, and an adjustment that arrives after either limb was completed is
// acknowledged but changes neither load. Snapshot replay still writes only the side it names.
import { beforeEach, describe, expect, it } from 'vitest'
import { applyAdjust, applyLiveEvents, applyLiveSnapshot, _resetLiveActivity } from './live-activity.js'
import { syncSideAggregate } from './workout-model.js'

const side = (w, over = {}) => ({ w, r: 4, done: false, ...over })
const row = (over = {}) => syncSideAggregate({ sid: 'pair', r: 8, sides: { L: side(20), R: side(20) }, ...over })
const active = (sets, over = {}) => ({ id: 'w1', cur: 0, entries: [{ id: '0190', target: { mode: 'reps', side: true }, sets, ...over }] })
const state = (sets, over = {}) => ({ unit: 'kg', active: active(sets, over) })
const store = s => ({ S: s, update: fn => fn(s) })

beforeEach(() => { localStorage.clear(); _resetLiveActivity() })

describe('live weight controls', () => {
  it('applies one shared weight to both open limbs', () => {
    const s = state([row()])
    expect(applyAdjust(s, 0, 0, 'w', 27.5)).toBe(true)
    expect(s.active.entries[0].sets[0].sides).toMatchObject({
      L: { w: 27.5, r: 4, done: false, weightOrigin: 'manual' },
      R: { w: 27.5, r: 4, done: false, weightOrigin: 'manual' },
    })
  })

  it('rejects a shared weight edit once either limb is done', () => {
    const s = state([row({ sides: { L: side(20, { done: true }), R: side(20) } })])
    expect(applyAdjust(s, 0, 0, 'w', 30)).toBe(false)
    expect(s.active.entries[0].sets[0].sides).toMatchObject({ L: { w: 20, done: true }, R: { w: 20, done: false } })
  })

  it('acks a queued weight adjustment after a side was completed without changing either load', () => {
    const s = state([row({ sides: { L: side(20, { done: true }), R: side(20) } })])
    const ev = { id: 'late', type: 'adjust', wid: 'w1', exId: '0190', sid: 'pair', entryIdx: 0, setIdx: 0, field: 'w', value: 30, at: 1000 }
    expect(applyLiveEvents([ev], () => store(s))).toEqual(['late'])
    expect(s.active.entries[0].sets[0].sides).toMatchObject({ L: { w: 20, done: true }, R: { w: 20, done: false } })
  })

  it('applies a queued weight adjustment to both limbs while the pair is open', () => {
    const s = state([row()])
    const ev = { id: 'open', type: 'adjust', wid: 'w1', exId: '0190', sid: 'pair', entryIdx: 0, setIdx: 0, field: 'w', value: 30, at: 1000 }
    expect(applyLiveEvents([ev], () => store(s))).toEqual(['open'])
    expect(s.active.entries[0].sets[0].sides).toMatchObject({ L: { w: 30 }, R: { w: 30 } })
  })
})

describe('snapshot replay', () => {
  it('keeps the completed limb and writes only the open limb it names', () => {
    const s = state([row({ sides: { L: side(20, { done: true }), R: side(20) } })], { planned: { policy: 'adp' } })
    expect(applyLiveSnapshot(s, 0, 0, { u: 'kg', side: 'R', L: { w: 20, r: 4, d: true }, R: { w: 25, r: 4 } }, 'R')).toBe(true)
    expect(s.active.entries[0].sets[0].sides).toMatchObject({ L: { w: 20, r: 4, done: true }, R: { w: 25, r: 4, done: false } })
  })
})
