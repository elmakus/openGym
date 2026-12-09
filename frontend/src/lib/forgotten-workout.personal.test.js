// Settings → Workout → Forgotten workouts: idle and gym reminders, and historical Reopen.
import { describe, expect, it } from 'vitest'
import {
  decideForgotten, readForgottenPrefs, writeForgottenPrefs,
  forgottenForWatch, readForgottenState, writeForgottenState,
  readReopen, canReopen, applyReopen, REOPEN_KEY, FORGOTTEN_DEFAULTS,
} from './forgotten-workout.js'

const MIN = 60000
const T0 = Date.UTC(2026, 10, 7, 17, 0)
const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }
// A workout started at T0, three sets done at +5, +8, +11 min.
const workout = (extra = {}) => ({
  id: 'w1', start: T0, cur: 0,
  entries: [{ id: 'bench', target: { restSec: 120 }, sets: [
    { w: 60, r: 8, done: true, at: T0 + 5 * MIN },
    { w: 60, r: 8, done: true, at: T0 + 8 * MIN },
    { w: 60, r: 8, done: true, at: T0 + 11 * MIN },
    { w: 60, r: 8, done: false },
  ] }],
  ...extra,
})
const last = T0 + 11 * MIN
const prefs = { askMin: 45, leaveGym: null }

describe('forgotten workouts: idle', () => {

  it('nobody answers: it is still asking hours later', () => {
    const A = workout()
    const askedAt = last + 45 * MIN
    expect(decideForgotten({ A, now: askedAt + 4 * MIN, prefs }).state).toBe('ask')
    expect(decideForgotten({ A, now: askedAt + 5 * 3600e3, prefs })).toEqual({ state: 'ask', askAt: last + 45 * MIN })
  })

})

describe('forgotten workouts: left the gym', () => {
  it('asks at once and stays a reminder after a long wait', () => {
    const A = workout()
    const leftAt = last + 3 * MIN
    const d = decideForgotten({ A, now: leftAt + MIN, prefs, leaveGym: true, leftAt })
    expect(d).toEqual({ state: 'left' })
    expect(decideForgotten({ A, now: leftAt + 4 * 3600e3, prefs, leaveGym: true, leftAt })).toEqual({ state: 'left' })
  })

})

describe('forgotten workouts: choices and state', () => {
  it('defaults, and only known choices', () => {
    const st = mem()
    expect(readForgottenPrefs(st)).toEqual({ ...FORGOTTEN_DEFAULTS })
    expect(writeForgottenPrefs({ askMin: 90, leaveGym: false }, st)).toEqual({ askMin: 90, leaveGym: false })
    expect(writeForgottenPrefs({ askMin: 13 }, st)).toEqual({ askMin: 45, leaveGym: false })
    expect(writeForgottenPrefs({ askMin: 0 }, st).askMin).toBe(0)
    expect(forgottenForWatch()).toMatchObject({ askMin: 0, leaveGym: false })
  })

  it('remembers Keep going per workout', () => {
    const st = mem()
    writeForgottenState('w1', { snoozeAt: 5 }, st)
    expect(readForgottenState('w1', st).snoozeAt).toBe(5)
    expect(readForgottenState('w2', st)).toEqual({ wid: 'w2', snoozeAt: 0, leftAt: 0 })
    writeForgottenState(null, {}, st)
    expect(readForgottenState('w1', st).snoozeAt).toBe(0)
  })
})

describe('forgotten workouts: Reopen', () => {
  const state = () => {
    const A = workout()
    return { active: A, workouts: [{ id: 'old', d: '2026-11-01' }], exWeights: { bench: { w: 55, d: '2026-11-01' } }, sessionTargets: { bench: { w: 62 } } }
  }
  const historical = ({ active, exWeights, sessionTargets }, at) => ({
    wid: 'w1', reason: 'idle', at, until: at + 24 * 60 * MIN, active, exWeights, sessionTargets,
  })

  it('puts the workout back as it was, for 24 hours, with idle counted from then', () => {
    const st = mem()
    const s = state()
    const A = s.active
    A.routineIds = ['push']
    A.structureUnlocked = true
    st.setItem(REOPEN_KEY, JSON.stringify(historical(s, last + 50 * MIN)))
    // The finish: saved, best weight raised, target used.
    s.workouts.push({ id: 'w1', d: '2026-11-07', entries: A.entries })
    s.exWeights.bench = { w: 60, d: '2026-11-07' }
    s.sessionTargets = {}
    s.active = null
    const got = readReopen(st, last + 60 * MIN)
    expect(canReopen({ id: 'w1' }, got, last + 60 * MIN)).toBe(true)
    expect(canReopen({ id: 'old' }, got, last + 60 * MIN)).toBe(false)
    expect(applyReopen(s, got, last + 60 * MIN)).toBe(true)
    expect(s.workouts.map(w => w.id)).toEqual(['old'])
    expect(s.active.id).toBe('w1')
    expect(s.active.structureUnlocked).toBe(true)
    expect(s.active.entries[0].sets[2].done).toBe(true)
    expect(s.active.reopenedAt).toBe(last + 60 * MIN)
    expect(s.exWeights.bench).toEqual({ w: 55, d: '2026-11-01' })
    expect(s.sessionTargets).toEqual({ bench: { w: 62 } })
    // Idle counts from the reopen, not from the old last set.
    expect(decideForgotten({ A: s.active, now: last + 61 * MIN, prefs, activeAt: s.active.reopenedAt }).state).toBe('active')
  })
})
