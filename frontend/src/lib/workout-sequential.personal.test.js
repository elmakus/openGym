// Sequential ordinary work logging (Q10/13-14/17-18/23/27-34): the shared predicate the Cards,
// List, Compact, Focus, watch, widget and notification paths all read. Warm-ups and completed
// rows stay editable; only a later unfinished ordinary set is gated.
import { describe, expect, it } from 'vitest'
import { setRowBlocked as workRowLocked } from './workout-controls.js'

const row = (over = {}) => ({ w: 60, r: 5, done: false, ...over })
const sideRow = over => row({
  sides: { L: { w: 20, r: 5, done: false }, R: { w: 20, r: 5, done: false } },
  ...over,
})
const timedPair = () => [row({ side: 'L', sec: 30 }), row({ side: 'R', sec: 30 })]
const live = (sets, mode = 'reps') => ({ id: 'w', cur: 0, entries: [{ id: 'ex', target: { mode }, sets }] })
const at = (sets, i, side) => workRowLocked(live(sets), 0, i, side)

describe('workRowLocked: ordinary work sets', () => {
  it('opens only the earliest unfinished work row and relocks the rest', () => {
    const sets = [row(), row(), row()]
    expect([0, 1, 2].map(i => at(sets, i))).toEqual([false, true, true])
  })

  it('moves the open row as the earlier one is completed, and keeps completed rows correctable', () => {
    const sets = [row({ done: true }), row(), row({ done: true })]
    expect([0, 1, 2].map(i => at(sets, i))).toEqual([false, false, false])
    expect(at([row(), row({ done: true })], 1)).toBe(false)
    expect(at([row(), row()], 1)).toBe(true)
  })

  it('undoing an earlier row relocks later unfinished rows without touching later completed ones', () => {
    const before = [row({ done: true }), row(), row({ done: true })]
    expect([0, 1, 2].map(i => at(before, i))).toEqual([false, false, false])
    const undone = [row(), row(), row({ done: true })]
    expect([0, 1, 2].map(i => at(undone, i))).toEqual([false, true, false])
    expect(undone[2].done).toBe(true)
  })
})

describe('workRowLocked: warm-ups and modes', () => {
  it('never gates a warm-up, and lets ordinary work start while a warm-up is unfinished', () => {
    const sets = [row({ phase: 'warmup' }), row(), row({ phase: 'warmup' }), row()]
    expect([0, 1, 2, 3].map(i => at(sets, i))).toEqual([false, false, false, true])
  })

  it('applies the same order to timed and distance work rows', () => {
    expect(workRowLocked(live([{ sec: 30 }, { sec: 30 }], 'time'), 0, 1)).toBe(true)
    expect(workRowLocked(live([{ m: 20, w: 40 }, { m: 20, w: 40 }], 'distance'), 0, 1)).toBe(true)
  })

  it('leaves the history editor, backfill and the practice tour ungated', () => {
    const sets = [row(), row()]
    expect(workRowLocked({ ...live(sets), editingWorkoutId: 'saved' }, 0, 1)).toBe(false)
    expect(workRowLocked({ ...live(sets), backfill: true }, 0, 1)).toBe(false)
    expect(workRowLocked({ ...live(sets), tour: true }, 0, 1)).toBe(false)
    expect(workRowLocked(null, 0, 0)).toBe(false)
  })
})

describe('workRowLocked: bilateral pairs', () => {
  it('opens both limbs of the earliest pair, and the next row only after both are done', () => {
    const sets = [sideRow(), row()]
    expect(at(sets, 0, 'L')).toBe(false)
    expect(at(sets, 0, 'R')).toBe(false)
    const oneLimb = [sideRow({ sides: { L: { w: 20, r: 5, done: true }, R: { w: 20, r: 5, done: false } } }), row()]
    expect(at(oneLimb, 0, 'L')).toBe(false)
    expect(at(oneLimb, 0, 'R')).toBe(false)
    expect(at(oneLimb, 1)).toBe(true)
    const both = [sideRow({ sides: { L: { w: 20, r: 5, done: true }, R: { w: 20, r: 5, done: true } } }), row()]
    expect(at(both, 1)).toBe(false)
  })

  it('keeps a completed limb of a later row correctable while its unfinished limb stays locked', () => {
    const sets = [row(), sideRow({ sides: { L: { w: 20, r: 5, done: true }, R: { w: 20, r: 5, done: false } } })]
    expect(at(sets, 1, 'L')).toBe(false)
    expect(at(sets, 1, 'R')).toBe(true)
    expect(at(sets, 1)).toBe(true)
  })

  it('treats a native timed L/R pair as one set for both limbs', () => {
    const sets = [...timedPair(), row()]
    expect(at(sets, 0)).toBe(false)
    expect(at(sets, 1)).toBe(false)
    expect(at(sets, 2)).toBe(true)
    const half = [...timedPair(), row()]
    half[0].done = true
    expect(at(half, 1)).toBe(false)
    expect(at(half, 2)).toBe(true)
    half[1].done = true
    expect(at(half, 2)).toBe(false)
  })
})
