// @vitest-environment happy-dom
import { LANGS, DERIVED_LOCALES } from './lib/i18n-core.js'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { swapActiveWorkoutExercise } from './sheets.jsx'
import { EXDB } from './lib/exercises.js'
import { buildCombinedEntries } from './lib/session-merge.js'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'

const clone = value => JSON.parse(JSON.stringify(value))
const ids = EXDB.slice(0, 3).map(exercise => exercise.id)
const mounted = []

function renderTop() {
  const sheet = useUI.getState().sheets.at(-1)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return host
}

function entry(id, done = false) {
  return {
    id,
    target: { mode: 'reps', sets: 1, reps: 5, weight: 40 },
    sets: [{ w: 40, r: 5, done }]
  }
}

function installActive() {
  const S = clone(DEF)
  S.active = {
    id: 'swap-test', d: '2026-08-27', start: Date.now(), routineId: null,
    name: 'Swap test', bw: null, cur: 1,
    entries: [entry(ids[0]), entry(ids[0]), entry(ids[1])]
  }
  useStore.setState({ S, user: null, ready: true })
}

function submitSwap(index, exercise, config) {
  swapActiveWorkoutExercise(index)
  const picker = useUI.getState().sheets.at(-1)
  const pickerView = picker.render(picker.close)
  act(() => pickerView.props.onPick(exercise))
  const configSheet = useUI.getState().sheets.at(-1)
  const configView = configSheet.render(configSheet.close)
  act(() => configView.props.onSave(config))
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  localStorage.clear()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  useUI.setState({ sheets: [], timer: null, work: null })
  installActive()
})

afterEach(() => {
  act(() => { mounted.splice(0).forEach(root => root.unmount()) })
})

