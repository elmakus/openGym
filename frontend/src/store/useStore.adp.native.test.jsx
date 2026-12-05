// The ADP live loop through the callers the workout screen uses: cascadeWeight on a typed
// weight, copyRowAt / addedWorkRow, removeRowAt + its undo, and a plan rebuild.
// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api.js', () => ({ api: vi.fn() }))

import { DEF, useStore } from './useStore.js'
import { addedWorkRow, cascadeWeight, copyRowAt, insertRowAt, removeRowAt } from '../lib/history.js'
import { makeSideSet, setSideField, toggleSide, WEIGHT_ORIGIN_MANUAL } from '../lib/workout-model.js'
import { plannedOf } from '../lib/progression.js'
import { plannedConfigOf } from '../lib/session-start.js'
import { addWatchSet } from '../lib/watch-sync.js'
import { applyLiveEvents, liveActionEvent } from '../lib/live-activity.js'
import { applyAdapt } from '../lib/coach-adapt.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { withSessionTarget } from '../lib/session-targets.js'
import { modeOf, isPerSide } from '../lib/history.js'

const row = (extra = {}) => ({ w: 50, r: 12, done: false, ...extra })
const entry = (extra = {}) => ({
  id: '0025', target: { reps: 12, repsMin: 8 }, planned: { policy: 'adp', reps: 12, repsMin: 8 },
  sets: [row(), row(), row()], ...extra,
})
const update = fn => useStore.getState().update(fn, false)
const state = () => useStore.getState().S
const active = () => state().active
const rows = () => active().entries[0].sets
const weights = () => rows().map(r => r.w)
const anchors = () => rows().map((r, i) => r.adpAnchor ? i : -1).filter(i => i >= 0)
const start = entries => update(s => { s.active = { id: 'w', d: '2026-12-03', start: 1000, entries } })
// The setField weight branch in Workout.jsx: mark the typed row manual, then cascade.
const editWeight = (i, v, side) => update(s => {
  const e = s.active.entries[0]
  const prev = side ? e.sets[i]?.sides?.[side]?.w : e.sets[i]?.w
  if (side) {
    const next = setSideField(e.sets[i], side, 'w', v)
    next.sides[side].weightOrigin = WEIGHT_ORIGIN_MANUAL
    e.sets[i] = next
  } else {
    e.sets[i].w = v
    e.sets[i].weightOrigin = WEIGHT_ORIGIN_MANUAL
  }
  e.sets = cascadeWeight(e.sets, i, v, side, e.target?.backoffStep, { prev })
})
const editReps = (i, v) => update(s => { s.active.entries[0].sets[i].r = v })
const complete = (i, fields = {}) => update(s => {
  Object.assign(s.active.entries[0].sets[i], { done: true, at: 1000 + i, ...fields })
})

beforeEach(() => {
  localStorage.clear()
  useStore.setState({ S: { ...structuredClone(DEF), workouts: [], active: null, targetRirEnabled: true } })
})

