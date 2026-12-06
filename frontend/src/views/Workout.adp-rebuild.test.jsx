// @vitest-environment happy-dom
// F11 through the real store: a same-slot settings save must keep a manual open work row, and
// the store's live ADP pass must still own the inherited rows (including across anchor undo).
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { WEIGHT_ORIGIN_MANUAL } from '../lib/workout-model.js'
import { menuItemsOf } from '../lib/menu-items.js'
import { buildSessionEntries } from '../lib/session-start.js'
import { buildCombinedEntries } from '../lib/session-merge.js'
import { buildCompletedWorkout } from '../lib/finish-workout.js'
import { applyLiveEvents, liveActionEvent } from '../lib/live-activity.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))
const sheets = vi.hoisted(() => ({ exConfigSheet: vi.fn(), menuSheet: vi.fn() }))
vi.mock('../sheets.jsx', async importOriginal => ({
  ...(await importOriginal()),
  exConfigSheet: sheets.exConfigSheet,
  menuSheet: sheets.menuSheet,
}))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))

const ADP = { mode: 'reps', sets: 3, reps: 12, repsMin: 8, weight: 50, prog: 'adp' }
const SIDE = { mode: 'reps', sets: 2, reps: 24, repsMin: 16, weight: 20, side: true, prog: 'adp' }
const GOAL = { rirMin: 0, rirMax: 2 }
const anchor = () => ({ w: 50, r: 14, done: true, rir: 2, at: 1 })
const manual = () => ({ w: 52.5, r: 7, done: false, weightOrigin: WEIGHT_ORIGIN_MANUAL, adpReps: { manual: true } })
const entry = sets => ({
  id: '0025',
  target: { ...ADP },
  planned: { policy: 'adp', reps: 12, repsMin: 8, weight: 50, adpGoal: null, first: true },
  plan: { policy: 'adp', kind: 'hold', weight: 50, why: ['Hold'] },
  sets,
})
const sideEntry = sets => ({
  id: '0190',
  target: { ...SIDE },
  planned: { policy: 'adp', reps: 24, repsMin: 16, weight: 20, adpGoal: null, first: true },
  plan: { policy: 'adp', kind: 'hold', weight: 20, why: ['Hold'] },
  sets,
})
const fullEntry = (sets, goal = GOAL) => ({
  ...entry(sets),
  target: { ...ADP, rirMin: goal.rirMin, rirMax: goal.rirMax },
  planned: { ...entry(sets).planned, adpGoal: goal },
})

let root, container
beforeEach(() => {
  vi.clearAllMocks()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
})
afterEach(() => {
  if (root) act(() => root.unmount())
  if (container) container.remove()
  root = container = null
})

async function mount(sets, custom, targetRirEnabled = false, extra = {}) {
  const S = clone(DEF)
  S.unit = 'kg'
  S.targetRirEnabled = targetRirEnabled
  S.active = { id: 'adp-rebuild', d: '2026-12-03', start: Date.now(), name: 'ADP', cur: 0, entries: [custom || entry(sets)] }
  Object.assign(S, clone(extra))
  useStore.setState({ S, user: null })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(<MemoryRouter><Workout /></MemoryRouter>) })
}

async function save(cfg) {
  const more = container.querySelector('button[aria-label="More"]')
  expect(more).toBeTruthy()
  await act(async () => { more.click() })
  const settings = menuItemsOf(sheets.menuSheet.mock.calls.at(-1)[0]).find(item => item.label === 'Exercise settings')
  expect(settings).toBeTruthy()
  await act(async () => { settings.onClick() })
  const saveCb = sheets.exConfigSheet.mock.calls.at(-1)[2]
  await act(async () => { saveCb(cfg) })
  return useStore.getState().S.active.entries[0]
}

const rows = () => useStore.getState().S.active.entries[0].sets

