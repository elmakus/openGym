// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout, { deleteActiveSet, undoDeleteSet, copyActiveSet, removeActiveExercise, _resetHintQuiet, HINT_QUIET_MS } from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { beginWorkout, finishWorkoutNow, reopenWorkout, swapActiveWorkoutExercise } from '../sheets.jsx'
import { startPractice, endPractice } from '../components/Tour.jsx'
import { editCompletedSession } from '../lib/session-edit.js'
import { reopenRecord, saveReopen } from '../lib/forgotten-workout.js'
import { EXIDX } from '../lib/exercises.js'
import { menuItemsOf } from '../lib/menu-items.js'
import { closeOpenRow } from '../lib/use-swipe-row.js'
import { liveActionEvent, applyLiveEvents, buildLiveActivity } from '../lib/live-activity.js'
import { sidOk } from '../lib/workout-model.js'
import { applyEvents, bindWatchAppActions, ensureWatchSet, _resetWatchSync } from '../lib/watch-sync.js'

// Swipe on sets (v1.3.11): swipe toward the start removes a set with an Undo, toward the end
// copies it. These cover the store paths the swipe, the set menu and the Undo share, the guards
// (last set, timers), and the gesture on a real rendered row.

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})), beacon: vi.fn(), appBase: () => '/' }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
const row = (w, done = false, extra = {}) => ({ w, r: 8, done, ...extra })
const entry = (id, sets, extra = {}) => ({ id, target: { sets: sets.length, reps: 8 }, sets, ...extra })

let root
let container

function setActive(entries, { cur = 0, wc, hints = { swipeSets: true }, editing = false, planned = false } = {}) {
  const S = clone(DEF)
  if (wc) S.wc = { ...S.wc, ...wc }
  S.hints = hints
  S.active = {
    id: 'swipe-test', d: '2026-10-06', start: Date.now(), routineId: null,
    name: 'Swipe test', bw: null, cur, entries,
    ...(planned ? { routineId: 'r', structureUnlocked: true } : {}),
    ...(editing ? { editingWorkoutId: 'w1' } : {}),
  }
  useStore.setState({ S, user: null })
}
const sets = (k = 0) => useStore.getState().S.active.entries[k].sets
const toast = () => useUI.getState().toastMsg

function render() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}

