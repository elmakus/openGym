// @vitest-environment happy-dom
// RPE / RIR from the Apple Watch: the phone says which scale the profile logs, the watch's set
// page offers it, and the rating rides along on the setDone event into the set.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyEvents, bindWatchActions, bindWatchAppActions, effortFrom, ensureWatchSet, patchSetIn, watchExtras, _resetWatchSync } from './watch-sync.js'
import { stampAdpAnchor } from './progression.js'
import { buildCompletedWorkout } from './finish-workout.js'

beforeEach(() => { localStorage.clear(); _resetWatchSync() })
afterEach(() => _resetWatchSync())

describe('the accent on the watch', () => {
  it('sends a preset as the app draws it, and the user\'s own colour readable on black', () => {
    expect(watchExtras({ accent: 'sky' })).toMatchObject({ accent: '#0a84ff', onAccent: '#ffffff' })
    expect(watchExtras({})).toMatchObject({ accent: '#30d158', onAccent: '#000000' })
    const own = watchExtras({ accent: 'custom', accentCustom: '#000080' })
    expect(own.accent).toMatch(/^#[0-9a-f]{6}$/)
    expect(own.accent).not.toBe('#000080')       // navy would vanish into the black screen
    expect(own.onAccent).toMatch(/^#[0-9a-f]{6}$/)
  })
})

describe('the scale the watch is told about', () => {
  it('only a profile that tracks effort gets the effort tile', () => {
    expect(watchExtras({ effort: 'rpe' }).effort).toBe('rpe')
    expect(watchExtras({ effort: 'rir' }).effort).toBe('rir')
    // Timed holds that start by themselves: the watch's holds count in too, only when switched on.
    expect(watchExtras({ autoHolds: true }).autoHolds).toBe(true)
    expect('autoHolds' in watchExtras({})).toBe(false)
    expect(watchExtras({ showRir: true }).effort).toBe('rir')
    expect('effort' in watchExtras({ effort: 'none' })).toBe(false)
    expect('effort' in watchExtras({})).toBe(false)
  })
})

describe('the rating on a watch event', () => {
  it('takes RPE or RIR on the half-point grid and drops what does not hold up', () => {
    expect(effortFrom({ rpe: 8.5 })).toEqual({ rpe: 8.5 })
    expect(effortFrom({ rir: 2 })).toEqual({ rir: 2 })
    expect(effortFrom({ rpe: 7.74 })).toEqual({ rpe: 7.5 })
    expect(effortFrom({ rir: 0 })).toEqual({ rir: 0 })
    expect(effortFrom({ rpe: 11 })).toEqual({})
    expect(effortFrom({ rir: -1 })).toEqual({})
    expect(effortFrom({ rpe: 'x' })).toEqual({})
    expect(effortFrom({})).toEqual({})
  })

  it('goes to the workout screen\'s tick with the numbers', () => {
    const setDone = vi.fn()
    bindWatchActions({ setDone, finish: vi.fn() })
    const S = { active: { id: 'w', entries: [{ id: '0025', sets: [{ w: 60, r: 8, done: false }] }] } }
    applyEvents([{ id: 'e1', type: 'setDone', wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, at: 5, rpe: 9 }], () => ({ S }))
    expect(setDone).toHaveBeenCalledWith(0, 0, expect.objectContaining({ w: 60, r: 8, rpe: 9 }))
    applyEvents([{ id: 'e2', type: 'setDone', wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, at: 6 }], () => ({ S }))
    expect(setDone.mock.calls[1][2]).not.toHaveProperty('rpe')
  })

  it('lands in a workout already saved, and on a set rated on the phone only when it has none', () => {
    const patchSet = vi.fn()
    bindWatchAppActions({ start: vi.fn(), patchSet })
    const S = { active: null, workouts: [{ id: 'w-old', entries: [{ id: '0025', sets: [{ w: 60, r: 8, done: false }] }] }] }
    applyEvents([{ id: 'late', type: 'setDone', wid: 'w-old', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, at: 900, rir: 1 }], () => ({ S }))
    expect(patchSet.mock.calls[0][1]).toMatchObject({ done: true, rir: 1 })

    const s = { active: null, workouts: [{ id: 'w', entries: [{ id: '0025', sets: [{ w: 60, r: 8, done: true, at: 2000 }, { w: 60, r: 8, done: true, at: 2000, rpe: 7 }] }] }] }
    // the phone's edit is later: its numbers stay, the watch's rating fills the empty set
    patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0 }, { done: true, w: 50, r: 5, at: 1000, rpe: 9 }, vi.fn(), { ifNewer: 1000 })
    expect(s.workouts[0].entries[0].sets[0]).toEqual({ w: 60, r: 8, done: true, at: 2000, rpe: 9 })
    patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 1 }, { done: true, w: 50, r: 5, at: 1000, rpe: 9 }, vi.fn(), { ifNewer: 1000 })
    expect(s.workouts[0].entries[0].sets[1].rpe).toBe(7)
  })

  it('a per-side set keeps the rating on its side', () => {
    const s = { active: { id: 'w', entries: [{ id: '0025', sets: [{ w: 20, r: 8, done: false, sides: { L: { w: 20, r: 8, done: false }, R: { w: 20, r: 8, done: false } } }] }] } }
    patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0, side: 'L' }, { done: true, w: 20, r: 8, rir: 2 }, vi.fn())
    expect(s.active.entries[0].sets[0].sides.L).toMatchObject({ done: true, rir: 2 })
    expect(s.active.entries[0].sets[0].sides.R.rir).toBeUndefined()
  })
})