async function mountHidden(id, { prog, ...slot }) {
  const st = { unit: 'kg', routines: [{ id: 'r', prog, ex: [{ id, ...slot }] }], workouts: [],
    wc: { ...DEF.wc, hideSuggestedReps: true, hideSuggestedRepsWidgets: true } }
  await mount(null, buildCombinedEntries(st, ['r']).entries[0], false, st)
}

function widgetStep(key) {
  const event = liveActionEvent(key, useStore.getState().S, { workoutScreen: false })
  act(() => { applyLiveEvents([event], useStore.getState) })
  return event
}

async function undoAnchor() {
  await act(async () => {
    useStore.getState().update(s => { s.active.entries[0].sets[0].done = false })
  })
}

const scopedEntry = (scope, goal = GOAL) => {
  const out = fullEntry([anchor(), { w: 50, r: 12, done: false }], goal)
  out.planned.adpScope = scope
  return out
}

// A finished exposure under one Last time means, so the opener visibly depends on the
// exposure's recorded scope: 12@2 at the top of 8-12 earns one step only when it matches.
function completedPrior(scope, goal = GOAL, targetRirEnabled = true) {
  const routine = { id: 'r', ex: [{ ...ADP, id: '0025', ...goal }] }
  const st = { unit: 'kg', targetRirEnabled, lastFrom: scope, workouts: [], routines: [routine] }
  const built = buildSessionEntries(st, routine)[0]
  built.sets = [{ w: 50, r: 12, done: true, rir: goal.rirMax, at: 1 }]
  return buildCompletedWorkout({ id: 'prior', d: '2026-12-02', start: 1000, routineIds: ['r'], entries: [built] }, { end: 2000 })
}

function finishActive() {
  const S = clone(useStore.getState().S)
  S.active.entries.forEach(e => e.sets.forEach(x => { x.done = true }))
  return buildCompletedWorkout({ ...S.active, id: 'finished', d: '2026-12-03', routineIds: ['r'] }, { end: Date.now() })
}

function nextState(finished, scope, goal = GOAL) {
  const S = clone(useStore.getState().S)
  S.lastFrom = scope
  S.workouts = [completedPrior(scope, goal), finished]
  S.routines = [{ id: 'r', name: 'R', ex: [{ ...ADP, id: '0025', ...goal }] }]
  return S
}