describe('active exercise swap sheet flow', () => {
  it.each([
    ['a relock', a => { a.structureUnlocked = false }],
    ['another workout', a => { a.id = 'next' }],
    ['the saved editor with the same id', a => { a.editingWorkoutId = a.id }],
    ['undo of the only logged limb', a => { a.entries[1].sets[0].sides.L.done = false }],
    ['a different occurrence of the same exercise', a => { [a.entries[0], a.entries[1]] = [a.entries[1], a.entries[0]] }],
  ])('a pending Continue after %s changes neither the workout nor its timers', (_, change) => {
    const update = fn => useStore.getState().update(s => fn(s.active), false)
    update(a => {
      a.structureUnlocked = true
      a.routineIds = ['push']
      a.entries[1].sets[0] = { sid: 'selected', sides: { L: { w: 40, r: 5, done: true }, R: { w: 40, r: 5, done: false } } }
    })
    submitSwap(1, EXDB[2], { sets: 1, reps: 8, weight: 20 })
    const confirm = useUI.getState().sheets.at(-1).render(() => {}).props.onConfirm
    update(change)
    useUI.getState().startWork(30, 'Hold', vi.fn())
    const before = useStore.getState().S, work = useUI.getState().work
    act(() => confirm())
    expect(useStore.getState().S).toBe(before)
    expect(useUI.getState().work).toBe(work)
  })

  it('confirms a partial limb swap and leaves the completed limb with its original exercise', () => {
    const S = useStore.getState().S
    S.active.entries[0].sets = [{ w: 40, r: 5, done: false, sides: { L: { w: 40, r: 5, done: true }, R: { w: 40, r: 5, done: false } } }]
    submitSwap(0, EXDB[2], { mode: 'reps', sets: 1, reps: 8, weight: 30, prog: 'linear' })
    const confirm = useUI.getState().sheets.at(-1)
    expect(confirm?.render(confirm.close).props.onConfirm).toBeTypeOf('function')
    act(() => confirm.render(confirm.close).props.onConfirm())
    const entries = useStore.getState().S.active.entries
    expect(entries.map(e => e.id)).toEqual([ids[0], ids[2], ids[0], ids[1]])
    expect(entries[0].sets[0].sides.L.done).toBe(true)
  })

  it('preserves the planned position of a reordered slot', () => {
    const S = useStore.getState().S
    S.routines = [{ id: 'r', ex: [] }]
    S.active.entries[0].rid = 'r'
    S.active.entries[0].planned = { sets: 1, reps: 5, weight: 40, first: false, policy: 'linear' }
    S.active.entries[1].rid = 'r'
    S.active.entries[1].planned = { sets: 1, reps: 5, weight: 40, first: true, policy: 'linear' }
    submitSwap(0, EXDB[2], { mode: 'reps', sets: 1, reps: 5, weight: 30, prog: 'linear' })
    expect(useStore.getState().S.active.entries.slice(0,2).map(e => e.planned.first)).toEqual([false, true])
  })

  it('keeps the known planned position of a fresh timed slot swapped to reps', () => {
    const S = useStore.getState().S
    const cfg = { id: '0025', mode: 'reps', sets: 1, reps: 5, weight: 30, prog: 'linear' }
    const routine = { id: 'r', ex: [{ id: ids[0], mode: 'time', sets: 1, sec: 30 }] }
    S.routines = [routine]
    S.lastFrom = 'compatible'
    S.workouts = [{ id: 'old', d: '2026-08-20', start: 1, entries: [{
      id: cfg.id, rid: 'other', target: { ...cfg, weight: 90 },
      planned: { sets: 1, reps: 5, weight: 30, policy: 'linear', first: true },
      sets: [{ w: 90, r: 5, done: true }]
    }] }]
    S.active.entries = buildCombinedEntries(S, ['r']).entries
    S.active.routineIds = ['r']
    S.active.structureUnlocked = true
    submitSwap(0, EXDB.find(e => e.id === cfg.id), cfg)
    const [out] = useStore.getState().S.active.entries
    expect(out.planned.first).toBe(true)
    expect(out.sets[0].w).toBe(92.5)
  })

  it('invalidates a timed callback and replaces only the selected duplicate', () => {
    const callback = vi.fn()
    useUI.getState().startWork(5, 'Hold', callback)

    submitSwap(1, EXDB[2], { mode: 'reps', sets: 2, reps: 8, weight: 30, note: 'New target' })
    vi.advanceTimersByTime(10_000)

    const active = useStore.getState().S.active
    expect(useUI.getState().work).toBeNull()
    expect(callback).not.toHaveBeenCalled()
    expect(active.entries.map(value => value.id)).toEqual([ids[0], ids[2], ids[1]])
    expect(active.entries[1].target).toMatchObject({ mode: 'reps', sets: 2, reps: 8, weight: 30, note: 'New target' })
    expect(active.entries[0].sets).toEqual([{ w: 40, r: 5, done: false }])
    expect(active.entries[2].sets).toEqual([{ w: 40, r: 5, done: false }])
    expect(active.cur).toBe(1)
  })
})

// Discord, tharun_01: swapping an exercise while resting took the countdown and its Skip away
// until the next set. The rest is not the swap's business: it keeps running, pointing at its set.
describe('a rest running through a swap', () => {
  it('keeps running when the next exercise is replaced in place', () => {
    useUI.getState().startRest(90, 0, { forSet: 0 })
    submitSwap(1, EXDB[2], { mode: 'reps', sets: 2, reps: 8, weight: 30 })
    const rest = useUI.getState().timer
    expect(rest).not.toBeNull()
    expect(rest.ready).toBeFalsy()
    expect(rest.forIdx).toBe(0)
    expect(rest.forSet).toBe(0)
  })

  it('follows its set when the replacement is inserted before it', () => {
    const S = useStore.getState().S
    useStore.setState({ S: { ...S, active: { ...S.active, entries: [entry(ids[0], true), entry(ids[1], true), entry(ids[2])] } } })
    useUI.getState().startRest(90, 1, { forSet: 0 })
    submitSwap(0, EXDB[2], { mode: 'reps', sets: 1, reps: 8, weight: 30 })
    const confirm = useUI.getState().sheets.at(-1)
    act(() => confirm.render(confirm.close).props.onConfirm())
    expect(useStore.getState().S.active.entries.map(e => e.id)).toEqual([ids[0], ids[2], ids[1], ids[2]])
    const rest = useUI.getState().timer
    expect(rest).not.toBeNull()
    expect(rest.forIdx).toBe(2)
    expect(rest.forSet).toBe(0)
  })
})

