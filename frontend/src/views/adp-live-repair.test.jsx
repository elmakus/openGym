// @vitest-environment happy-dom
// Sol-full findings 3-4 (T20/T66): live inventory reevaluation + live hold reason on Workout/Focus.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { buildSessionEntries } from '../lib/session-start.js'
import { switchGym } from '../lib/gym-inventory.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let root, container
const lift = { id: '0025', mode: 'reps', sets: 3, reps: 12, repsMin: 8, weight: 50, inc: 2.5, prog: 'adp' }
const START = new Date('2026-12-02T17:00:00').getTime()
const state = (cfg = lift) => ({
  ...structuredClone(DEF), unit: 'kg', targetRirEnabled: true, lastFrom: 'routine',
  workouts: [], routines: [{ id: 'audit-r', name: 'Audit', ex: [cfg] }],
})
const begin = S => {
  useStore.setState({ S, user: null })
  useStore.getState().update(s => {
    const r = s.routines[0]
    s.active = { id: 'audit-workout', d: '2026-12-02', start: START, name: r.name,
      cur: 0, routineId: r.id, entries: buildSessionEntries(s, r) }
  })
}
const entry = () => useStore.getState().S.active.entries[0]
const logFirst = (r, rir) => useStore.getState().update(s => {
  Object.assign(s.active.entries[0].sets[0], { r, rir, done: true, at: Date.now() })
})
async function mount() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}
async function unmount() {
  if (root) await act(async () => root.unmount())
  container?.remove()
  root = container = null
}
beforeEach(() => {
  vi.clearAllMocks()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
})
afterEach(async () => { await unmount() })

it('T20: a live below-range hold explains the equipment limit on the workout screen', async () => {
  const cfg = { ...lift, id: '0289' }
  begin({ ...state(cfg), dumbbells: { kg: { weights: [50, 60] } } })
  logFirst(6, 2)
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([50, 50])
  await mount()
  expect(container.textContent).toContain('No lighter weight is available.')
})

it('T20/Focus: the same live hold reason shows in the focus view', async () => {
  const cfg = { ...lift, id: '0289' }
  begin({ ...state(cfg), dumbbells: { kg: { weights: [50, 60] } } })
  logFirst(6, 2)
  useStore.getState().update(s => { s.active.workoutView = 'focus' })
  await mount()
  expect(container.textContent).toContain('No lighter weight is available.')
})

it('T66: editing the current gym rack recomputes inherited unfinished rows immediately', () => {
  const cfg = { ...lift, id: '0289' }
  begin({ ...state(cfg), dumbbells: { kg: { weights: [50, 55, 60] } } })
  logFirst(14, 2)
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([55, 55])
  // A hand-set later row and the completed anchor are facts, not recommendations.
  useStore.getState().update(s => {
    Object.assign(s.active.entries[0].sets[2], { w: 52.5, weightOrigin: 'manual' })
  })
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([55, 52.5])
  useStore.getState().update(s => { s.dumbbells.kg.weights = [50, 60] })
  expect(entry().sets[0]).toMatchObject({ w: 50, r: 14, done: true })
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([60, 52.5])
})

it('T66/gym-switch: switching the current gym reevaluates from the same factual anchor', () => {
  const cfg = { ...lift, id: '0289' }
  const S = state(cfg)
  S.dumbbells = { kg: { weights: [50, 55, 60], _ts: 100 } }
  S.equipProfiles = [
    { id: 'home', name: 'Home', equipment: ['dumbbell'], dumbbells: { kg: { weights: [50, 55, 60], _ts: 100 } }, _ts: 10 },
    { id: 'big', name: 'Big', equipment: ['dumbbell'], dumbbells: { kg: { weights: [50, 60], _ts: 100 } }, _ts: 11 },
  ]
  S.activeEquipId = 'home'
  begin(S)
  logFirst(14, 2)
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([55, 55])
  useStore.getState().update(s => { switchGym(s, 'big') })
  expect(entry().sets[0]).toMatchObject({ w: 50, r: 14, done: true })
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([60, 60])
})

