// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api.js', () => ({ api: vi.fn() }))

import { DEF, useStore } from './useStore.js'
import { api } from '../lib/api.js'
import { copyRowAt } from '../lib/history.js'
import { makeSideSet, setSideField, toggleSide, WEIGHT_ORIGIN_MANUAL } from '../lib/workout-model.js'
import { inEntryUnit, storedTarget, storedWeight, viewRow } from '../lib/ex-unit.js'
import { convertStateUnit } from '../lib/units.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { patchSetIn } from '../lib/watch-sync.js'
import { applyAdjust } from '../lib/live-activity.js'
import { applyWidgetEvents, bindWidgetActions } from '../lib/widget-logger.js'

const row = (extra = {}) => ({ w: 50, r: 12, done: false, ...extra })
const entry = (extra = {}) => ({
  id: '0025', target: { reps: 12, repsMin: 8 }, planned: { policy: 'adp', reps: 12, repsMin: 8 },
  sets: [row(), row(), row()], ...extra,
})
const update = fn => useStore.getState().update(fn, false)
const state = () => useStore.getState().S
const active = () => state().active
const anchors = e => e.sets.map((r, i) => r.adpAnchor ? i : -1).filter(i => i >= 0)
const start = entries => update(s => { s.active = { id: 'w', d: '2026-12-03', start: 1000, entries } })

beforeEach(() => {
  localStorage.clear()
  useStore.setState({ S: { ...structuredClone(DEF), workouts: [], active: null, targetRirEnabled: true } })
})

describe('ADP exposure and anchor at the real store boundary', () => {
  it('freezes the mode even for exercises added later and keeps the configured pair separate', () => {
    start([entry({ planned: { policy: 'adp', rirMin: 1, rirMax: 4 } })])
    expect(active().adpTargetRirEnabled).toBe(true)
    expect(active().entries[0].planned.adpGoal).toEqual({ rirMin: 1, rirMax: 4 })
    update(s => { s.targetRirEnabled = false; s.active.entries.push(entry()) })
    expect(active().entries[1].planned.adpGoal).toEqual({ rirMin: 0, rirMax: 2 })
    update(s => { s.active = null })
    start([entry({ planned: { policy: 'adp', rirMin: 1, rirMax: 4 } })])
    expect(active().adpTargetRirEnabled).toBe(false)
    expect(active().entries[0].planned).toMatchObject({ rirMin: 1, rirMax: 4, adpGoal: null })
  })

  it('captures the start mode even when no ADP exercise is initially present', () => {
    start([entry({ planned: { policy: 'double' } })])
    update(s => { s.targetRirEnabled = false; s.active.entries.push(entry()) })
    expect(active().entries[1].planned.adpGoal).toEqual({ rirMin: 0, rirMax: 2 })
  })

  it('keeps the first completed work row over later completions and late watch writes across reload', () => {
    start([entry({ sets: [row({ warmup: true }), row(), row(), row()] })])
    update(s => { Object.assign(s.active.entries[0].sets[2], { done: true, at: 2000, r: 10 }) })
    expect(anchors(active().entries[0])).toEqual([2])
    update(s => { Object.assign(s.active.entries[0].sets[0], { done: true, at: 1000 }) })
    const before = state()
    // Reload the stored profile, then deliver an older watch event to a skipped row.
    useStore.setState({ S: JSON.parse(localStorage.getItem('gym_state_v1')) })
    update(s => { patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 1 }, { done: true, w: 50, r: 14, at: 1500, unit: 'kg' }) })
    update(s => { Object.assign(s.active.entries[0].sets[3], { done: true, at: 3000, r: 15 }) })
    expect(anchors(active().entries[0])).toEqual([2])
    expect(before.active.entries[0].sets[1].done).toBe(false)
    expect(active().entries[0].sets.map(r => r.r)).toEqual([12, 14, 10, 15])
    const completed = buildCompletedWorkout(active(), { end: 4000 })
    expect(completed.entries[0].planned.adpGoal).toEqual({ rirMin: 0, rirMax: 2 })
    expect(anchors(completed.entries[0])).toEqual([2])
    update(s => { s.workouts = [completed]; s.active = null })
    update(s => { patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 1 }, { r: 16, at: 5000 }) })
    expect(anchors(state().workouts[0].entries[0])).toEqual([2])
    expect(state().workouts[0].entries[0].sets[1].r).toBe(16)
  })

  it('replaces an undone or removed anchor, not a merely invalid edit, and copies no marker', () => {
    start([entry()])
    update(s => { Object.assign(s.active.entries[0].sets[1], { done: true, at: 2000 }) })
    update(s => { Object.assign(s.active.entries[0].sets[0], { done: true, at: 1000 }) })
    update(s => { s.active.entries[0].sets[1].r = 0 })
    expect(anchors(active().entries[0])).toEqual([1])
    update(s => { s.active.entries[0].sets[1].done = false })
    expect(anchors(active().entries[0])).toEqual([0])
    update(s => { s.active.entries[0].sets = copyRowAt(s.active.entries[0].sets, 0) })
    expect(anchors(active().entries[0])).toEqual([0])
    expect(active().entries[0].sets[1]).not.toHaveProperty('adpAnchor')
    update(s => { s.active.entries[0].sets.splice(0, 1) })
    expect(anchors(active().entries[0])).toEqual([])
    update(s => { Object.assign(s.active.entries[0].sets[0], { done: true, at: 5000 }) })
    expect(anchors(active().entries[0])).toEqual([0])
  })

  it('does not infer historical ADP goals or mark other policies', () => {
    const e = entry({ planned: { policy: 'double' }, sets: [row({ done: true })] })
    start([e])
    expect(active().entries[0]).toEqual(e)
    update(s => { s.active = null })
    update(s => { s.active = { id: 'old', editingWorkoutId: 'old', entries: [entry({ sets: [row({ done: true })] })] } })
    expect(active()).not.toHaveProperty('adpTargetRirEnabled')
    expect(active().entries[0].planned).not.toHaveProperty('adpGoal')
    expect(anchors(active().entries[0])).toEqual([])
  })
})