describe('ADP through the native manual cascade', () => {
  it.each(['fallback', 'forecast', 'Hide off'])('updates only inherited rep hints after an anchor correction (%s)', source => {
    start([entry()])
    update(s => {
      s.wc.hideSuggestedRepsWidgets = source !== 'Hide off'
      s.active.start = Date.UTC(2026, 11, 3, 12)
      if (source === 'forecast') s.workouts = [1, 2].map(d => ({
        id: 'past-' + d, start: s.active.start - d * 86400000, entries: [entry({ sets: [row({ done: true }), row({ done: true })] })],
      }))
    })
    complete(0, { r: 10 })
    expect(rows()[1].r).toBe(10)
    const revealed = source === 'forecast' ? 14 : 10
    if (source !== 'Hide off') {
      const tap = liveActionEvent('rUp', state(), { workoutScreen: false })
      expect(tap).toMatchObject({ sid: rows()[1].sid, value: revealed, revealR: ['set'] })
      applyLiveEvents([tap], useStore.getState)
      expect(rows()[1]).toMatchObject({ r: revealed, repEntered: { set: true }, done: false })
    }
    editReps(0, 6)
    expect(rows().map(r => [r.w, r.r, r.done])).toEqual([
      [50, 6, true], [45, source === 'Hide off' ? 8 : revealed, false], [45, 8, false],
    ])
  })

  it('lets a later manual row cascade without freezing the inherited rows after it', () => {
    start([entry({ sets: [row(), row(), row(), row()] })])
    complete(0, { r: 14, rir: 2 })
    expect(weights()).toEqual([50, 55, 55, 55])
    // Typing 52.5 in set 2 carries it to the rows that still held 55; ADP still owns them.
    editWeight(1, 52.5)
    expect(weights()).toEqual([50, 52.5, 55, 55])
    expect(rows()[1].weightOrigin).toBe(WEIGHT_ORIGIN_MANUAL)
    expect(rows().slice(2).every(r => !r.weightOrigin)).toBe(true)
    editWeight(1, 60)
    expect(weights()).toEqual([50, 60, 55, 55])
    editReps(0, 6)
    expect(weights()).toEqual([50, 60, 45, 45])
    // Undo the anchor: the manual row stays, the inherited rows return to the plan.
    update(s => { s.active.entries[0].sets[0].done = false })
    expect(weights()).toEqual([50, 60, 50, 50])
  })

  it('recomputes from a typed anchor load without the stale correction', () => {
    start([entry()])
    complete(0, { r: 14, rir: 2 })
    expect(weights()).toEqual([50, 55, 55])
    editWeight(0, 52.5)
    expect(weights()).toEqual([52.5, 57.5, 57.5])
    editWeight(0, 40)
    expect(weights()).toEqual([40, 42.5, 42.5])
  })

  it('uses the set actually lifted as the base, not the suggested load', () => {
    start([entry({ sets: [row({ w: 60 }), row({ w: 60 }), row({ w: 60 })] })])
    complete(0, { w: 55, r: 12, rir: 2 })
    expect(weights()).toEqual([55, 55, 55])
    update(s => { s.active.entries[0].sets[0].done = false })
    expect(weights()).toEqual([55, 60, 60])
  })

  it('recomputes the same correction after an undo and redo, without compounding', () => {
    start([entry()])
    complete(0, { r: 14, rir: 2 })
    expect(weights()).toEqual([50, 55, 55])
    editReps(0, 12)
    expect(weights()).toEqual([50, 50, 50])
    editReps(0, 12)
    expect(weights()).toEqual([50, 50, 50])
    update(s => { s.active.entries[0].sets[0].done = false })
    complete(0, { r: 14, rir: 2 })
    expect(weights()).toEqual([50, 55, 55])
  })

  it('recomputes when the anchor itself was completed from a corrected row', () => {
    start([entry({ sets: [row(), row(), row(), row()] })])
    complete(0, { r: 14, rir: 2 })
    complete(1, { r: 12, rir: 2 })
    // Undo the first anchor: the completed corrected row becomes the anchor with its own prior.
    update(s => { s.active.entries[0].sets[0].done = false })
    expect(anchors()).toEqual([1])
    expect(weights()).toEqual([55, 55, 55, 55])
    editWeight(1, 60)
    expect(weights()).toEqual([60, 60, 60, 60])
    update(s => { s.active.entries[0].sets[1].done = false })
    expect(anchors()).toEqual([])
    expect(weights()).toEqual([50, 60, 50, 50])
  })
})