function pointer(target, type, x, y = 300, pointerType = 'touch') {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { pointerId: 7, pointerType, clientX: x, clientY: y })
  act(() => { target.dispatchEvent(event) })
}
const click = target => act(() => { target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
// A swipe from x0 to x1 on `target`, ended with the click a browser may send after a touch.
function swipe(target, x0, x1, { dy = 0, pointerType = 'touch', clickAfter = true } = {}) {
  pointer(target, 'pointerdown', x0, 300, pointerType)
  pointer(target, 'pointermove', x0 + (x1 - x0) / 2, 300 + dy / 2, pointerType)
  pointer(target, 'pointermove', x1, 300 + dy, pointerType)
  pointer(target, 'pointerup', x1, 300 + dy, pointerType)
  if (clickAfter) click(target)
}

// happy-dom 20.12+ runs Element.animate on its own clock, which fake timers do not move, so the
// row's collapse never finished: end each animation on the faked clock instead.
const fakeAnimate = () => vi.spyOn(Element.prototype, 'animate').mockImplementation(function (_, o) {
  const a = { onfinish: null, cancel: () => clearTimeout(t) }
  const t = setTimeout(() => a.onfinish?.(), o?.duration || 0)
  return a
})

beforeEach(() => {
  _resetHintQuiet()
  vi.useFakeTimers()
  fakeAnimate()
  localStorage.clear()
  document.documentElement.dir = 'ltr'
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  useUI.setState({ sheets: [], toastMsg: '', toastAction: null, timer: null, work: null, swipeHint: null, setFlash: null })
  useStore.setState({ S: clone(DEF), user: null, ready: true })
  root = null
  container = null
})

afterEach(() => {
  closeOpenRow(true)
  if (root) act(() => root.unmount())
  if (container) container.remove()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.mocked(Element.prototype.animate).mockRestore?.()
  document.documentElement.dir = 'ltr'
})

it('locks a planned workout, keeps logging live, and remembers the deliberate choice on reload', () => {
  const change = fn => act(() => useStore.getState().update(fn, false))
  change(s => {
    s.routines = [{ id: 'push', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 8, weight: 40 }] }]
    s.wc = { ...s.wc, setShortcuts: true, swipeSets: true }
    s.hints = { swipeSets: true }
    s.sound = false
  })
  act(() => beginWorkout(['push'], null))
  const initial = sets().map(row => row.sid)
  expect(initial.every(sidOk)).toBe(true)
  expect(new Set(initial).size).toBe(3)
  expect(buildLiveActivity(useStore.getState().S).state.cur.sid).toBe(initial[0])
  render()
  const button = text => [...container.querySelectorAll('button')].find(b => b.textContent === text)
  const choose = text => {
    click(container.querySelector('[aria-label="Workout options"]'))
    const sheet = useUI.getState().sheets.at(-1)
    const host = document.createElement('div')
    const menu = createRoot(host)
    try {
      act(() => menu.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
      const action = [...host.querySelectorAll('.menu-item')].find(el => el.querySelector('.tt').textContent === text)
      expect(action).toBeTruthy()
      click(action)
    } finally { act(() => menu.unmount()) }
  }
  const reload = () => act(() => useStore.setState({ S: JSON.parse(localStorage.getItem('gym_state_v1')) }))
  expect(container.querySelector('.whdr').textContent).toContain('Structure locked')
  expect(button('Add set')).toBeUndefined()
  expect(container.querySelector('.swrow')).toBeNull()
  click(container.querySelector('[data-tour="tick"]'))
  expect(sets()[0].done).toBe(true)
  click(container.querySelector('[data-tour="tick"]'))
  expect(sets()[0].done).toBe(false)
  choose('Unlock workout structure')
  reload()
  expect(container.querySelector('.whdr').textContent).toContain('Structure unlocked')
  click(button('Add set'))
  expect(sets()).toHaveLength(4)
  expect(sets().slice(0, 3).map(row => row.sid)).toEqual(initial)
  expect(sidOk(sets()[3].sid) && !initial.includes(sets()[3].sid)).toBe(true)
  const queued = liveActionEvent('addSet', useStore.getState().S)
  choose('Lock workout structure')
  reload()
  expect(copyActiveSet(0, 0)).toBe(false)
  act(() => applyLiveEvents([queued], useStore.getState))
  expect(sets()).toHaveLength(4)
  choose('Unlock workout structure')
  const fresh = liveActionEvent('addSet', useStore.getState().S)
  act(() => applyLiveEvents([queued, fresh, fresh], useStore.getState))
  expect(sets()).toHaveLength(5)
  change(s => { s.active = null })
  act(() => beginWorkout(['push'], null))
  expect(container.querySelector('.whdr').textContent).toContain('Structure locked')
  expect(sets()).toHaveLength(3)
})

it('gives the card a current SID on native Reopen and a fresh one after swapping the open slot', () => {
  const logged = row(47.5, true, { sid: 'logged', r: 7, rir: 0, at: 510 })
  setActive([entry('0294', [logged]), entry('0294', [row(40)])], { cur: 1, planned: true })
  const S = useStore.getState().S
  const saved = { id: S.active.id, d: S.active.d, entries: [S.active.entries[0]] }
  saveReopen(reopenRecord(S, S.active, saved))
  useStore.getState().update(s => { s.active = null; s.workouts.push(saved) }, false)
  expect(reopenWorkout(saved.id)).toBe(true)
  const current = () => buildLiveActivity(useStore.getState().S).state.cur
  const originalSid = current().sid
  expect(sidOk(originalSid)).toBe(true)
  expect(originalSid).toBe(sets(1)[0].sid)

  swapActiveWorkoutExercise(1)
  const picker = useUI.getState().sheets.at(-1)
  act(() => picker.render(picker.close).props.onPick(EXIDX['0025'], true))
  expect(sets()).toEqual([logged])
  const replacement = current()
  expect(replacement).toMatchObject({ exId: '0025', sid: sets(1)[0].sid })
  expect(sidOk(replacement.sid)).toBe(true)
  expect(replacement.sid).not.toBe(originalSid)
})

it.each(['cards', 'list', 'compact', 'focus'])('%s protects phase, subseries and order, including an already open set menu', view => {
  const update = fn => act(() => useStore.getState().update(fn, false))
  update(s => {
    s.workoutView = view
    s.wc = { ...s.wc, pairButtons: true, setShortcuts: true, exerciseButtons: true }
    s.routines = [{ id: 'r', name: 'Push', ex: ['0025', '0043'].map(id => ({ id, sets: 2, reps: 8, weight: 40 })) }]
  })
  act(() => beginWorkout(['r'], null))
  render()
  const menu = (index = 0) => {
    if (view === 'focus') click(container.querySelector(`.focus-dots [aria-label="Set ${index + 1}"]`))
    click(view === 'focus' ? container.querySelector('[aria-label="Set menu"]') : container.querySelectorAll('.setrow .n')[index])
    const sheet = useUI.getState().sheets.at(-1)
    return menuItemsOf(sheet.render(() => {}).props)
  }
  const drop = view === 'focus' ? 'Add drop set' : 'Drop set'
  const phase = view === 'focus' ? 'Mark as warm-up' : 'Make it a warm-up set'
  const deletion = view === 'focus' ? 'Delete set' : 'Remove this set'
  expect(menu().map(item => item.label)).not.toContain(drop)
  expect(container.querySelector('.reorder-grip, .wk-add, .swrow')).toBeNull()
  expect(container.textContent).not.toContain('Make superset with next')
  update(s => { s.active.structureUnlocked = true })
  const open = menu()
  act(() => open.find(item => item.label === drop).onClick())
  expect(sets()[0].drops).toHaveLength(1)
  const pending = menu(1)
  update(s => { s.active.structureUnlocked = false })
  const before = useStore.getState().S
  act(() => {
    pending.find(item => item.label === phase).onClick()
    pending.find(item => item.label === deletion).onClick()
  })
  expect(useStore.getState().S).toBe(before)
  const labels = menu().map(item => item.label)
  expect(labels).not.toContain(phase)
  expect(labels).not.toContain(deletion)
  expect(labels).toContain('Taken to failure')
})

it('relocking the List cancels its pending hold; a fresh unlocked keyboard move works', () => {
  const change = fn => act(() => useStore.getState().update(fn, false))
  change(s => {
    s.workoutView = 'list'
    s.routines = [{ id: 'r', name: 'Push', ex: ['0025', '0043'].map(id => ({ id, sets: 2, reps: 8 })) }]
  })
  act(() => beginWorkout(['r'], null))
  render()
  change(s => { s.active.structureUnlocked = true })
  pointer(container.querySelector('.wl-hd'), 'pointerdown', 80)
  change(s => { s.active.structureUnlocked = false })
  act(() => vi.advanceTimersByTime(600))
  expect(container.querySelector('[data-held], .reorder-grip')).toBeNull()
  expect(useStore.getState().S.active.entries.map(e => e.id)).toEqual(['0025', '0043'])
  change(s => { s.active.structureUnlocked = true })
  act(() => container.querySelector('.reorder-grip').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  expect(useStore.getState().S.active.entries.map(e => e.id)).toEqual(['0043', '0025'])
})

it('an open phase action still leaves a working set after the other row is removed', () => {
  setActive([entry('0025', [row(40, false, { sid: 'work' }), row(45, false, { sid: 'other' })])])
  useStore.getState().update(s => { s.active.routineIds = ['push']; s.active.structureUnlocked = true })
  render()
  click(container.querySelector('.setrow .n'))
  const sheet = useUI.getState().sheets.at(-1)
  const warm = menuItemsOf(sheet.render(() => {}).props).find(x => x.label === 'Make it a warm-up set')
  act(() => deleteActiveSet(0, 1))
  const before = useStore.getState().S
  act(() => warm.onClick())
  expect(useStore.getState().S).toBe(before)
  expect(sets()[0].phase).not.toBe('warmup')
})

describe('removing a set, and Undo', () => {
  it('removes the set, says which, and Undo puts the exact row back in its place', () => {
    const drop = row(80, true, { type: 'dropset', drops: [{ w: 60, r: 6 }], at: 5 })
    setActive([entry('1001', [row(80, true), drop, row(80)])])
    expect(deleteActiveSet(0, 1)).toBe(true)
    expect(sets()).toHaveLength(2)
    expect(toast()).toBe('Set 2 gone.')
    expect(useUI.getState().toastAction.label).toBe('Undo')

    act(() => useUI.getState().runToastAction())
    expect(sets()).toEqual([row(80, true), drop, row(80)])
    expect(useUI.getState().setFlash).toMatchObject({ idx: 0, i: 1 })
  })

  it('restores the original logged history row when its unticked copy shares the SID', () => {
    const logged = row(37.5, true, { sid: 'original', r: 0, rir: 0, at: 60 })
    const other = row(42.5, true, { sid: 'other', r: 7, at: 70 })
    const S = clone(DEF)
    S.workouts = [{ id: 'saved', d: '2026-10-06', name: 'History', duration: 60, entries: [entry('0025', [logged, other])] }]
    editCompletedSession(S, 'saved')
    useStore.setState({ S, user: null, ready: true })

    expect(copyActiveSet(0, 0)).toBe(true)
    expect(sets()[1]).toMatchObject({ sid: 'original', done: false })
    const untickedCopy = clone(sets()[1])
    expect(deleteActiveSet(0, 0, { editing: true })).toBe(true)
    const action = useUI.getState().toastAction.run
    act(() => useUI.getState().runToastAction())
    expect(sets()).toHaveLength(3)
    expect(sets()[0]).toEqual(logged)
    // Even a retained old callback must not put the original in twice.
    act(() => action())
    expect(sets()).toHaveLength(3)

    const saved = useStore.getState().saveHistoryEdit()
    expect(saved.entries[0].sets).toEqual([logged, untickedCopy, other])
  })

  it('numbers a warm-up as a warm-up', () => {
    setActive([entry('1001', [row(40, false, { phase: 'warmup', warmup: true }), row(80), row(80)])])
    deleteActiveSet(0, 0)
    expect(toast()).toBe('Warm-up gone.')
  })

  it.each(['replaced', 'moved'])('Undo before a storage event targets only the original planned occurrence (%s)', async change => {
    const logged = row(47.5, true, { r: 7, rir: 0, at: 510 })
    // This tab already displayed the plan before its rows had IDs.
    setActive([entry('0294', [logged, row(40)])], { planned: true })
    expect(deleteActiveSet(0, 0)).toBe(true)
    const undo = useUI.getState().toastAction.run

    vi.resetModules()
    const { useStore: peer } = await import('../store/useStore.js')
    peer.setState({ user: null, ready: true })
    const successor = entry('0294', [row(52.5, true, { r: 6, at: 700 })])
    peer.getState().update(s => {
      if (change === 'moved') s.active.entries.unshift(successor)
      else s.active.entries[0] = successor
    }, false)
    const expected = clone(peer.getState().S.active.entries)
    expect(sets()[0].w).toBe(40) // the storage event has not arrived
    useUI.getState().startRest(90, 0, { forSet: 0 })
    const rest = useUI.getState().timer
    act(() => undo())

    if (change === 'moved') expected[1].sets.unshift({ ...logged, sid: expect.any(String) })
    expect(useStore.getState().S.active.entries).toEqual(expected)
    act(() => undo())
    expect(JSON.parse(localStorage.getItem('gym_state_v1')).active.entries).toEqual(expected)
    expect(useUI.getState().timer).toBe(rest)
  })

  it('with an ambiguous surviving SID only the unchanged planned entry accepts Undo', () => {
    const logged = row(47.5, true, { sid: 'logged', r: 7, rir: 0, at: 510 })
    setActive([entry('0294', [logged, row(40, false, { sid: 'shared' })])], { planned: true })
    useStore.getState().update(s => {
      s.active.adpDeferred = [{ id: '0294', planned: { policy: 'adp' }, sets: [{ sid: 'shared', w: null, r: null, done: false }] }]
    }, false)
    expect(deleteActiveSet(0, 0)).toBe(true)
    const undo = useUI.getState().toastAction.run
    expect(undo()).toBe(true)
    expect(sets()[0]).toEqual(logged)
    useStore.getState().update(s => { s.active.entries[0] = entry('0294', [row(52.5, true)]) }, false)
    const replacement = sets()
    expect(undo()).toBe(false)
    expect(sets()).toBe(replacement)
  })

  it.each([false, true])('uses the surviving SID for ADP Undo after a duplicate moves (owner removed: %s)', ownerRemoved => {
    const planned = { policy: 'adp', reps: 12, repsMin: 8 }
    setActive([
      entry('0025', [row(50, true, { sid: 'anchor', at: 100 }), row(50, false, { sid: 'owner' })], { planned }),
      entry('0025', [row(60, true, { sid: 'other', at: 200 })], { planned }),
    ])
    expect(deleteActiveSet(0, 0)).toBe(true)
    useStore.getState().update(s => {
      s.active.entries.reverse()
      if (ownerRemoved) s.active.entries.pop()
    }, false)
    act(() => useUI.getState().runToastAction())
    expect(sets().map(r => r.sid)).toEqual(['other'])
    if (ownerRemoved) expect(toast()).toBe('Too late, that one’s gone')
    else expect(sets(1).map(r => r.sid)).toEqual(['anchor', 'owner'])
  })

  it('does not re-create a removed ADP anchor from the watch dispatcher, but Undo restores it', () => {
    _resetWatchSync()
    const planned = { policy: 'adp', reps: 12, repsMin: 8 }
    setActive([entry('0025', [row(50, true, { sid: 'anchor', at: 100 }), row(50, false, { sid: 'open' })], { planned })])
    render()
    const unbind = bindWatchAppActions({
      ensureSet: (where, fields) => useStore.getState().update(s => ensureWatchSet(s, where, null, fields), false),
    })
    try {
      act(() => { expect(deleteActiveSet(0, 0)).toBe(true) })
      const ev = { id: 'delayed-tick', type: 'setDone', wid: 'swipe-test', exId: '0025',
        sid: 'anchor', entryIdx: 0, setIdx: 0, w: 50, r: 12, at: 100, unit: 'kg' }
      act(() => { expect(applyEvents([ev], useStore.getState)).toEqual([ev.id]) })
      expect(sets().map(r => r.sid)).toEqual(['open'])
      act(() => applyEvents([{ ...ev, id: 'offline-set', sid: 'new-offline-set', at: 200, setIdx: 1 }], useStore.getState))
      expect(sets()[1]).toMatchObject({ sid: 'new-offline-set', done: true, at: 200 })
      act(() => useUI.getState().runToastAction())
      expect(sets()[0]).toMatchObject({ sid: 'anchor', r: 8, w: 50, at: 100, done: true })
      expect(useStore.getState().S.active).not.toHaveProperty('adpDeferred')
    } finally { unbind() }
  })

  it('keeps the last set of a live session, and lets the editor of a saved workout take it', () => {
    setActive([entry('1001', [row(80)])])
    expect(deleteActiveSet(0, 0)).toBe(false)
    expect(sets()).toHaveLength(1)
    expect(toast()).toBe('Keep at least one set, champ')

    setActive([entry('1001', [row(80, true)])], { editing: true })
    expect(deleteActiveSet(0, 0, { editing: true })).toBe(true)
    expect(sets()).toHaveLength(0)
  })

  it('stops the rest the removed set started, and Undo does not start it again', () => {
    setActive([entry('1001', [row(80, true), row(80, true), row(80)])])
    useUI.getState().startRest(90, 0, { forSet: 1 })
    deleteActiveSet(0, 1)
    expect(useUI.getState().timer).toBeNull()
    expect(toast()).toBe('Set 2 gone. Its timer stopped too.')
    act(() => useUI.getState().runToastAction())
    expect(sets()[1].done).toBe(true)
    expect(useUI.getState().timer).toBeNull()
  })

  it('keeps a rest another set started, pointed at where that set moved', () => {
    setActive([entry('1001', [row(80, true), row(80, true), row(80)])])
    useUI.getState().startRest(90, 0, { forSet: 1 })
    deleteActiveSet(0, 0)
    expect(useUI.getState().timer?.forSet).toBe(0)
    expect(toast()).toBe('Set 1 gone.')
    act(() => useUI.getState().runToastAction())
    expect(useUI.getState().timer?.forSet).toBe(1)
  })

  it('is too late once the exercise is gone, and finds an exercise that moved', () => {
    setActive([entry('1001', [row(80), row(80)]), entry('1002', [row(50), row(50)])])
    deleteActiveSet(1, 0)
    const token = { activeId: 'swipe-test', idx: 1, entryId: '1002', i: 0, row: row(50, true) }
    removeActiveExercise(0)   // 1002 is now at 0
    expect(undoDeleteSet(token)).toBe(true)
    expect(sets(0)).toEqual([row(50, true), row(50)])

    removeActiveExercise(0)
    expect(undoDeleteSet({ ...token, entryId: '1002' })).toBe(false)
    expect(toast()).toBe('Too late, that one’s gone')
  })

  it('a newer toast takes the old Undo with it, and the removal stays', () => {
    setActive([entry('1001', [row(80), row(81), row(82)])])
    deleteActiveSet(0, 0)
    copyActiveSet(0, 0)
    expect(useUI.getState().toastAction).toBeNull()
    expect(sets().map(s => s.w)).toEqual([81, 81, 82])
  })
})

describe('copying a set', () => {
  it('puts an unticked copy right below, flashes it and says so', () => {
    setActive([entry('1001', [row(80, true, { rir: 2 }), row(80)])])
    expect(copyActiveSet(0, 0)).toBe(true)
    expect(sets()).toEqual([row(80, true, { rir: 2 }), row(80, false, { rir: 2 }), row(80)])
    expect(useUI.getState().setFlash).toMatchObject({ idx: 0, i: 1 })
    expect(toast()).toBe('Copied. One more like that one.')
    expect(useUI.getState().toastAction).toBeNull()
  })

  it('saves both logged freestyle sets after copying, removing and undoing the original', () => {
    const first = row(40, true, { sid: 'first', rir: 0, at: 400 })
    const second = row(40, true, { sid: 'second', rir: 1, at: 900 })
    setActive([entry('0025', [first, second])])
    expect(copyActiveSet(0, 0)).toBe(true)
    expect(deleteActiveSet(0, 0)).toBe(true)
    useUI.getState().runToastAction()
    finishWorkoutNow()
    const saved = JSON.parse(localStorage.getItem('gym_state_v1')).workouts.at(-1).entries[0].sets
    expect(saved.filter(s => s.done)).toEqual([first, second])
  })

  it('restores a logged practice set after its unticked copy takes its place', () => {
    startPractice()
    try {
      render()
      click(container.querySelector('[data-tour="tick"]'))
      const logged = clone(sets()[0])
      act(() => {
        expect(copyActiveSet(0, 0)).toBe(true)
        expect(deleteActiveSet(0, 0)).toBe(true)
      })
      act(() => useUI.getState().runToastAction())
      expect(sets().filter(s => s.done)).toEqual([logged])
    } finally { act(() => endPractice()) }
  })

  it('does not apply a queued Add or Warm to the freestyle copy left by Remove', () => {
    setActive([entry('0025', [row(40, false, { sid: 'shown' }), row(42.5, false, { sid: 'other' })])])
    render()
    const taps = ['addSet', 'warm'].map(action => liveActionEvent(action, useStore.getState().S))
    act(() => {
      expect(copyActiveSet(0, 0)).toBe(true)
      expect(deleteActiveSet(0, 0)).toBe(true)
    })
    const before = clone(sets())
    act(() => { expect(applyLiveEvents(taps, useStore.getState)).toEqual(taps.map(tap => tap.id)) })
    expect(sets()).toEqual(before)
  })
})

describe('a hold running while rows move', () => {
  const timed = (secs, extra = {}) => entry('1002', secs.map(sec => ({ sec, w: 0, done: false })), { target: { sets: secs.length, sec: 30, mode: 'time' }, ...extra })

  it('writes what it held to its own row after a set above it was copied or removed', () => {
    setActive([timed([30, 40, 50])])
    render()
    const play = () => [...container.querySelectorAll('button[aria-label*=": Start set"]')]
    act(() => play()[2].click())             // hold on the 50 s row
    expect(useUI.getState().work).not.toBeNull()
    act(() => { copyActiveSet(0, 0) })       // rows: 30 30 40 50, the hold's row is now 3
    act(() => { deleteActiveSet(0, 1) })     // rows: 30 40 50, back at 2
    act(() => useUI.getState().finishWorkEarly())
    expect(sets()[2].done).toBe(true)
    expect(sets()[2].sec).toBeLessThanOrEqual(50)
    expect(sets()[0].done).toBe(false)
    expect(sets()[1].done).toBe(false)
  })

  it('stops when its own row is removed, and logs nothing anywhere', () => {
    setActive([timed([30, 40])])
    render()
    act(() => [...container.querySelectorAll('button[aria-label*=": Start set"]')][1].click())
    act(() => { deleteActiveSet(0, 1) })
    expect(useUI.getState().work).toBeNull()
    expect(toast()).toBe('Set 2 gone. Its timer stopped too.')
    act(() => vi.advanceTimersByTime(60_000))
    expect(sets()).toEqual([{ sec: 30, w: 0, done: false }])
  })

  it('moves the saved owner along too, so a reload brings the hold back to its own row', () => {
    setActive([timed([30, 40, 50])])
    render()
    act(() => [...container.querySelectorAll('button[aria-label*=": Start set"]')][2].click())
    expect(useUI.getState().work.owner).toMatchObject({ idx: 0, i: 2 })
    act(() => { copyActiveSet(0, 0) })
    expect(useUI.getState().work.owner).toMatchObject({ idx: 0, i: 3 })
    act(() => { deleteActiveSet(0, 0) })
    expect(useUI.getState().work.owner).toMatchObject({ idx: 0, i: 2 })
  })
})

describe('a timed per-side hold (an L row and an R row)', () => {
  const pair = sec => [{ sec, w: 0, done: false, side: 'L' }, { sec, w: 0, done: false, side: 'R' }]
  const sided = rows => entry('1002', rows, { target: { sets: rows.length / 2, sec: 30, mode: 'time', side: true } })

  it('removes both halves as one set, and Undo puts both back', () => {
    const rows = [...pair(30), ...pair(40)]
    setActive([sided(rows)])
    deleteActiveSet(0, 1)
    expect(sets()).toEqual(pair(40))
    expect(toast()).toBe('Set 1 gone.')
    act(() => useUI.getState().runToastAction())
    expect(sets()).toEqual(rows)
  })

  it('keeps the last pair of a live session', () => {
    setActive([sided(pair(30))])
    expect(deleteActiveSet(0, 0)).toBe(false)
    expect(sets()).toEqual(pair(30))
    expect(toast()).toBe('Keep at least one set, champ')
  })
})

describe('the swipe on a rendered set row', () => {
  const swrows = () => [...container.querySelectorAll('.swrow')]
  // happy-dom lays nothing out: give rows a phone's width so the thresholds mean what they do there.
  let widthSpy
  beforeEach(() => { widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360) })
  afterEach(() => widthSpy.mockRestore())
  const repsPlus = k => swrows()[k].querySelectorAll('button[aria-label*=": Increase"]')[1]

  it('wraps every set row when on, and none when off', () => {
    setActive([entry('1001', [row(80), row(80)])])
    render()
    expect(swrows()).toHaveLength(2)
    expect(swrows()[0].hasAttribute('data-swipe-ignore')).toBe(true)
    // the two buttons behind the row are out of reach while it is shut
    for (const pane of swrows()[0].querySelectorAll('.swpane')) {
      expect(pane.getAttribute('aria-hidden')).toBe('true')
      expect(pane.hasAttribute('inert')).toBe(true)
      expect(pane.querySelector('button').tabIndex).toBe(-1)
    }
    act(() => root.unmount()); container.remove()

    setActive([entry('1001', [row(80), row(80)])], { wc: { swipeSets: false } })
    render()
    expect(swrows()).toHaveLength(0)
    expect(container.querySelector('[data-swipe-ignore]')).toBeNull()
    expect(container.querySelectorAll('.setrow')).toHaveLength(2)
  })

  it('a tap on + is a tap, a swipe that starts on + does not press it', () => {
    setActive([entry('1001', [row(80), row(80)])])
    render()
    pointer(repsPlus(0), 'pointerdown', 200)
    pointer(repsPlus(0), 'pointerup', 200)
    click(repsPlus(0))
    expect(sets()[0].r).toBe(9)

    swipe(repsPlus(0), 200, 250)    // short: opens on Copy, nothing pressed
    expect(sets()[0].r).toBe(9)
    expect(sets()).toHaveLength(2)
  })

  it('a long swipe toward the end copies, toward the start removes with Undo', () => {
    setActive([entry('1001', [row(80, true), row(70)])])
    render()
    swipe(swrows()[0], 100, 330)
    act(() => vi.advanceTimersByTime(400))
    expect(sets().map(s => [s.w, s.done])).toEqual([[80, true], [80, false], [70, false]])

    swipe(swrows()[2], 330, 60)
    act(() => vi.advanceTimersByTime(800))
    expect(sets().map(s => s.w)).toEqual([80, 80])
    expect(toast()).toBe('Set 3 gone.')
    act(() => useUI.getState().runToastAction())
    expect(sets().map(s => s.w)).toEqual([80, 80, 70])
  })

  it.each([true, false])('a pending swipe does not copy the row that moved under it (has SID: %s)', withSid => {
    setActive([entry('1001', [row(80, false, withSid ? { sid: 'one' } : {}), row(70, false, withSid ? { sid: 'two' } : {})])])
    useStore.getState().update(s => { s.active.routineIds = ['r']; s.active.structureUnlocked = true })
    render()
    swipe(swrows()[0], 100, 330)
    act(() => useStore.getState().update(s => { s.active.entries[0].sets.reverse() }))
    act(() => vi.advanceTimersByTime(400))
    expect(sets().map(s => s.w)).toEqual([70, 80])
  })

  it('mirrors in Arabic: a swipe to the right removes', () => {
    document.documentElement.dir = 'rtl'
    setActive([entry('1001', [row(80), row(70)])])
    render()
    swipe(swrows()[1], 60, 330)
    act(() => vi.advanceTimersByTime(800))
    expect(sets().map(s => s.w)).toEqual([80])
  })

  it('rubber-bands the last set back and says why', () => {
    setActive([entry('1001', [row(80)])])
    render()
    expect(swrows()[0].querySelector('.swpane.del').classList.contains('dis')).toBe(true)
    swipe(swrows()[0], 330, 60)
    act(() => vi.advanceTimersByTime(800))
    expect(sets()).toHaveLength(1)
    expect(toast()).toBe('Keep at least one set, champ')
  })

  it('leaves vertical moves, mouse drags and the screen edges alone', () => {
    setActive([entry('1001', [row(80), row(70)])])
    render()
    swipe(swrows()[1], 200, 120, { dy: 200 })        // mostly down: a scroll
    swipe(swrows()[1], 330, 60, { pointerType: 'mouse' })
    swipe(swrows()[1], 10, 300)                      // from the left edge: iOS back
    act(() => vi.advanceTimersByTime(800))
    expect(sets().map(s => s.w)).toEqual([80, 70])
  })

  it('a short swipe opens the row on a real button, and that button acts', () => {
    setActive([entry('1001', [row(80), row(70)])])
    render()
    swipe(swrows()[1], 300, 240)
    const del = swrows()[1].querySelector('.swpane.del')
    expect(del.hasAttribute('inert')).toBe(false)
    expect(del.querySelector('button').tabIndex).toBe(0)
    click(del.querySelector('button'))
    act(() => vi.advanceTimersByTime(800))
    expect(sets().map(s => s.w)).toEqual([80])
  })

  it('in Cards, a swipe on a set row never turns the card', () => {
    setActive([entry('1001', [row(80), row(70)]), entry('1002', [row(50)])])
    render()
    swipe(swrows()[0], 300, 240)
    act(() => vi.advanceTimersByTime(800))
    expect(useStore.getState().S.active.cur).toBe(0)
  })
})

describe('the swipe on a timed per-side pair', () => {
  const pair = sec => [{ sec, w: 0, done: false, side: 'L' }, { sec, w: 0, done: false, side: 'R' }]
  const sided = rows => entry('1002', rows, { target: { sets: rows.length / 2, sec: 30, mode: 'time', side: true } })
  const swrows = () => [...container.querySelectorAll('.swrow')]
  let widthSpy
  beforeEach(() => { widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360) })
  afterEach(() => widthSpy.mockRestore())

  it('slides the L and R rows together, as the one set it deletes', () => {
    setActive([sided([...pair(30), ...pair(40)])])
    render()
    // one swipe per pair, each holding both of its rows
    expect(swrows()).toHaveLength(2)
    for (const sw of swrows()) expect(sw.querySelector('.swfront').querySelectorAll('.setrow')).toHaveLength(2)
    expect(container.querySelectorAll('.setrow')).toHaveLength(4)
    swipe(swrows()[0].querySelector('.swfront'), 330, 60)
    act(() => vi.advanceTimersByTime(800))
    expect(sets()).toEqual(pair(40))
  })

  it('copies the pair from either row, and draws both rows without swiping', () => {
    const original = pair(30).map(s => ({ ...s, sid: s.side }))
    setActive([sided(original)])
    render()
    const right = swrows()[0].querySelectorAll('.setrow')[1]
    swipe(right, 100, 330)
    act(() => vi.advanceTimersByTime(400))
    expect(sets()).toEqual([...original, ...pair(30)])
    act(() => root.unmount()); container.remove()

    setActive([sided(pair(30))], { wc: { swipeSets: false } })
    render()
    expect(swrows()).toHaveLength(0)
    expect(container.querySelectorAll('.setrow')).toHaveLength(2)
  })
})