it('T66/sync: a synced inventory change reevaluates on the settlement boundary', () => {
  const cfg = { ...lift, id: '0289' }
  const S = state(cfg)
  S.dumbbells = { kg: { weights: [50, 55, 60], _ts: 100 } }
  S.equipProfiles = [
    { id: 'home', name: 'Home', equipment: ['dumbbell'], dumbbells: { kg: { weights: [50, 55, 60], _ts: 100 } }, _ts: 10 },
  ]
  S.activeEquipId = 'home'
  begin(S)
  logFirst(14, 2)
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([55, 55])
  // Another device removed 55 from this gym; the merge lands here with a newer stamp.
  const synced = structuredClone(useStore.getState().S)
  synced.equipProfiles[0].dumbbells = { kg: { weights: [50, 60], _ts: 200 } }
  useStore.setState({ S: synced, user: null })
  useStore.getState().update(() => {})
  expect(useStore.getState().S.dumbbells.kg.weights).toEqual([50, 60])
  expect(entry().sets[0]).toMatchObject({ w: 50, r: 14, done: true })
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([60, 60])
})

it('T68/UI: a weighted zero hold shows the limit, an assisted zero climb shows none', async () => {
  const bw = [{ d: '2026-12-01', w: 80 }]
  const prior = (id, weight, r, rir) => ({
    id: 'older', d: '2026-12-01', adpBw: 80, routineId: 'audit-r',
    entries: [{ id, target: { id, weight }, planned: { id, prog: 'adp', sets: 3, reps: 12, repsMin: 8, weight, inc: 2.5, policy: 'adp', adpGoal: { rirMin: 0, rirMax: 2 } },
      sets: [{ w: weight, r, rir, done: true }] }],
  })
  // Weighted pull-up at zero added, below range: no lighter load exists.
  begin({ ...state({ ...lift, id: '0841', weight: 5 }), bodyweight: bw, workouts: [prior('0841', 5, 6, 2)] })
  expect(entry().sets[0]).toMatchObject({ w: 0, adpZero: true })
  logFirst(6, 2)
  expect(entry().plan.liveWhy).toEqual(['No lighter weight is available.'])
  await mount()
  expect(container.textContent).toContain('No lighter weight is available.')
  await unmount()
  // Assisted pull-up at zero help, above range: reps climb instead of a limit.
  begin({ ...state({ ...lift, id: '0017', weight: 2.5 }), bodyweight: bw, workouts: [prior('0017', 2.5, 14, 2)] })
  expect(entry().sets[0]).toMatchObject({ w: 0, adpZero: true })
  logFirst(14, 2)
  expect(entry().plan.liveWhy).toBeUndefined()
  await mount()
  expect(container.textContent).not.toContain('No lighter weight is available.')
  expect(container.textContent).not.toContain('No heavier weight is available.')
})

it('T20/undo: undoing the anchor clears the live hold reason and restores inherited rows', () => {
  const cfg = { ...lift, id: '0289' }
  begin({ ...state(cfg), dumbbells: { kg: { weights: [50, 55, 60] } } })
  logFirst(14, 2)
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([55, 55])
  useStore.getState().update(s => { Object.assign(s.active.entries[0].sets[0], { done: false }) })
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([50, 50])
  expect(entry().plan.liveWhy).toBeUndefined()

  begin({ ...state(cfg), dumbbells: { kg: { weights: [50, 60] } } })
  logFirst(6, 2)
  expect(entry().plan.liveWhy).toEqual(['No lighter weight is available.'])
  useStore.getState().update(s => { Object.assign(s.active.entries[0].sets[0], { done: false }) })
  expect(entry().plan.liveWhy).toBeUndefined()
})

it('T20/clear: a permitting grid or an exclusion clears the live hold reason', () => {
  const cfg = { ...lift, id: '0289' }
  begin({ ...state(cfg), dumbbells: { kg: { weights: [50, 60] } } })
  logFirst(6, 2)
  expect(entry().plan.liveWhy).toEqual(['No lighter weight is available.'])
  useStore.getState().update(s => { s.dumbbells.kg.weights = [45, 50, 60] })
  expect(entry().plan.liveWhy).toBeUndefined()
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([45, 45])

  begin({ ...state(cfg), dumbbells: { kg: { weights: [50, 60] } } })
  logFirst(6, 2)
  expect(entry().plan.liveWhy).toEqual(['No lighter weight is available.'])
  useStore.getState().update(s => { s.active.entries[0].noProg = true })
  expect(entry().plan.liveWhy).toBeUndefined()
})

it('a current successful live correction supersedes a stale opening equipment limit', async () => {
  const cfg = { ...lift, id: '0289' }
  begin({ ...state(cfg), dumbbells: { kg: { weights: [45, 50, 60] } } })
  useStore.getState().update(s => {
    s.active.entries[0].plan = { policy: 'adp', kind: 'hold', why: ['No lighter weight is available.'] }
  })
  logFirst(6, 2)
  expect(entry().sets.slice(1).map(row => row.w)).toEqual([45, 45])
  await mount()
  expect(container.textContent).not.toContain('No lighter weight is available.')
})