describe('ADP live weight corrections at the store boundary', () => {
  const rows = () => active().entries[0].sets
  const weights = () => rows().map(r => r.w)
  const edit = (i, fields) => update(s => { Object.assign(s.active.entries[0].sets[i], fields) })
  it('corrects inherited rows once, protects completed and manual rows, and restores on edit/undo', () => {
    start([entry({ sets: [row(), row(), row({ w: 52.5, weightOrigin: WEIGHT_ORIGIN_MANUAL }), row(), row()] })])
    edit(0, { done: true, r: 14, rir: 2 })
    expect(weights()).toEqual([50, 55, 52.5, 55, 55])
    edit(3, { done: true, r: 7, rir: 0 })
    expect(weights()).toEqual([50, 55, 52.5, 55, 55])
    edit(0, { r: 6 })
    expect(weights()).toEqual([50, 45, 52.5, 55, 45])
    edit(0, { r: 12 })
    expect(weights()).toEqual([50, 50, 52.5, 55, 50])
    edit(0, { r: 14 })
    expect(weights()).toEqual([50, 55, 52.5, 55, 55])
    edit(3, { done: false })
    edit(0, { done: false })
    expect(weights()).toEqual([50, 50, 52.5, 50, 50])
    expect(rows().every(r => !Object.hasOwn(r, 'adpWeight'))).toBe(true)
  })

  it('uses the first watch completion after reload and restores open loads when excluded', () => {
    start([entry({ sets: [row({ warmup: true, w: 25 }), row(), row(), row()] })])
    update(s => { patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 2 }, { done: true, w: 50, r: 14, at: 2000, unit: 'kg' }) })
    expect(weights()).toEqual([25, 55, 50, 55])
    useStore.setState({ S: JSON.parse(localStorage.getItem('gym_state_v1')) })
    update(s => { patchSetIn(s, { wid: 'w', exId: '0025', entryIdx: 0, setIdx: 1 }, { done: true, w: 45, r: 6, at: 1500, unit: 'kg' }) })
    expect(anchors(active().entries[0])).toEqual([2])
    expect(weights()).toEqual([25, 45, 50, 55])
    update(s => { s.active.entries[0].noProg = true })
    expect(weights()).toEqual([25, 45, 50, 50])
  })

  it('restores different original open loads, preserves manual edits and strips live provenance at finish', () => {
    start([entry({ sets: [row(), row({ w: 47.5 }), row({ w: 0 }), row({ w: 40 })] })])
    edit(0, { done: true, r: 14 })
    expect(weights()).toEqual([50, 55, 55, 55])
    edit(2, { w: 55, weightOrigin: WEIGHT_ORIGIN_MANUAL })
    edit(3, { w: 60, weightOrigin: WEIGHT_ORIGIN_MANUAL })
    edit(0, { r: 0 })
    expect(weights()).toEqual([50, 47.5, 55, 60])
    edit(0, { r: 14 })
    expect(weights()).toEqual([50, 55, 55, 60])
    const completed = buildCompletedWorkout(active(), { end: 4000 })
    expect(completed.entries[0].sets.every(r => !Object.hasOwn(r, 'adpWeight'))).toBe(true)
    expect(rows()[1].adpWeight).toEqual({ before: 47.5, after: 55 })
    // A copy starts on the live load but keeps the baseline its anchor can undo to.
    expect(copyRowAt(rows(), 1)[2]).toMatchObject({ w: 55, adpWeight: { before: 47.5, after: 55 } })
  })

  it.each([{ noProg: true }, { planned: { policy: 'adp', programme: true, reps: 12, repsMin: 8 } },
    { plan: { kind: 'programme' } }, { sessionTarget: { id: 'scheduled' } }])('leaves overrides alone (%j)', extra => {
    start([entry(extra)])
    edit(0, { done: true, r: 14 })
    expect(weights()).toEqual([50, 50, 50])
    expect(rows().every(r => !Object.hasOwn(r, 'adpWeight'))).toBe(true)
  })

  it('waits for both sides, adjusts each open limb independently and preserves side metadata through edits', () => {
    const paired = () => makeSideSet(row({ w: 20, r: 20 }))
    start([entry({ id: '0190', target: { side: true, reps: 24, repsMin: 16, inc: 2.5 },
      planned: { policy: 'adp', reps: 24, repsMin: 16 },
      sets: [paired(), paired(), paired()] })])
    update(s => { const e = s.active.entries[0]; e.sets[0] = toggleSide(setSideField(e.sets[0], 'L', 'r', 6), 'L') })
    expect(rows()[1].sides.L.w).toBe(20)
    update(s => { const e = s.active.entries[0]; e.sets[0] = toggleSide(setSideField(setSideField(e.sets[0], 'R', 'w', 25), 'R', 'r', 14), 'R') })
    expect(rows()[1].sides.L.w).toBe(17.5)
    expect(rows()[1].sides.R.w).toBe(27.5)
    update(s => { const e = s.active.entries[0]; e.sets[1] = toggleSide(e.sets[1], 'L'); e.sets[2] = setSideField(e.sets[2], 'R', 'weightOrigin', WEIGHT_ORIGIN_MANUAL) })
    update(s => { const e = s.active.entries[0]; e.sets[0] = toggleSide(e.sets[0], 'R') })
    expect(rows()[1].sides).toMatchObject({ L: { w: 17.5, done: true }, R: { w: 20, done: false } })
    expect(rows()[2].sides).toMatchObject({ L: { w: 20 }, R: { w: 27.5, weightOrigin: WEIGHT_ORIGIN_MANUAL } })
    expect(buildCompletedWorkout(active(), { end: 4000 }).entries[0].sets[1].sides.L).not.toHaveProperty('adpWeight')
  })

  it('recomputes untouched open weights when the exercise unit changes, without moving facts', () => {
    const id = '0289'
    update(s => { s.stackWeights = { [id]: { unit: 'lb', weights: [55, 60, 65] } } })
    start([entry({ id, sets: [row({ w: 25 }), row({ w: 25 }), row({ w: 26, weightOrigin: WEIGHT_ORIGIN_MANUAL })] })])
    update(s => { Object.assign(s.active.entries[0].sets[0], { done: true, r: 14, rir: 2, at: 2000 }) })
    const before = structuredClone(active().entries[0].sets[0])
    update(s => { s.exUnit = { [id]: { unit: 'lb' } } })
    expect(viewRow(state(), id, active().entries[0].sets[1]).w).toBe(60)
    expect(active().entries[0].sets[0]).toEqual(before)
    expect(active().entries[0].sets[2].w).toBe(26)
    // Removing the explicit rack, then changing the unit alone must also recompute.
    update(s => { delete s.stackWeights[id] })
    update(s => { s.exUnit = { [id]: { unit: 'kg' } } })
    expect(active().entries[0].sets[1].w).toBe(27.5)
    expect(active().entries[0].sets[0]).toEqual(before)
  })

  it('keeps the original load in the stored unit when the exercise is pinned and the profile unit changes', () => {
    update(s => { s.exUnit = { '0025': { unit: 'lb' } } })
    const S = state(), w = storedWeight(S, '0025', 100)
    start([entry({ target: storedTarget(S, '0025', { reps: 12, repsMin: 8, inc: 5 }), sets: [row({ w }), row({ w }), row({ w })] })])
    edit(0, { done: true, r: 14 })
    expect(viewRow(state(), '0025', rows()[1]).w).toBe(110)
    update(s => { inEntryUnit(s, 0, e => { e.sets[1].r = 11 }) })
    expect(viewRow(state(), '0025', rows()[1]).adpWeight).toEqual({ before: 100, after: 110 })
    update(s => { Object.assign(s, convertStateUnit(s, 'lb')) })
    expect(rows()[1].w).toBe(110)
    edit(0, { done: false })
    expect(weights()).toEqual([100, 100, 100])
  })
})