describe('ADP zero evidence in native watch messages', () => {
  const where = { wid: 'w', exId: '0017', entryIdx: 0, setIdx: 0 }
  const state = (row, policy = 'adp') => ({ workouts: [{ id: 'w', entries: [{ id: '0017', planned: { policy }, sets: [row] }] }] })
  const row = s => s.workouts[0].entries[0].sets[0]
  it('accepts only explicit numeric zero, preserves the same verified zero, rejects stale edits', () => {
    const s = state({ w: 20, r: 8, done: true, at: 1 })
    bindWatchAppActions({ patchSet: (loc, fields, opts) => patchSetIn(s, loc, fields, null, opts) })
    const send = (id, fields) => applyEvents([{ ...where, id, type: 'setDone', r: 8, ...fields }], () => ({ S: s }))
    send('default-zero', { w: 0, at: 2 })
    expect(row(s)).not.toHaveProperty('adpZero')
    send('explicit-zero', { w: 0, zeroEntered: true, at: 3 })
    expect(row(s)).toMatchObject({ w: 0, adpZero: true })
    expect(row(s)).not.toHaveProperty('zeroEntered')
    send('duplicate-zero', { w: 0, at: 4 })
    expect(row(s).adpZero).toBe(true)
    send('older-positive', { w: 5, at: 3 })
    expect(row(s)).toMatchObject({ w: 0, adpZero: true })
    send('positive', { w: 5, zeroEntered: true, at: 5, unit: 'kg' })
    expect(row(s)).not.toHaveProperty('adpZero')
    send('string-zero', { w: '0', zeroEntered: true, at: 6 })
    expect(row(s).w).toBe(5)
    expect(row(s)).not.toHaveProperty('adpZero')
    send('string-proof', { w: 0, zeroEntered: 'true', at: 7 })
    expect(row(s)).not.toHaveProperty('adpZero')
  })
  it('keeps the two sides independent and never persists event metadata', () => {
    const s = state({ w: 20, r: 16, done: false, sides: { L: { w: 20, r: 8, done: false }, R: { w: 20, r: 8, done: false } } })
    patchSetIn(s, { ...where, side: 'L' }, { w: 0, zeroEntered: true, done: true })
    expect(row(s).sides.L).toMatchObject({ w: 0, adpZero: true })
    expect(row(s).sides.R).not.toHaveProperty('adpZero')
    expect(row(s)).not.toHaveProperty('adpZero')
    patchSetIn(s, { ...where, side: 'R' }, { w: 0, zeroEntered: true, done: true })
    expect(row(s)).toMatchObject({ done: true, w: 0, adpZero: true })
    patchSetIn(s, { ...where, side: 'L' }, { w: 5, done: true, unit: 'kg' })
    expect(row(s).sides.L).not.toHaveProperty('adpZero')
    expect(row(s).sides.R.adpZero).toBe(true)
    expect(row(s)).not.toHaveProperty('adpZero')
    expect(row(s)).not.toHaveProperty('zeroEntered')
  })
  it('does not add ADP metadata to another policy', () => {
    const s = state({ w: 20, r: 8, done: true }, 'double')
    patchSetIn(s, where, { w: 0, zeroEntered: true, done: true })
    expect(row(s)).toEqual({ w: 0, r: 8, done: true })
  })
})