describe('ADP through native add, copy and remove', () => {
  const addSet = () => update(s => { s.active.entries[0].sets.push(addedWorkRow(s.active.entries[0])) })
  const copySet = i => update(s => { s.active.entries[0].sets = copyRowAt(s.active.entries[0].sets, i) })

  it('keeps a copied corrected row reversible when the anchor is undone', () => {
    start([entry()])
    complete(0, { r: 14, rir: 2 })
    copySet(1)
    expect(weights()).toEqual([50, 55, 55, 55])
    update(s => { s.active.entries[0].sets[0].done = false })
    expect(weights()).toEqual([50, 50, 50, 50])
  })

  it('keeps an added corrected set reversible when the anchor is undone', () => {
    start([entry({ sets: [row(), row()] })])
    complete(0, { r: 14, rir: 2 })
    addSet()
    expect(weights()).toEqual([50, 55, 55])
    update(s => { s.active.entries[0].sets[0].done = false })
    expect(weights()).toEqual([50, 50, 50])
  })

  it('keeps a set added from the watch reversible when the anchor is undone', () => {
    start([entry({ sets: [row({ sid: 'a' }), row({ sid: 'b' }), row({ sid: 'c' })] })])
    complete(0, { r: 14, rir: 2 })
    expect(weights()).toEqual([50, 55, 55])
    update(s => { addWatchSet(s, { sid: 'new', after: 'b', exId: '0025', entryIdx: 0, w: 55, r: 12 }) })
    expect(weights()).toEqual([50, 55, 55, 55])
    expect(rows()[3]).toMatchObject({ w: 55, adpWeight: { before: 50, after: 55 } })
    update(s => { s.active.entries[0].sets[0].done = false })
    expect(weights()).toEqual([50, 50, 50, 50])
  })

  it('removes the anchor, corrects from the replacement, and restores it on undo', () => {
    start([entry()])
    complete(0, { r: 14, rir: 2 })
    complete(1, { r: 6, rir: 0 })
    const removed = { row: structuredClone(rows()[0]), i: 0 }
    update(s => { s.active.entries[0].sets = removeRowAt(s.active.entries[0].sets, 0) })
    expect(anchors()).toEqual([0])
    expect(weights().slice(1)).toEqual([45])
    update(s => { s.active.entries[0].sets = insertRowAt(s.active.entries[0].sets, removed.i, removed.row) })
    expect(anchors()).toEqual([0])
    // The set completed at the live 55 stays factual; only the open row follows the anchor.
    expect(weights().slice(1)).toEqual([55, 55])
  })

  it('keeps per-side copy baselines reversible, and seeds an added pair from them', () => {
    const paired = () => makeSideSet(row({ w: 20, r: 20 }))
    start([entry({ id: '0190', target: { side: true, reps: 24, repsMin: 16, inc: 2.5 },
      planned: { policy: 'adp', reps: 24, repsMin: 16 }, sets: [paired(), paired()] })])
    update(s => {
      const e = s.active.entries[0]
      let set = setSideField(e.sets[0], 'L', 'r', 14)
      set = toggleSide(set, 'L')
      set = setSideField(set, 'R', 'r', 14)
      e.sets[0] = toggleSide(set, 'R')
    })
    expect(rows()[1].sides).toMatchObject({ L: { w: 22.5 }, R: { w: 22.5 } })
    update(s => { const e = s.active.entries[0]; e.sets.push(addedWorkRow(e)) })
    expect(rows()[2].sides).toMatchObject({
      L: { w: 22.5, adpWeight: { before: 20, after: 22.5 } },
      R: { w: 22.5, adpWeight: { before: 20, after: 22.5 } },
    })
    copySet(1)
    update(s => { const e = s.active.entries[0]; e.sets[0] = toggleSide(e.sets[0], 'L'); e.sets[0] = toggleSide(e.sets[0], 'R') })
    expect(rows().slice(1).map(r => [r.sides.L.w, r.sides.R.w])).toEqual([[20, 20], [20, 20], [20, 20]])
  })

  it('keeps limb completion times in the saved workout and leaves them out of a copy', () => {
    const paired = () => makeSideSet(row({ w: 20, r: 20 }))
    const done = paired()
    done.done = true
    done.sides = { L: { ...done.sides.L, done: true, at: 30 }, R: { ...done.sides.R, done: true, at: 10 } }
    start([entry({ id: '0190', target: { side: true, reps: 24, repsMin: 16, inc: 2.5 },
      planned: { policy: 'adp', reps: 24, repsMin: 16 }, sets: [done, paired()] })])
    const saved = buildCompletedWorkout(active(), { end: 40 })
    expect(saved.entries[0].sets[0].sides).toMatchObject({ L: { at: 30 }, R: { at: 10 } })
    const copied = copyRowAt(rows(), 0)
    expect(copied[1].sides.L).not.toHaveProperty('at')
    expect(copied[1].sides.R).not.toHaveProperty('at')
  })

  it('restores untouched per-side loads when the policy leaves ADP', () => {
    const paired = () => makeSideSet(row({ w: 20, r: 20 }))
    start([entry({ id: '0190', target: { side: true, reps: 24, repsMin: 16, inc: 2.5 },
      planned: { policy: 'adp', reps: 24, repsMin: 16 }, sets: [paired(), paired()] })])
    update(s => {
      const e = s.active.entries[0]
      let set = setSideField(e.sets[0], 'L', 'r', 14)
      set = toggleSide(set, 'L')
      set = setSideField(set, 'R', 'r', 14)
      e.sets[0] = toggleSide(set, 'R')
    })
    expect(rows()[1].sides).toMatchObject({ L: { w: 22.5 }, R: { w: 22.5 } })
    update(s => { s.active.entries[0].planned.policy = 'double' })
    expect(rows()[1].sides).toMatchObject({ L: { w: 20 }, R: { w: 20 } })
    expect(rows()[1].sides.L).not.toHaveProperty('adpWeight')
    expect(rows()[1].sides.R).not.toHaveProperty('adpWeight')
  })
})