// A slot of a routine kept out of progression (rehab, deload) stays out when it is swapped,
// whether the replacement takes its place or, beside logged sets, goes in after it.
describe('swapping an exercise kept out of progression', () => {
  const install = done => {
    const S = clone(DEF)
    S.routines = [{ id: 'rehab', name: 'Rehab', excludeFromProgression: true, ex: [] }]
    S.active = {
      id: 'swap-noprog', d: '2026-08-27', start: Date.now(), routineIds: ['rehab'], structureUnlocked: true, name: 'Rehab', bw: null, cur: 0,
      entries: [{ ...entry(ids[0], done), rid: 'rehab', noProg: true }],
    }
    useStore.setState({ S, user: null })
  }

  it('keeps it out when the replacement takes the slot', () => {
    install(false)
    submitSwap(0, EXDB[2], { mode: 'reps', sets: 1, reps: 12, weight: 10 })
    const [swapped] = useStore.getState().S.active.entries
    expect(swapped).toMatchObject({ id: ids[2], rid: 'rehab', noProg: true })
    expect(swapped.plan.kind).toBe('off')
  })

  it('keeps it out when the replacement goes in after logged sets', () => {
    install(true)
    submitSwap(0, EXDB[2], { mode: 'reps', sets: 1, reps: 12, weight: 10 })
    const confirm = useUI.getState().sheets.at(-1)
    act(() => confirm.render(confirm.close).props.onConfirm())
    const entries = useStore.getState().S.active.entries
    expect(entries.map(e => e.id)).toEqual([ids[0], ids[2]])
    expect(entries[1]).toMatchObject({ rid: 'rehab', noProg: true })
    expect(entries[1].plan.kind).toBe('off')
  })
})

describe('active exercise swap locale coverage', () => {
  const required = [
    'Swap exercise',
    'Swap exercise?',
    'Logged sets stay with the original exercise. Choose where the replacement belongs.',
    'Keep replacement in this group',
    'Insert after this group',
    'Logged sets stay with the original exercise. The replacement will be inserted afterward.'
  ]
  const packs = import.meta.glob('./locales/*.js', { eager: true, import: 'default' })

  it('defines every new prompt in all twelve locale packs', () => {
    // Minus English (the source language) and minus any derived locale, which transforms its
    // base language's pack at load time instead of shipping one.
    const packed = Object.keys(LANGS).filter(code => code !== 'en' && !DERIVED_LOCALES[code])
    expect(Object.keys(packs)).toHaveLength(packed.length)
    Object.entries(packs).forEach(([path, pack]) => {
      required.forEach(key => expect(pack, `${path} is missing ${key}`).toHaveProperty(key))
    })
  })
})

// QA 1.3.9: the swap borrowed the routine editor's words — "Add exercise" over the picker and
// "Add to routine" on the confirm — while it changes only today's session.
describe('swap wording', () => {
  it('titles the picker as a swap and confirms into this workout', () => {
    swapActiveWorkoutExercise(1)
    const picker = useUI.getState().sheets.at(-1)
    const pickerView = picker.render(picker.close)
    expect(pickerView.props.title).toBe('Swap exercise')
    act(() => pickerView.props.onPick(EXDB[2]))
    const configSheet = useUI.getState().sheets.at(-1)
    const configView = configSheet.render(configSheet.close)
    expect(configView.props.saveLabel).toBe('Use in this workout')
  })

  it('renders the swap icon on exercise card action buttons (#561)', () => {
    swapActiveWorkoutExercise(1)
    const host = renderTop()
    const icon = host.querySelector('.list .item .iconbtn.chev svg')
    expect(icon).not.toBeNull()
    expect(icon?.getAttribute('data-icon')).toBe('swap')
  })
})