describe('ADP direct watch tick evidence', () => {
  const where = { wid: 'w', exId: '0841', entryIdx: 0, setIdx: 0 }
  const state = row => ({ workouts: [{ id: 'w', entries: [{ id: '0841', planned: { policy: 'adp', adpGoal: null }, sets: [row] }] }] })
  const read = s => s.workouts[0].entries[0].sets[0]
  it('does not promote an unfinished zero intent on a tick with no numeric load', () => {
    const s = state({ w: 0, r: 12, done: false, adpZero: true })
    patchSetIn(s, where, { done: true, r: 12 })
    expect(read(s)).toMatchObject({ done: true, w: 0, r: 12, adpUnverified: true })
    expect(read(s)).not.toHaveProperty('adpZero')
    expect(read(s)).not.toHaveProperty('adpAnchor')
  })
  it('keeps a delayed tick with a missing rep out of ADP until a complete log', () => {
    const s = state({ w: 20, r: 8, done: false })
    patchSetIn(s, where, { done: true, w: 20, at: 1 })
    expect(read(s)).toMatchObject({ done: true, w: 20, r: 8, adpUnverified: true })
    expect(read(s).adpAnchor).not.toBe(true)
    patchSetIn(s, where, { done: true, w: 20, r: 6, at: 2, unit: 'kg' }, null, { ifNewer: 2 })
    expect(read(s)).toMatchObject({ done: true, w: 20, r: 6 })
    expect(read(s)).not.toHaveProperty('adpUnverified')
    expect(read(s).adpAnchor).toBe(true)
  })
  it('keeps a delayed tick with a missing load out of ADP on a positive plan', () => {
    const s = state({ w: 20, r: 8, done: false })
    patchSetIn(s, where, { done: true, r: 8, at: 1 })
    expect(read(s)).toMatchObject({ done: true, w: 20, r: 8, adpUnverified: true })
    expect(read(s).adpAnchor).not.toBe(true)
  })
  it('marks only a limb completed with a missing number, then recovers on a complete log', () => {
    const s = state({ w: 20, r: 16, done: false, sides: {
      L: { w: 20, r: 8, done: true },
      R: { w: 20, r: 8, done: false },
    } })
    patchSetIn(s, { ...where, side: 'R' }, { done: true, w: 20, at: 1 })
    expect(read(s).sides.L).toEqual({ w: 20, r: 8, done: true })
    expect(read(s).sides.R).toMatchObject({ done: true, w: 20, r: 8, adpUnverified: true })
    expect(read(s).adpAnchor).not.toBe(true)
    patchSetIn(s, { ...where, side: 'R' }, { done: true, w: 20, r: 7, at: 2, unit: 'kg' }, null, { ifNewer: 2 })
    expect(read(s).sides.R).toMatchObject({ done: true, w: 20, r: 7 })
    expect(read(s).sides.R).not.toHaveProperty('adpUnverified')
    expect(read(s).adpAnchor).toBe(true)
  })
  it('does not invalidate a completed fact on a heart-rate-only update', () => {
    const s = state({ w: 0, r: 12, done: true, adpZero: true, adpEffort: true, at: 1000 })
    patchSetIn(s, where, { hr: { avg: 110 } })
    expect(read(s)).toMatchObject({ w: 0, adpZero: true, adpEffort: true })
    expect(read(s)).not.toHaveProperty('adpUnverified')
  })
  it('clears logging-time effort when a newer authoritative watch tick replaces a phone tick', () => {
    const s = state({ w: 0, r: 12, done: true, adpZero: true, adpEffort: true, at: 1000 })
    patchSetIn(s, where, { done: true, w: 0, r: 10, at: 2000 }, null, { ifNewer: 2000 })
    expect(read(s)).toMatchObject({ w: 0, r: 10, adpZero: true })
    expect(read(s)).not.toHaveProperty('adpEffort')
    expect(read(s)).not.toHaveProperty('adpUnverified')
  })
  it('clears only the incomplete side on a missing-weight tick', () => {
    const s = state({ w: 0, r: 16, done: false, sides: {
      L: { w: 0, r: 8, done: true, adpZero: true, adpEffort: true },
      R: { w: 0, r: 8, done: false, adpZero: true }
    } })
    patchSetIn(s, { ...where, side: 'R' }, { done: true, r: 8 })
    expect(read(s).sides.L).toMatchObject({ done: true, adpZero: true, adpEffort: true })
    expect(read(s).sides.L).not.toHaveProperty('adpUnverified')
    expect(read(s).sides.R).toMatchObject({ done: true, adpUnverified: true })
    expect(read(s).sides.R).not.toHaveProperty('adpZero')
    expect(read(s)).not.toHaveProperty('adpZero')
    expect(read(s).adpAnchor).not.toBe(true)
  })
})