describe('ADP exposure and overrides across a plan rebuild', () => {
  it('keeps the frozen goal when the global mode changes and the plan is rebuilt', () => {
    start([entry({ target: { reps: 12, repsMin: 8, rirMin: 1, rirMax: 4 },
      planned: { policy: 'adp', first: true, reps: 12, repsMin: 8, rirMin: 1, rirMax: 4 } })])
    expect(active().entries[0].planned.adpGoal).toEqual({ rirMin: 1, rirMax: 4 })
    complete(0, { r: 8, rir: 0 })
    expect(weights()).toEqual([50, 42.5, 42.5])
    update(s => { s.targetRirEnabled = false })
    // A full plan rebuild replaces `planned`; the exposure's own goal must survive it.
    update(s => {
      const e = s.active.entries[0]
      const rebuilt = plannedOf({ ...plannedConfigOf(e), rirMin: 1, rirMax: 4 })
      rebuilt.policy = 'adp'
      rebuilt.first = true
      e.planned = rebuilt
    })
    expect(active().entries[0].planned.adpGoal).toEqual({ rirMin: 1, rirMax: 4 })
    expect(weights()).toEqual([50, 42.5, 42.5])
  })

  it('does not capture an enabled global mode in a workout started without it', () => {
    update(s => { s.targetRirEnabled = false })
    start([entry({ planned: { policy: 'adp', first: true, reps: 12, repsMin: 8 } })])
    expect(active().entries[0].planned.adpGoal).toBeNull()
    complete(0, { r: 6, rir: 0 })
    expect(weights()).toEqual([50, 45, 45])
    update(s => { s.targetRirEnabled = true })
    update(s => {
      const e = s.active.entries[0]
      const rebuilt = plannedOf({ ...plannedConfigOf(e), rirMin: 0, rirMax: 2 })
      rebuilt.policy = 'adp'
      rebuilt.first = true
      e.planned = rebuilt
    })
    expect(active().entries[0].planned.adpGoal).toBeNull()
    expect(weights()).toEqual([50, 45, 45])
  })

  it('restores untouched open rows and drops live metadata when the policy leaves ADP', () => {
    start([entry({ planned: { policy: 'adp', reps: 12, repsMin: 8, rirMin: 1, rirMax: 4 },
      sets: [row(), row(), row({ w: 52.5, weightOrigin: WEIGHT_ORIGIN_MANUAL }), row()] })])
    complete(0, { r: 8, rir: 0 })
    complete(1, { r: 12, rir: 2 })
    expect(weights()).toEqual([50, 42.5, 52.5, 42.5])
    update(s => { s.active.entries[0].planned.policy = 'double' })
    // The set completed at the live 42.5 stays factual; the manual row stays typed; the open
    // inherited row returns to the plan.
    expect(weights()).toEqual([50, 42.5, 52.5, 50])
    const e = active().entries[0]
    expect(e.planned).not.toHaveProperty('adpGoal')
    expect(e.sets.every(r => !Object.hasOwn(r, 'adpWeight') && !Object.hasOwn(r, 'adpAnchor'))).toBe(true)
  })

  it('restores and reapplies untouched rows across sessionTarget and exclusion transitions', () => {
    start([entry({ sets: [row(), row(), row({ w: 52.5, weightOrigin: WEIGHT_ORIGIN_MANUAL })] })])
    complete(0, { r: 14, rir: 2 })
    expect(weights()).toEqual([50, 55, 52.5])
    update(s => { s.active.entries[0].sessionTarget = { id: 'scheduled' } })
    expect(weights()).toEqual([50, 50, 52.5])
    expect(rows()[1]).not.toHaveProperty('adpWeight')
    update(s => { delete s.active.entries[0].sessionTarget })
    expect(weights()).toEqual([50, 55, 52.5])
    update(s => { s.active.entries[0].noProg = true })
    expect(weights()).toEqual([50, 50, 52.5])
    update(s => { delete s.active.entries[0].noProg })
    expect(weights()).toEqual([50, 55, 52.5])
  })
})

