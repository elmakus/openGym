// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { patchSetIn, applyEvents, bindWatchActions, _resetWatchSync } from './watch-sync.js'
import { applyWidgetSet } from './widget-logger.js'
import { stampAdpAnchor } from './progression.js'

const state = (side = null) => {
  const actual = { w: 50, r: 12, done: false, adpReps: { manual: true } }
  return { unit: 'kg', active: { id: 'w', entries: [{
    id: '0025', planned: { policy: 'adp', adpGoal: null, reps: 12, repsMin: 8 },
    sets: [side ? { sid: 'a', w: 50, r: 20, done: false, repEntered: { [side]: true }, sides: {
      L: side === 'L' ? actual : { w: 50, r: 8, done: true },
      R: side === 'R' ? actual : { w: 50, r: 8, done: true },
    } } : { ...actual, sid: 'a', repEntered: { set: true } }],
  }] } }
}
const loc = { wid: 'w', exId: '0025', sid: 'a', entryIdx: 0, setIdx: 0 }
const fields = { w: 50, r: 0, unit: 'kg', done: true, at: 5 }
const row = s => s.active.entries[0].sets[0]

it.each([null, 'L', 'R'])('ADP uses the explicit phone rep count retained by a delayed blank tick (%s)', side => {
  const S = state(side)
  expect(patchSetIn(S, { ...loc, ...(side ? { side } : {}) }, fields, null, { blankR: true })).toBe(true)
  const actual = side ? row(S).sides[side] : row(S)
  expect(actual).toMatchObject({ w: 50, r: 12, done: true })
  expect(actual).not.toHaveProperty('adpUnverified')
})
it('mounted watch dispatch supplies the explicit rep count retained by the blank tick', () => {
  const S = state()
  const setDone = vi.fn()
  _resetWatchSync()
  try {
    bindWatchActions({ setDone })
    applyEvents([{ ...loc, ...fields, id: 'e', type: 'setDone', blankR: true }], () => ({ S }))
    expect(setDone).toHaveBeenCalledWith(0, 0, expect.objectContaining({ w: 50, r: 12 }))
  } finally { _resetWatchSync() }
})
it('does not qualify an incomplete ordinary tick merely because the row contains an inherited rep hint', () => {
  const S = state()
  delete row(S).repEntered
  delete row(S).adpReps
  patchSetIn(S, loc, { w: 50, unit: 'kg', done: true, at: 5 })
  expect(row(S)).toMatchObject({ done: true, r: 12, adpUnverified: true })
})
it('a captured untouched blank is zero actual reps, never the stored hint', () => {
  const S = state()
  delete row(S).repEntered
  delete row(S).adpReps
  patchSetIn(S, loc, fields, null, { blankR: true })
  expect(row(S)).toMatchObject({ done: true, r: 0 })
  stampAdpAnchor(S.active.entries[0])
  expect(row(S).adpAnchor).not.toBe(true)
})
it('a widget blank tick preserves explicitly entered reps and complete evidence', () => {
  const S = state()
  expect(applyWidgetSet(S, { ...loc, ...fields, blankR: ['set'] })).toBe(true)
  expect(row(S)).toMatchObject({ done: true, w: 50, r: 12 })
  expect(row(S)).not.toHaveProperty('adpUnverified')
})