describe('ADP displayed-zero intention saved with the workout', () => {
  const where = (id, sid = 'z') => ({ wid: 'w', exId: id, entryIdx: 0, setIdx: 0, sid })
  const state = (id, row) => ({ workouts: [{ id: 'w', entries: [{ id, planned: { policy: 'adp', adpGoal: null }, sets: [row] }] }] })
  const read = s => s.workouts[0].entries[0].sets[0]
  it('promotes only on an exact captured numeric tick, once, including duplicate delivery', () => {
    const s = state('0841', { sid: 'z', w: 0, r: 8, done: false, adpZeroIntent: true })
    patchSetIn(s, where('0841'), { done: true, r: 8 })
    expect(read(s)).toMatchObject({ done: true, w: 0, r: 8, adpUnverified: true })
    expect(read(s)).not.toHaveProperty('adpZero')
    expect(read(s)).not.toHaveProperty('adpZeroIntent')
    // The same displayed row after an undo is open again with its intention, not a fact.
    s.workouts[0].entries[0].sets[0] = buildCompletedWorkout({ id: 'a', d: '2026-12-03', start: 1, entries: [{
      id: '0841', planned: { policy: 'adp', adpGoal: null },
      sets: [{ sid: 'anchor', w: 10, r: 8, done: true }, { sid: 'z', w: 0, r: 8, done: false, adpZero: true }],
    }] }, { end: 2 }).entries[0].sets[1]
    expect(read(s)).toMatchObject({ adpZeroIntent: true })
    const fields = { done: true, w: 0, r: 8, unit: 'kg', zeroEntered: true, at: 10 }
    expect(patchSetIn(s, where('0841'), fields)).toBe(true)
    expect(read(s)).toMatchObject({ done: true, w: 0, r: 8, adpZero: true })
    expect(read(s)).not.toHaveProperty('adpZeroIntent')
    patchSetIn(s, where('0841'), fields)
    expect(read(s)).toMatchObject({ done: true, w: 0, r: 8, adpZero: true })
  })
  it.each(['adpZero', 'adpZeroIntent'])('requires captured zero evidence instead of a newer phone suggestion (%s)', flag => {
    const row = { sid: 'z', w: 0, r: 8, done: false, [flag]: true }
    const active = { id: 'w', entries: [{ id: '0841', planned: { policy: 'adp', adpGoal: null }, sets: [row] }] }
    const fields = { done: true, w: 0, r: 8, unit: 'kg', at: 10 }
    patchSetIn({ active }, where('0841'), fields)
    expect(row).toMatchObject({ done: true, w: 0, r: 8 })
    expect(row).not.toHaveProperty('adpZero')
    expect(row).not.toHaveProperty('adpAnchor')
  })
  it('does not promote an unproved zero on a late tick into a saved intention', () => {
    const s = state('0841', { sid: 'z', w: 0, r: 8, done: false, adpZeroIntent: true })
    patchSetIn(s, where('0841'), { done: true, w: 0, r: 8, unit: 'kg', at: 10 })
    expect(read(s)).toMatchObject({ done: true, w: 0, r: 8 })
    expect(read(s)).not.toHaveProperty('adpZero')
    expect(read(s)).not.toHaveProperty('adpZeroIntent')
  })
  it('does not promote an old saved open zero that carries no displayed intention', () => {
    const s = state('0841', { sid: 'z', w: 0, r: 8, done: false, adpZero: true })
    patchSetIn(s, where('0841'), { done: true, w: 0, r: 8, unit: 'kg', at: 10 })
    expect(read(s)).toEqual({ sid: 'z', w: 0, r: 8, done: true, at: 10 })
  })
  it('keeps each limb intention independent for assistance and weighted work', () => {
    for (const id of ['0017', '0841']) {
      const s = state(id, { sid: 'p', w: 0, r: 16, done: false, sides: {
        L: { w: 0, r: 8, done: false, adpZeroIntent: true },
        R: { w: 0, r: 8, done: false, adpZeroIntent: true },
      } })
      patchSetIn(s, { ...where(id, 'p'), side: 'L' }, { done: true, w: 0, r: 8, unit: 'kg', zeroEntered: true, at: 1 })
      expect(read(s).sides.L).toMatchObject({ w: 0, adpZero: true })
      expect(read(s).sides.R).toMatchObject({ w: 0, adpZeroIntent: true })
      expect(read(s)).not.toHaveProperty('adpZero')
      patchSetIn(s, { ...where(id, 'p'), side: 'R' }, { done: true, w: 0, r: 8, unit: 'kg', zeroEntered: true, at: 2 })
      expect(read(s).sides.R).toMatchObject({ w: 0, adpZero: true })
      expect(read(s)).toMatchObject({ done: true, w: 0, adpZero: true })
      expect(read(s).sides.L).not.toHaveProperty('adpZeroIntent')
      expect(read(s).sides.R).not.toHaveProperty('adpZeroIntent')
    }
  })
  it('does not turn a positional event or a noncompletion into exact zero evidence', () => {
    const fields = { w: 0, r: 8, unit: 'kg', at: 10 }
    const s = state('0841', { sid: 'z', w: 0, r: 8, done: false, adpZeroIntent: true })
    patchSetIn(s, { ...where('0841'), sid: null }, { ...fields, done: true })
    expect(read(s)).not.toHaveProperty('adpZero')
    const u = state('0841', { sid: 'z', w: 0, r: 8, done: false, adpZeroIntent: true })
    patchSetIn(u, where('0841'), fields)
    expect(read(u)).not.toHaveProperty('adpZero')
  })
  it.each(['0017', '0841'])('keeps exact zero intention when Finish omits an entire %s occurrence', id => {
    const open = { w: 0, r: 8, done: false, adpZero: true }
    const w = buildCompletedWorkout({ id: 'w', d: '2026-12-03', start: 1, entries: [
      { id, planned: { policy: 'adp', adpGoal: null }, sets: [
        { ...open, sid: 'z' }, { ...open, sid: 'p', sides: { L: { ...open }, R: { ...open } } },
      ] },
      { id: '0025', sets: [{ w: 20, r: 8, done: true }] },
    ] }, { end: 2 })
    const s = { workouts: [w] }
    expect(w.entries).toHaveLength(1)
    expect(w.adpDeferred[0].sets[0]).toMatchObject({ w: null, r: null, done: false, adpZeroIntent: true })
    expect(w.adpDeferred[0].sets[0]).not.toHaveProperty('adpZero')
    const fields = { done: true, w: 0, r: 8, unit: 'kg', zeroEntered: true, at: 10 }
    expect(patchSetIn(s, where(id), fields)).toBe(true)
    expect(read(s)).toMatchObject({ done: true, w: 0, adpZero: true })
    const loc = { ...where(id, 'p'), setIdx: 1 }
    expect(patchSetIn(s, { ...loc, side: 'L' }, fields)).toBe(true)
    const pair = () => w.entries[0].sets[1]
    expect(pair().sides.L).toMatchObject({ done: true, adpZero: true })
    expect(pair().sides.R).toMatchObject({ done: false, adpZeroIntent: true })
    expect(patchSetIn(s, { ...loc, side: 'R' }, { ...fields, at: 11 })).toBe(true)
    expect(pair()).toMatchObject({ done: true, adpZero: true })
    const before = structuredClone(w)
    patchSetIn(s, { ...loc, side: 'R' }, { ...fields, at: 11 })
    expect(w).toEqual(before)
  })

})