describe('the swipe panes’ words', () => {
  // QA 10-06: the Copy pane used the noun a copied routine is named with ("Kopie", "Copie").
  const packs = import.meta.glob('../locales/*.js', { eager: true, import: 'default' })
  it('the copy pane says the verb in every pack where the noun is another word', () => {
    const verb = { de: 'Kopieren', fr: 'Copier', es: 'Copiar', pt: 'Copiar', pl: 'Kopiuj', ru: 'Копировать', uk: 'Копіювати', tr: 'Kopyala' }
    for (const [lang, want] of Object.entries(verb)) expect(packs[`../locales/${lang}.js`]['Copy set'], lang).toBe(want)
    for (const [path, pack] of Object.entries(packs)) if (!/(ar|hi|it)\.js$/.test(path) && pack['Copy set']) expect(pack['Copy set'], path).not.toBe(pack.Copy)
  })
  it('renders the copy pane with that key', () => {
    setActive([entry('1001', [row(80), row(80)])])
    render()
    expect(container.querySelector('.swpane.cp b').textContent).toBe('Copy set')
  })
})

describe('the one-time hint', () => {
  it('nudges the first unticked set once per person, with a chip', () => {
    setActive([entry('1001', [row(80, true), row(80)])], { hints: {} })
    render()
    expect(container.querySelector('.swhint')).toBeNull()
    act(() => vi.advanceTimersByTime(700))
    expect(useStore.getState().S.hints.swipeSets).toBe(true)
    expect(useUI.getState().swipeHint).toMatchObject({ idx: 0, i: 1 })
    expect(container.querySelector('.swhint').textContent).toBe('Psst: swipe a set. Left deletes, right copies.')
    act(() => vi.advanceTimersByTime(6100))
    expect(container.querySelector('.swhint')).toBeNull()
  })

  it('gives way to a real swipe while it is still nudging the row', () => {
    const widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360)
    try {
      setActive([entry('1001', [row(80, true), row(70)])], { hints: {} })
      render()
      act(() => vi.advanceTimersByTime(700))
      expect(useUI.getState().swipeHint).toMatchObject({ idx: 0, i: 1 })
      act(() => vi.advanceTimersByTime(100))    // mid-nudge
      const hinted = container.querySelectorAll('.swrow')[1]
      swipe(hinted, 100, 330)
      act(() => vi.advanceTimersByTime(400))
      expect(sets().map(s => [s.w, s.done])).toEqual([[80, true], [70, false], [70, false]])
    } finally { widthSpy.mockRestore() }
  })

  // iOS UI test, CI 10-13: the nudge moved the first set while the test ticked it a second after
  // the workout opened, and the tap landed where the circle had been. A touch puts it off.
  it('waits for a quiet moment: not while the screen is being touched', () => {
    setActive([entry('1001', [row(80), row(80)])], { hints: {} })
    render()
    act(() => vi.advanceTimersByTime(300))
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    act(() => vi.advanceTimersByTime(700))
    expect(useUI.getState().swipeHint).toBeNull()
    act(() => vi.advanceTimersByTime(HINT_QUIET_MS - 700 - 50))
    expect(useUI.getState().swipeHint).toBeNull()
    act(() => vi.advanceTimersByTime(100))
    expect(useUI.getState().swipeHint).toMatchObject({ idx: 0, i: 0 })
  })

  it('stays away with swiping off, or once seen', () => {
    setActive([entry('1001', [row(80)])], { hints: {}, wc: { swipeSets: false } })
    render()
    act(() => vi.advanceTimersByTime(700))
    expect(useStore.getState().S.hints.swipeSets).toBeUndefined()
    act(() => root.unmount()); container.remove()

    setActive([entry('1001', [row(80)])], { hints: { swipeSets: true } })
    render()
    act(() => vi.advanceTimersByTime(700))
    expect(useUI.getState().swipeHint).toBeNull()
  })
})