describe('a settings save with live ADP', () => {
  it.each([false, true])('keeps the revealed fallback through a set-count edit (manual weight: %s)', async manualWeight => {
    await mountHidden('0025', { ...ADP, inc: 2.5 })
    const anchorReps = r => act(() => useStore.getState().update(s => {
      Object.assign(s.active.entries[0].sets[0], { done: true, r, at: s.active.start })
    }))
    anchorReps(10)
    const sid = rows()[1].sid
    if (manualWeight) widgetStep('wUp')
    const reveal = widgetStep('rUp')
    expect(reveal).toMatchObject({ sid, value: 10, revealR: ['set'] })
    expect(reveal.forecast).toBeUndefined()
    anchorReps(6)
    const field = () => container.querySelector('input[aria-label="Set 2: Reps"]').value
    expect(field()).toBe('10')
    const saved = await save({ ...useStore.getState().S.active.entries[0].target, sets: 4 })
    expect(saved.sets[1]).toMatchObject({ sid, repEntered: { set: true }, done: false })
    expect(saved.sets.map(r => [r.w, r.r])).toEqual([[50, 6], [manualWeight ? 52.5 : 45, 10], [45, 8], [45, 8]])
    expect(field()).toBe('10')
  })

  it('keeps only the revealed limb when its partner and both loads are rebuilt', async () => {
    await mountHidden('0190', SIDE)
    const toggleLeft = () => act(() => container.querySelector('[aria-label="Set 1 (Left) done"]').click())
    toggleLeft()
    expect(widgetStep('rUp')).toMatchObject({ value: 12, revealR: ['R'] })
    toggleLeft()
    const sid = rows()[0].sid
    const saved = await save({ ...useStore.getState().S.active.entries[0].target, weight: 25, reps: 20 })
    expect(saved.sets[0]).toMatchObject({ sid, r: 22, repEntered: { R: true }, sides: {
      L: { w: 25, r: 10, done: false }, R: { w: 25, r: 12, done: false },
    } })
    expect([...container.querySelectorAll('input[aria-label*="Reps"]')].slice(0, 2).map(x => x.value)).toEqual(['', '12'])
  })

  it('keeps the manual row while inherited rows take the anchor correction', async () => {
    const typed = manual()
    await mount([anchor(), typed, { w: 50, r: 12, done: false }])
    const saved = await save({ ...ADP, sets: 4 })

    expect(saved.sets).toHaveLength(4)
    expect(saved.sets[0]).toMatchObject({ w: 50, r: 14, done: true })
    expect(saved.sets[1]).toMatchObject(typed)
    expect(saved.sets.slice(2).map(r => [r.w, r.r])).toEqual([[55, 12], [55, 12]])
    expect(saved.sets.slice(2).every(r => r.adpWeight?.after === 55)).toBe(true)
  })

  it('keeps manual exceptions after preceding inherited rows rather than moving them forward', async () => {
    const typed = manual()
    await mount([anchor(), { w: 50, r: 12, done: false }, typed])
    const saved = await save({ ...ADP, sets: 4 })
    expect(saved.sets[1]).toMatchObject({ w: 55, r: 12, done: false })
    expect(saved.sets[2]).toMatchObject(typed)
  })

  it('drops the manual row the smaller count cannot hold, and undo restores inherited rows', async () => {
    const typed = manual()
    await mount([anchor(), typed, { w: 50, r: 12, done: false }, { ...manual(), w: 57.5, r: 9 }])
    const saved = await save({ ...ADP, sets: 3 })
    expect(saved.sets).toHaveLength(3)
    expect(saved.sets[0]).toMatchObject({ w: 50, r: 14, done: true })
    expect(saved.sets[1]).toMatchObject(typed)
    expect(saved.sets[2]).toMatchObject({ w: 55, r: 12 })
    expect(saved.sets[2].adpWeight).toMatchObject({ before: 50, after: 55 })

    await act(async () => {
      useStore.getState().update(s => { s.active.entries[0].sets[0].done = false })
    })
    expect(rows()[0].done).toBe(false)
    expect(rows()[1]).toMatchObject(typed)
    expect(rows()[2]).toMatchObject({ w: 50, r: 12 })
    expect(rows()[2]).not.toHaveProperty('adpWeight')
  })

  it('keeps a manual rep count and takes the new plan weight after the anchor is undone', async () => {
    await mount([anchor(), { sid: 'manual-open', note: 'grip', w: 50, r: 7, done: false, adpReps: { manual: true } }, { w: 50, r: 12, done: false }])
    await save({ ...ADP, weight: 60, repsMin: 6, reps: 10, sets: 4 })
    expect(rows()[1]).toMatchObject({ sid: 'manual-open', note: 'grip', w: 57.5, r: 7 })
    expect(rows()[2]).toMatchObject({ w: 57.5, r: 10 })

    await undoAnchor()
    expect(rows()[1]).toMatchObject({ w: 60, r: 7 })
    expect(rows()[2]).toMatchObject({ w: 60, r: 10 })
  })

  it('keeps a manual weight and takes the new rep hint', async () => {
    await mount([anchor(), { w: 52.5, r: 12, done: false, weightOrigin: WEIGHT_ORIGIN_MANUAL }, { w: 50, r: 12, done: false }])
    await save({ ...ADP, weight: 60, repsMin: 6, reps: 10, sets: 4 })
    expect(rows()[1]).toMatchObject({ w: 52.5, r: 10 })
    expect(rows()[2]).toMatchObject({ w: 57.5, r: 10 })

    await undoAnchor()
    expect(rows()[1]).toMatchObject({ w: 52.5, r: 10 })
    expect(rows()[2]).toMatchObject({ w: 60, r: 10 })
    expect(rows()[2]).not.toHaveProperty('adpWeight')
  })

  it('keeps the exposure target when a settings save changes it, through undo and finish', async () => {
    await mount([anchor(), { w: 50, r: 12, done: false }], fullEntry([anchor(), { w: 50, r: 12, done: false }]), true)
    const saved = await save({ ...ADP, rirMin: 1, rirMax: 4 })
    expect(saved.planned.adpGoal).toEqual(GOAL)
    expect(saved.sets[1].w).toBe(55)

    const active = clone(useStore.getState().S.active)
    active.entries.forEach(e => e.sets.forEach(x => { x.done = true }))
    const finished = buildCompletedWorkout({ ...active, id: 'finished', d: '2026-12-03', routineIds: ['r'] }, { end: Date.now() })
    expect(finished.entries[0].planned.adpGoal).toEqual(GOAL)
    const st = {
      unit: 'kg', targetRirEnabled: true, workouts: [finished],
      routines: [{ id: 'r', ex: [{ ...ADP, id: '0025', rirMin: 1, rirMax: 4 }] }],
    }
    const next = buildSessionEntries(st, st.routines[0])[0]
    expect(next.planned.adpGoal).toEqual({ rirMin: 1, rirMax: 4 })
    expect(next.sets[0].w).toBe(50)

    await undoAnchor()
    expect(rows()[1].w).toBe(50)
  })

  it('keeps the exposure target when a settings save changes it the other way', async () => {
    const low = () => ({ w: 50, r: 6, done: true, rir: 2, at: 1 })
    await mount([low(), { w: 50, r: 12, done: false }], fullEntry([low(), { w: 50, r: 12, done: false }], { rirMin: 1, rirMax: 4 }), true)
    const saved = await save({ ...ADP, rirMin: 0, rirMax: 2 })
    expect(saved.planned.adpGoal).toEqual({ rirMin: 1, rirMax: 4 })
    expect(saved.sets[1].w).toBe(42.5)
    await undoAnchor()
    expect(rows()[1].w).toBe(50)
  })

  it('keeps a simplified exposure simplified when its target is configured', async () => {
    await mount([anchor(), { w: 50, r: 12, done: false }])
    const saved = await save({ ...ADP, rirMin: 0, rirMax: 2 })
    expect(saved.planned.adpGoal).toBeNull()
    expect(saved.sets[1].w).toBe(55)
  })

  it.each([['routine', 'compatible'], ['compatible', 'routine']])(
    'keeps a %s exposure built and stamped under its recorded scope when Last time means becomes %s',
    async (openedScope, selectedScope) => {
      await mount(null, scopedEntry(openedScope), true, { workouts: [completedPrior(openedScope)] })
      useStore.getState().update(s => { s.lastFrom = selectedScope })

      const saved = await save({ ...ADP, ...GOAL, sets: 4 })
      expect(saved.planned.adpScope).toBe(openedScope)
      expect(saved.plan).toMatchObject({ policy: 'adp', kind: 'up', weight: 52.5 })
      expect(saved.sets.slice(1).map(r => r.w)).toEqual([55, 55, 55])

      const st = nextState(finishActive(), openedScope)
      const next = buildSessionEntries(st, st.routines[0])[0]
      expect(next.planned.adpScope).toBe(openedScope)
      expect(next.plan).toMatchObject({ policy: 'adp', kind: 'up', weight: 55 })
    }
  )

  it.each([false, true])('keeps inherited routine scope through a set-count edit (Target RIR: %s)', async targetRirEnabled => {
    const { prog, ...slot } = ADP
    const routine = { id: 'r', prog, ex: [{ ...slot, id: '0025' }] }
    const st = { unit: 'kg', lastFrom: 'routine', targetRirEnabled, routines: [routine], workouts: [completedPrior('routine', GOAL, targetRirEnabled)] }
    const [opened] = buildCombinedEntries(st, ['r']).entries
    expect(opened.sets[0].w).toBe(52.5)
    await mount(null, opened, targetRirEnabled, st)
    await act(async () => { useStore.getState().update(s => { s.lastFrom = 'any' }) })
    const saved = await save({ ...opened.target, sets: 4 })
    expect([saved.planned.adpScope, saved.sets.map(r => r.w)]).toEqual(['routine', [52.5, 52.5, 52.5, 52.5]])

    await act(async () => { useStore.getState().update(s => { Object.assign(s.active.entries[0].sets[0], { done: true, r: 14, rir: 2 }) }) })
    expect(rows()[1].w).toBe(57.5)
    await undoAnchor()
    expect(rows()[1].w).toBe(52.5)

    const next = buildSessionEntries({ ...st, lastFrom: 'any', workouts: [...st.workouts, finishActive()] }, routine)[0]
    expect(next.planned.adpScope).toBe('any')
    expect(next.plan).toMatchObject({ kind: 'first', weight: 52.5 })
  })

  it('builds the rebuilt opener under the exposure goal when a settings save changes it', async () => {
    await mount(null, scopedEntry('routine'), true, { workouts: [completedPrior('routine')] })
    const saved = await save({ ...ADP, rirMin: 1, rirMax: 4, sets: 4 })
    expect(saved.planned.adpGoal).toEqual(GOAL)
    expect(saved.plan).toMatchObject({ policy: 'adp', kind: 'up', weight: 52.5 })
    // The change still belongs to the next exposure, not the rebuilt one.
    expect(saved.target).toMatchObject({ rirMin: 1, rirMax: 4 })
    expect(saved.planned).toMatchObject({ rirMin: 1, rirMax: 4 })
  })

  it('keeps the legacy no-recorded-scope rebuild on the current selector and continues', async () => {
    const legacy = fullEntry([anchor(), { w: 50, r: 12, done: false }])
    delete legacy.planned.adpScope
    await mount(null, legacy, true, { workouts: [completedPrior('routine')] })
    useStore.getState().update(s => { s.lastFrom = 'compatible' })

    const saved = await save({ ...ADP, ...GOAL, sets: 4 })
    expect(saved.planned.adpScope).toBe('compatible')

    const st = nextState(finishActive(), 'compatible')
    const next = buildSessionEntries(st, st.routines[0])[0]
    expect(next.plan).toMatchObject({ policy: 'adp', kind: 'up', weight: 55 })
  })

  it('keeps each manual limb field while its partner follows the new plan', async () => {
    const weightManual = { w: 22.5, r: 16, done: false, sides: {
      L: { w: 22.5, r: 8, done: false, weightOrigin: WEIGHT_ORIGIN_MANUAL },
      R: { w: 20, r: 8, done: false },
    } }
    const repsManual = { w: 20, r: 15, done: false, sides: {
      L: { w: 20, r: 8, done: false },
      R: { w: 20, r: 7, done: false, adpReps: { manual: true } },
    } }
    const sideAnchor = () => ({ w: 20, r: 20, done: true, rir: 2, at: 1, sides: {
      L: { w: 20, r: 10, done: true }, R: { w: 20, r: 10, done: true },
    } })
    await mount(null, sideEntry([sideAnchor(), weightManual, repsManual]))
    await save({ ...SIDE, sets: 3, weight: 25 })
    expect(rows()[1].sides.L).toMatchObject({ w: 22.5, r: 10, weightOrigin: WEIGHT_ORIGIN_MANUAL })
    expect(rows()[1].sides.R).toMatchObject({ w: 20, r: 10 })
    expect(rows()[2].sides.L).toMatchObject({ w: 20, r: 10 })
    expect(rows()[2].sides.R).toMatchObject({ w: 20, r: 7, adpReps: { manual: true } })

    await undoAnchor()
    expect(rows()[1].sides.L).toMatchObject({ w: 22.5, r: 12 })
    expect(rows()[1].sides.R).toMatchObject({ w: 25, r: 12 })
    expect(rows()[2].sides.L).toMatchObject({ w: 25, r: 12 })
    expect(rows()[2].sides.R).toMatchObject({ w: 25, r: 7, adpReps: { manual: true } })
  })
})