it('a late native tick with a removed sid never consumes another row zero intent', () => {
  const e = { id: '0841', planned: { policy: 'adp', adpGoal: null }, sets: [
    { sid: 'replacement', w: 0, r: 12, done: false, adpZero: true },
  ] }
  const s = { workouts: [{ id: 'w', entries: [e] }] }
  patchSetIn(s, { wid: 'w', exId: '0841', entryIdx: 0, setIdx: 0, sid: 'removed' }, { done: true, r: 8, at: 2000 })
  expect(e.sets[0]).toEqual({ sid: 'replacement', w: 0, r: 12, done: false, adpZero: true })
  expect(e.sets[1]).toMatchObject({ sid: 'removed', w: null, r: 8, done: true })
  expect(e.sets[1]).not.toHaveProperty('adpZero')
  expect(e.sets[1]).not.toHaveProperty('adpAnchor')
})

describe('ADP delayed watch replay', () => {
  const where = { wid: 'w', exId: '0841', entryIdx: 0, setIdx: 0 }
  const state = sets => ({ workouts: [{ id: 'w', entries: [{ id: '0841', planned: { policy: 'adp', adpGoal: null }, sets }] }] })
  const row = s => s.workouts[0].entries[0].sets[0]

  it('rejects a malformed explicit sid instead of using its place, while an absent sid stays legacy', () => {
    const s = state([{ sid: 'keep', w: 20, r: 8, done: true, at: 1000 }])
    const before = JSON.parse(JSON.stringify(s))
    expect(patchSetIn(s, { ...where, sid: 'bad sid' }, { done: true, w: 25, r: 6, at: 2000, unit: 'kg' }, null, { ifNewer: 2000 })).toBe(false)
    expect(s).toEqual(before)
    expect(patchSetIn(s, where, { done: true, w: 25, r: 6, at: 2000, unit: 'kg' }, null, { ifNewer: 2000 })).toBe(true)
    expect(row(s)).toMatchObject({ sid: 'keep', w: 25, r: 6, done: true })
  })

  it('keeps a malformed sid from the queue off the mounted row and out of a late append', () => {
    const S = { active: { id: 'w', entries: [{ id: '0841', planned: { policy: 'adp', adpGoal: null }, sets: [{ sid: 'keep', w: 20, r: 8, done: false }] }] } }
    const setDone = vi.fn()
    bindWatchActions({ setDone })
    applyEvents([{ id: 'bad', type: 'setDone', ...where, sid: 'bad sid', w: 25, r: 6, at: 2000 }], () => ({ S }))
    expect(setDone).not.toHaveBeenCalled()
    expect(S.active.entries[0].sets).toHaveLength(1)
    expect(S.active.entries[0].sets[0]).toMatchObject({ sid: 'keep', w: 20, r: 8, done: false })
  })

  it('does not make a row for a malformed sid when the running workout has none', () => {
    const S = { active: { id: 'w', entries: [{ id: '0841', sets: [] }] } }
    expect(ensureWatchSet(S, { exId: '0841', entryIdx: 0, setIdx: 0, sid: 'bad sid' }, id => ({ id, target: null, sets: [] }), { done: true, w: 20, r: 8, at: 2000 })).toBe(false)
    expect(S.active.entries[0].sets).toEqual([])
  })

  it('keeps a malformed sid from the queue out of a saved workout', () => {
    const s = state([{ sid: 'keep', w: 20, r: 8, done: false }])
    const patchSet = vi.fn()
    bindWatchAppActions({ start: vi.fn(), patchSet })
    expect(applyEvents([{ id: 'bad', type: 'setDone', ...where, sid: 'bad sid', w: 25, r: 6, at: 2000 }], () => ({ S: s }))).toEqual(['bad'])
    expect(patchSet).not.toHaveBeenCalled()
    expect(row(s)).toEqual({ sid: 'keep', w: 20, r: 8, done: false })
  })

  it('does not let a delayed per-side tick reopen a newer completed limb', () => {
    const target = { w: 20, r: 16, done: false, at: 2000, sid: 'keep', sides: {
      L: { w: 20, r: 8, done: true, adpZero: true, adpEffort: true },
      R: { w: 20, r: 8, done: false },
    } }
    const s = state([target])
    const before = JSON.parse(JSON.stringify(target))
    expect(patchSetIn(s, { ...where, sid: 'keep', side: 'L' }, { done: true, w: 15, r: 6, at: 1000, rir: 1 }, null, { ifNewer: 1000 })).toBe(false)
    expect(row(s)).toEqual(before)
  })

  it('applies the same completed-limb guard on the running workout without a save stamp', () => {
    const target = { w: 20, r: 16, done: false, at: 2000, sid: 'keep', sides: {
      L: { w: 20, r: 8, done: true },
      R: { w: 20, r: 8, done: false },
    } }
    const s = { active: { id: 'w', entries: [{ id: '0841', planned: { policy: 'adp', adpGoal: null }, sets: [target] }] } }
    const before = JSON.parse(JSON.stringify(target))
    patchSetIn(s, { ...where, sid: 'keep', side: 'L' }, { done: true, w: 15, r: 6, at: 1000, rir: 1 }, null)
    expect(target).toEqual(before)
  })

  it('appends a late per-side tick as a per-side row, never as a whole scalar tick', () => {
    const first = { sid: 'keep', w: 20, r: 16, done: true, at: 1000, sides: {
      L: { w: 20, r: 8, done: true },
      R: { w: 20, r: 8, done: true },
    } }
    const s = state([first])
    expect(patchSetIn(s, { ...where, setIdx: 1, sid: 'gone', side: 'L' }, { done: true, w: 22, r: 7, at: 2000, unit: 'kg' }, null, { ifNewer: 2000 })).toBe(true)
    const appended = s.workouts[0].entries[0].sets[1]
    expect(appended.sides.L).toMatchObject({ done: true, w: 22, r: 7 })
    expect(appended.sides.R.done).not.toBe(true)
    expect(appended.done).toBe(false)
    expect(appended).not.toHaveProperty('adpZero')
    expect(appended).not.toHaveProperty('adpAnchor')
  })

  it('still appends an ordinary legacy tick without a sid by its position', () => {
    const s = state([{ sid: 'keep', w: 20, r: 8, done: true, at: 1000 }])
    expect(patchSetIn(s, { ...where, setIdx: 1 }, { done: true, w: 30, r: 6, at: 2000, unit: 'kg' }, null, { ifNewer: 2000 })).toBe(true)
    expect(s.workouts[0].entries[0].sets[1]).toMatchObject({ w: 30, r: 6, done: true })
  })
})