describe('ADP live repetition hints', () => {
  const rows = () => active().entries[0].sets
  it('clamps actual side counts separately and protects a manually adjusted limb', () => {
    start([entry({ id: '0190', target: { side: true, reps: 24, repsMin: 16, inc: 2.5 },
      planned: { policy: 'adp', reps: 24, repsMin: 16 },
      sets: [0, 1, 2].map(() => makeSideSet(row({ w: 20, r: 20 }))) })])
    update(s => {
      const e = s.active.entries[0]
      e.sets[0] = toggleSide(setSideField(e.sets[0], 'L', 'r', 6), 'L')
      e.sets[0] = toggleSide(setSideField(e.sets[0], 'R', 'r', 14), 'R')
    })
    expect(rows()[1].sides).toMatchObject({ L: { r: 8 }, R: { r: 12 } })
    update(s => { applyAdjust(s, 0, 1, 'r', 9) })
    update(s => {
      const e = s.active.entries[0]
      e.sets[0] = setSideField(e.sets[0], 'L', 'r', 10)
      e.sets[0] = setSideField(e.sets[0], 'R', 'r', 10)
    })
    expect(rows()[1].sides).toMatchObject({ L: { r: 9 }, R: { r: 10 } })
    const saved = buildCompletedWorkout(active(), { end: 3000 })
    expect(saved.entries[0].sets.every(r => !r.adpReps && !r.sides?.L.adpReps && !r.sides?.R.adpReps)).toBe(true)
  })

  it('commits actual widget reps with the tick without replacing them with a hint', () => {
    start([entry()])
    update(s => Object.assign(s.active.entries[0].sets[0], { done: true, at: 2000, r: 14 }))
    expect(rows()[1].r).toBe(12)
    const off = bindWidgetActions({ setDone: (i, j, { beforeTick }) => update(s => { beforeTick?.(s); s.active.entries[i].sets[j].done = true }) })
    try {
      applyWidgetEvents([{ id: 'rep-override', type: 'setDone', wid: 'w', exId: '0025', entryIdx: 0, setIdx: 1, r: 7, w: 55, at: 3000 }], () => useStore.getState())
      expect(rows()[1]).toMatchObject({ done: true, r: 7 })
    } finally { off() }
  })
})