describe('ADP native explicit workout overrides', () => {
  const accept = changes => update(s => {
    const p = { kind: 'adapt', activeId: s.active.id, changes: changes.map((c, i) => ({ ...c, id: String(i), entry: 0, exId: '0025' })) }
    expect(applyAdapt(s, p, p.changes.map(c => c.id)).applied).toHaveLength(changes.length)
  })

  it('adds a fresh Coach set beside a revealed one through the native row allocator', () => {
    start([entry({ sets: [row({ r: 10 })] })])
    update(s => { s.wc.hideSuggestedRepsWidgets = true })
    const tap = liveActionEvent('rUp', state(), { workoutScreen: false })
    applyLiveEvents([tap], useStore.getState)
    const shown = structuredClone(rows()[0])
    expect(shown).toMatchObject({ r: 10, done: false, repEntered: { set: true } })
    accept([{ type: 'sets', sets: 2 }])
    expect(rows()[0]).toEqual(shown)
    expect(rows()[1]).toEqual({ w: 50, r: 10, done: false, sid: expect.any(String) })
    expect(rows()[1].sid).not.toBe(shown.sid)
  })

  it('restores the plan on a Coach-added set when its ADP anchor is undone', () => {
    start([entry({ target: { weight: 50, inc: 2.5, reps: 12, repsMin: 8 }, sets: [row(), row({ r: 10 })] })])
    const following = () => rows().slice(1).map(({ w, r }) => [w, r])
    complete(0, { r: 6 })
    expect(following()).toEqual([[45, 8]])
    accept([{ type: 'sets', sets: 2 }])
    expect(following()).toEqual([[45, 8], [45, 8]])
    update(s => { s.active.entries[0].sets[0].done = false })
    expect(following()).toEqual([[50, 10], [50, 10]])
    complete(0, { r: 6 })
    expect(following()).toEqual([[45, 8], [45, 8]])
  })

  it('keeps a Coach change accepted before the first logged set when that anchor recommends something else', () => {
    start([entry()])
    accept([{ type: 'weight', pct: -20 }, { type: 'reps', reps: 9 }])
    expect(weights()).toEqual([40, 40, 40])
    complete(0, { r: 14, rir: 2 })
    expect(weights()).toEqual([40, 40, 40])
    expect(rows().map(r => r.r)).toEqual([14, 9, 9])
  })

  it('keeps an accepted rep change after the anchor, including across anchor edit and undo', () => {
    start([entry()])
    complete(0, { r: 14, rir: 2 })
    accept([{ type: 'reps', reps: 9 }])
    expect(rows().map(r => r.r)).toEqual([14, 9, 9])
    editReps(0, 6)
    expect(rows().map(r => r.r)).toEqual([6, 9, 9])
    update(s => { s.active.entries[0].sets[0].done = false })
    expect(rows().map(r => r.r)).toEqual([6, 9, 9])
  })

  it('preserves the historical ADP scheduled override without changing native non-ADP snapshots', () => {
    const cfg = { id: '0025', reps: 12, repsMin: 8, sets: 3, weight: 50 }
    const routine = { id: 'r', ex: [cfg] }
    const S = { unit: 'kg', sessionTargets: { scheduled: { rid: 'r', d: '2026-12-03', unit: 'kg', ex: [{ id: cfg.id, rows: [{ w: 60, r: 12 }, { w: 60, r: 12 }] }] } } }
    const build = policy => withSessionTarget(S, routine, [entry({ rid: 'r', target: cfg, planned: { policy, reps: 12, repsMin: 8, first: true } })], '2026-12-03', { modeOf, isPerSide })
    start(build('adp'))
    complete(0, { r: 14, rir: 2 })
    expect(weights()).toEqual([60, 60])
    const saved = buildCompletedWorkout(active(), { end: 3000 })
    expect(saved.entries[0].planned.sessionTarget).toBe(true)
    expect(saved.entries[0]).not.toHaveProperty('sessionTarget')
    start(build('double'))
    complete(0, { r: 14, rir: 2 })
    expect(buildCompletedWorkout(active(), { end: 3000 }).entries[0].planned).not.toHaveProperty('sessionTarget')
  })
})