describe('ADP per-limb completion times in a saved workout', () => {
  const limb = () => ({ w: 20, r: 8, done: false })
  const pair = () => ({ w: 20, r: 16, done: false, sides: { L: limb(), R: limb() } })
  const entry = sets => ({
    id: '0190', target: { side: true, reps: 24, repsMin: 16, weight: 20 },
    planned: { policy: 'adp', reps: 24, repsMin: 16, weight: 20, adpGoal: null }, sets,
  })
  const saved = sets => ({ workouts: [{ id: 'w', entries: [entry(sets)] }] })
  const tick = (w, setIdx, side, at, extra = {}) => patchSetIn(w,
    { wid: 'w', exId: '0190', entryIdx: 0, setIdx, side },
    { done: true, w: 20, r: 8, at, unit: 'kg', ...extra }, null, { ifNewer: at })
  const row = w => w.workouts[0].entries[0].sets[0]

  it('keeps each limb time and judges a correction against that limb', () => {
    const w = saved([pair()])
    tick(w, 0, 'L', 30)
    tick(w, 0, 'R', 10)
    expect(row(w).sides.L.at).toBe(30)
    expect(row(w).sides.R.at).toBe(10)
    // The partner finished last, but this older L correction is still stale for L.
    tick(w, 0, 'L', 20, { r: 7 })
    expect(row(w).sides.L).toMatchObject({ r: 8, at: 30 })
    // A newer L correction lands; the later R correction is fresh against R's own 10, not L's 40.
    tick(w, 0, 'L', 40, { r: 7 })
    expect(row(w).sides.L).toMatchObject({ r: 7, at: 40 })
    tick(w, 0, 'R', 15, { r: 9 })
    expect(row(w).sides.R).toMatchObject({ r: 9, at: 15 })
    // A phone edit still wins over an older correction, and a newer one can replace it.
    row(w).eat = 50
    tick(w, 0, 'L', 45, { r: 6 })
    expect(row(w).sides.L).toMatchObject({ r: 7, at: 40 })
    tick(w, 0, 'L', 55, { r: 6 })
    expect(row(w).sides.L).toMatchObject({ r: 6, at: 55 })
  })

  it('preserves the legacy row stamp when a limb time is missing', () => {
    const w = saved([pair()])
    const set = row(w)
    set.sides.L.done = true
    set.at = 30
    set.eat = 10
    tick(w, 0, 'L', 20, { r: 7 })
    expect(row(w).sides.L.r).toBe(8)
  })

  it('keeps a legacy shared row stamp for the limb a partner correction did not change', () => {
    const w = saved([pair()])
    const set = row(w)
    set.at = 20
    set.done = true
    set.sides.L.done = true
    set.sides.R.done = true
    expect(tick(w, 0, 'R', 40, { r: 10 })).toBe(true)
    expect(row(w).sides.R).toMatchObject({ r: 10, at: 40 })
    expect(row(w).at).toBe(20)
    expect(tick(w, 0, 'L', 30, { r: 9 })).toBe(true)
    expect(row(w).sides.L).toMatchObject({ r: 9, at: 30 })
    expect(row(w).r).toBe(19)
    expect(tick(w, 0, 'L', 30, { r: 9 })).toBe(true)
    expect(row(w).sides.L).toMatchObject({ r: 9, at: 30 })
    expect(tick(w, 0, 'L', 10, { r: 7 })).toBe(false)
    expect(row(w).sides.L).toMatchObject({ r: 9, at: 30 })
  })

  it('uses the later limb completion for a replacement anchor, in either arrival order', () => {
    for (const order of [['L', 'R'], ['R', 'L']]) {
      const w = saved([pair(), pair(), pair()])
      tick(w, 0, 'L', 1); tick(w, 0, 'R', 2)
      const A = { L: 30, R: 10 }, B = { L: 20, R: 25 }
      tick(w, 1, order[0], A[order[0]])
      tick(w, 1, order[1], A[order[1]])
      tick(w, 2, order[0], B[order[0]])
      tick(w, 2, order[1], B[order[1]])
      expect(w.workouts[0].entries[0].sets[0].adpAnchor).toBe(true)
      w.workouts[0].entries[0].sets.splice(0, 1)
      stampAdpAnchor(w.workouts[0].entries[0])
      expect(w.workouts[0].entries[0].sets[1].adpAnchor).toBe(true)
    }
  })

  it('falls back to stored row order when one limb time is missing', () => {
    const w = saved([pair(), pair(), pair()])
    tick(w, 0, 'L', 1); tick(w, 0, 'R', 2)
    tick(w, 1, 'L', 30)
    const a = w.workouts[0].entries[0].sets[1]
    a.sides.R.done = true
    a.done = true
    tick(w, 2, 'L', 20); tick(w, 2, 'R', 25)
    w.workouts[0].entries[0].sets.splice(0, 1)
    stampAdpAnchor(w.workouts[0].entries[0])
    expect(w.workouts[0].entries[0].sets[0].adpAnchor).toBe(true)
  })
})