it('freezes body weight at start, even before the first ADP entry, and saves only ADP history', () => {
  update(s => { s.bodyweight = [{d:'2026-12-02',w:80}]; s.active = { id:'bw-test', d:'2026-12-03', start:Date.parse('2026-12-03T10:00:00'), entries:[entry({planned:{policy:'double'},sets:[row({done:true})]})] } })
  expect(active().adpBw).toEqual({ value: 80, unit: 'kg' })
  expect(buildCompletedWorkout(active())).not.toHaveProperty('adpBw')
  update(s => { s.bodyweight.push({d:'2026-12-02',w:90}); s.active.entries.push(entry({sets:[row({done:true})]})) })
  expect(active().adpBw).toEqual({ value: 80, unit: 'kg' })
  expect(buildCompletedWorkout(active()).adpBw).toEqual({ value: 80, unit: 'kg' })
})

describe('ADP set identity independent of the watch link', () => {
  it('assigns stable unique ids on start, copy, reorder and reload', () => {
    start([entry(), entry()])
    const all = () => active().entries.flatMap(e => e.sets.map(r => r.sid))
    const ids = all()
    expect(ids.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id))).toBe(true)
    expect(new Set(ids).size).toBe(6)
    update(s => { s.active.entries[0].sets = copyRowAt(s.active.entries[0].sets, 0) })
    const copy = all()[1]
    expect(ids).not.toContain(copy)
    expect(all()).toEqual([ids[0], copy, ...ids.slice(1)])
    update(s => { s.active.entries.reverse() })
    expect(all()).toEqual([...ids.slice(3), ids[0], copy, ...ids.slice(1,3)])
    useStore.setState({ S: JSON.parse(localStorage.getItem('gym_state_v1')) })
    update(s => { s.active.entries[0].sets[0].w = 52.5 })
    expect(all()).toEqual([...ids.slice(3), ids[0], copy, ...ids.slice(1,3)])
  })

  it('leaves a non-ADP workout alone and gives ids when ADP is added', () => {
    start([entry({ planned: { policy: 'double' } })])
    expect(active().entries[0].sets.every(r => !Object.hasOwn(r, 'sid'))).toBe(true)
    update(s => { s.active.entries.push(entry()) })
    const ids = active().entries.flatMap(e => e.sets.map(r => r.sid))
    expect(ids.every(id => typeof id === 'string')).toBe(true)
    expect(new Set(ids).size).toBe(6)
  })
})


it('persists restored ADP row identities before publishing boot readiness', async () => {
  const legacy = { ...state(), active: { id: 'legacy', entries: [entry()] } }
  useStore.setState({ S: legacy, ready: false, user: null })
  api.mockImplementation(async path => path === '/api/config' ? { allow_guest: true, signed_in: false } : {})
  try {
    await useStore.getState().boot()
    expect(useStore.getState().ready).toBe(true)
    const rows = active().entries[0].sets
    expect(rows.every(r => typeof r.sid === 'string')).toBe(true)
    expect(JSON.parse(localStorage.getItem('gym_state_v1')).active.entries[0].sets.map(r => r.sid)).toEqual(rows.map(r => r.sid))
    expect(legacy.active.entries[0].sets.every(r => !Object.hasOwn(r, 'sid'))).toBe(true)
  } finally { api.mockReset() }
})
