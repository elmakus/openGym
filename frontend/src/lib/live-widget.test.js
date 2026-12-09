// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureSetIds } from './workout-model.js'

// The live widget's payloads and buttons (lib/live-tiles.js, lib/live-adjust.js, the v1.4.5 part
// of lib/live-activity.js): every text finite and short, the Live Activity inside 4 KB whatever
// the layout, and every button an event that is applied once, by its id, from any surface.
vi.mock('./mobile.js', () => ({ MOBILE: true, nativePlatform: async () => 'ios' }))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({}) }))

const LA = await import('./live-activity.js')
const T = await import('./live-tiles.js')
const J = await import('./live-adjust.js')
const LL = await import('./live-layout.js')
const G = await import('./live-glance.js')

const set = (over = {}) => ({ w: 60, r: 8, done: false, ...over })
const entry = (id, sets, over = {}) => ({ id, target: { mode: 'reps', restSec: 120 }, sets, ...over })
const S = (active, over = {}) => ({ unit: 'kg', restSec: 90, accent: 'lime', effort: 'rir', active, ...over })
const bytes = o => new TextEncoder().encode(JSON.stringify(o)).length
const finiteEverywhere = o => JSON.stringify(o, (k, v) => { if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('not finite at ' + k); return v }) && true

afterEach(() => { LA._resetLiveActivity(); localStorage.clear() })

it('keeps the blank rep controls in the Lock Screen and Android button limits and reveals the prescription on the first press', () => {
  const A = { id: 'w', cur: 0, entries: [entry('0025', [set({ sid: 'lift' })])] }
  const profile = S(A, { wc: { hideSuggestedReps: true }, liveWidget: { buttons: { adjust: true } } })
  const live = LA.buildLiveActivity(profile)
  const cur = live.state.cur
  expect(cur).toMatchObject({ target: '60 kg', blankR: ['set'], adj: { r: { i: 4, t: expect.arrayContaining(['', '9']) } } })
  expect(G.glanceView(live.attributes, live.state, 'android').buttons).toEqual(['log', 'rDown', 'rUp'])
  expect(G.glanceView(live.attributes, live.state, 'lock').steps).toContainEqual({ f: 'r', t: '' })
  expect(J.stepped(cur.adj, 'r', -1)).toBe(8)
  expect(J.stepped(cur.adj, 'r', 1)).toBe(8)
  expect(cur.adj.r).toMatchObject({ step: 1, locale: expect.any(String) })
  // A native tap keeps just the current value: no further page snapshot is required.
  const adj = { r: { ...cur.adj.r, v: [0], t: [''], i: 0 } }
  for (let n = 0; n <= 20; n++) {
    expect(J.stepped(adj, 'r', 1)).toBe(n)
    adj.r.v[0] = n
    adj.r.t[0] = String(n)
  }
  for (let n = 19; n >= 0; n--) {
    expect(J.stepped(adj, 'r', -1)).toBe(n)
    adj.r.v[0] = n
  }
  expect(J.stepped(adj, 'r', -1)).toBe(0)
  expect(bytes(live)).toBeLessThanOrEqual(LA.LIVE_BUDGET)
  const plus = LA.liveActionEvent('rUp', profile)
  expect(plus).toMatchObject({ type: 'adjust', value: 8, sid: 'lift', revealR: ['set'] })
  expect(LA.applyAdjust(profile, 0, 0, 'r', plus.value, plus)).toBe(true)
  expect(LA.buildLiveActivity(profile).state.cur).toMatchObject({ tv: { reps: '8' } })
  expect(LA.buildLiveActivity(profile).state.cur).not.toHaveProperty('blankR')
  expect(LA.buildLiveActivity(profile).state.cur.adj.r.step).toBe(1)
  const revealed = LA.buildLiveActivity(profile)
  expect(G.glanceView(revealed.attributes, revealed.state, 'android').buttons).toEqual(['log', 'rDown', 'rUp'])
  const off = LA.buildLiveActivity({ ...profile, wc: {} }).state.cur
  expect(off.adj.r).not.toHaveProperty('step')
  expect(J.stepped({ r: { v: [4], t: ['4'], i: 0 } }, 'r', 1)).toBeNull()
})

it('reveals a matching forecast as a draft, preserves newer input, and logs through the existing tick', () => {
  const now = Date.UTC(2026, 11, 4, 12)
  const make = () => S({ id: 'w', start: now, cur: 0, entries: [entry('0025', [set({ sid: 'lift' })])] }, {
    wc: { hideSuggestedReps: true }, liveWidget: { buttons: { adjust: true } },
    workouts: [1, 2].map(d => ({ id: 'past' + d, start: now - d * 86400000, entries: [entry('0025', [set({ r: 12, done: true })])] })),
  })
  const profile = make()
  const live = LA.buildLiveActivity(profile)
  expect(live.state.cur).toMatchObject({ blankR: ['set'], adj: { r: { forecast: { r: 12, w: 60, unit: 'kg' } } } })
  expect(live.state.cur.tv.reps).toBe('')
  const reveal = LA.liveActionEvent('rDown', profile)
  expect(reveal).toMatchObject({ value: 12, revealR: ['set'], forecast: { r: 12, w: 60, unit: 'kg' } })
  expect(LA.liveActionEvent('rUp', profile).value).toBe(12)
  const st = { S: profile, update: fn => fn(profile) }
  const tick = vi.fn((ei, si) => { profile.active.entries[ei].sets[si].done = true })
  LA.bindLiveActions({ setDone: tick })
  expect(LA.applyLiveEvents([reveal], () => st)).toEqual([reveal.id])
  expect(profile.active.entries[0].sets[0]).toMatchObject({ r: 12, done: false, repEntered: { set: true } })
  const next = LA.liveActionEvent('rUp', profile)
  expect(next.value).toBe(13)
  expect(next).not.toHaveProperty('forecast')
  const log = LA.liveActionEvent('log', profile)
  expect(log).not.toHaveProperty('blankR')
  LA.applyLiveEvents([log], () => st)
  expect(tick).toHaveBeenCalledOnce()
  expect(profile.active.entries[0].sets[0]).toMatchObject({ r: 12, done: true })
  for (const change of [{ w: 65 }, { sid: 'other' }, { r: 11, repEntered: { set: true } }, { type: 'dropset', drops: [{ w: 50, r: 6 }] }]) {
    const stale = make()
    const row = stale.active.entries[0].sets[0]
    Object.assign(row, change)
    LA.applyAdjust(stale, 0, 0, 'r', reveal.value, reveal)
    expect(stale.active.entries[0].sets[0].r).toBe(change.r ?? 8)
  }
  // The native tap already showed a count. A history-only edit must not replace
  // that entered draft while the row, load, unit and forecast scope still match.
  const revised = make()
  revised.workouts.forEach(w => { w.entries[0].sets[0].r = 9 })
  expect(LA.liveActionEvent('rUp', revised).value).toBe(9)
  expect(LA.applyAdjust(revised, 0, 0, 'r', reveal.value, reveal)).toBe(true)
  expect(revised.active.entries[0].sets[0]).toMatchObject({ r: 12, done: false, repEntered: { set: true } })
  const fewer = make()
  const queued = LA.liveActionEvent('rDown', fewer)
  expect(queued.value).toBe(12)
  fewer.workouts.pop()
  expect(LA.liveActionEvent('rDown', fewer).value).toBe(8)
  LA.applyLiveEvents([queued], () => ({ S: fewer, update: fn => fn(fewer) }))
  expect(fewer.active.entries[0].sets[0]).toMatchObject({ r: 12, done: false, repEntered: { set: true } })
  const unit = make(); unit.unit = 'lb'
  LA.applyAdjust(unit, 0, 0, 'r', reveal.value, reveal)
  expect(unit.active.entries[0].sets[0].r).toBe(8)
  const large = structuredClone(live)
  large.state.ahead.push({ ...large.state.cur, target: 'x'.repeat(LA.LIVE_BUDGET) })
  const fitted = LA.fitLive(large)
  expect(bytes(fitted)).toBeLessThanOrEqual(LA.LIVE_BUDGET)
  expect(fitted.state.cur.adj?.r?.forecast).toBeUndefined()
})

it('steps an independent side by one and an aggregate pair by two', () => {
  const pref = { wc: { hideSuggestedReps: true } }
  const row = set({ sides: { L: { w: 60, r: 7, done: true }, R: { w: 60, r: 8, done: false } } })
  const A = { id: 'w', entries: [entry('0025', [row], { target: { mode: 'reps', side: true } })] }
  const profile = S(A, pref)
  const adj = J.adjustFor(profile, A, 0, 0, ['r'])
  expect(adj.r.step).toBe(1)
  expect(J.stepped(adj, 'r', 1)).toBe(8)
  expect(LA.applyAdjust(profile, 0, 0, 'r', 1, 'R')).toBe(true)
  expect(A.entries[0].sets[0].sides.L.r).toBe(7)
  expect(A.entries[0].sets[0].sides.R.r).toBe(1)
  A.entries[0].sets[0] = set({ r: 16 })
  const pair = J.adjustFor(profile, A, 0, 0, ['r'])
  expect(pair.r.step).toBe(2)
  expect(J.stepped(pair, 'r', 1)).toBe(16)
})

it('reveals both sides unchanged, then steps their total, with the existing per-side split', () => {
  const row = set({ sid: 'lift', r: 12, sides: { L: { w: 60, r: 4 }, R: { w: 60, r: 8 } } })
  const A = { id: 'w', cur: 0, entries: [entry('0025', [row], { target: { mode: 'reps', side: true } })] }
  const profile = S(A, { wc: { hideSuggestedReps: true } })
  const plus = LA.liveActionEvent('rUp', profile)
  expect(plus).toMatchObject({ value: 12, rSides: 'LR', revealR: ['L', 'R'] })
  const withAdjust = { ...profile, liveWidget: { buttons: { adjust: true } } }
  expect(LA.buildLiveActivity(withAdjust).state.cur.tv.reps).toBe('')
  expect(LA.applyAdjust(profile, 0, 0, 'r', plus.value, plus)).toBe(true)
  expect(A.entries[0].sets[0]).toMatchObject({ sides: { L: { r: 4 }, R: { r: 8 } }, repEntered: { L: true, R: true } })
  const shown = LA.buildLiveActivity(withAdjust).state.cur
  expect(shown.tv.reps).toBe('12')
  expect(G.bigOf(shown)).toContain('12')
  expect(LA.liveActionEvent('log', profile)).not.toHaveProperty('blankR')
  const next = LA.liveActionEvent('rUp', profile)
  expect(next).toMatchObject({ value: 14, rSides: 'LR' })
  expect(next).not.toHaveProperty('revealR')
  expect(LA.applyAdjust(profile, 0, 0, 'r', next.value, next)).toBe(true)
  expect(A.entries[0].sets[0].sides).toMatchObject({ L: { r: 7 }, R: { r: 7 } })
})

it('reaches the hidden right side and a delayed reveal never replaces a newer actual count', () => {
  const A = { id: 'w', cur: 0, entries: [entry('0025', [set({ sid: 'lift', r: 12, sides: { L: { w: 60, r: 4 }, R: { w: 60, r: 8 } }, repEntered: { L: true } })], { target: { mode: 'reps', side: true } })] }
  const profile = S(A, { wc: { hideSuggestedReps: true } })
  const reveal = LA.liveActionEvent('rDown', profile)
  expect(reveal).toMatchObject({ value: 8, rSides: 'R', revealR: ['R'] })
  const row = A.entries[0].sets[0]
  row.sides.R.r = 13
  row.repEntered.R = true
  expect(LA.applyAdjust(profile, 0, 0, 'r', reveal.value, reveal)).toBe(false)
  expect(A.entries[0].sets[0].sides.R.r).toBe(13)
})

it('does not redirect a delayed left-side adjustment to the right side', () => {
  const A = { id: 'w', cur: 0, entries: [entry('0025', [set({ sides: {
    L: { w: 60, r: 7, done: true }, R: { w: 60, r: 8, done: false },
  } })])] }
  expect(LA.applyAdjust(S(A), 0, 0, 'r', 1, 'L')).toBe(false)
  expect(A.entries[0].sets[0].sides.R.r).toBe(8)
})

it('keeps the ordinary Android weight buttons and a delayed left weight off the right limb', () => {
  const row = set({ sid: 'pair', r: 16, sides: { L: set(), R: set() } })
  const A = { id: 'w', entries: [entry('0025', [row], { target: { side: true, inc: 2.5 } })] }
  const profile = S(A, { wc: { hideSuggestedReps: false, hideSuggestedRepsWidgets: true },
    liveWidget: { buttons: { adjust: true } } })
  const live = LA.buildLiveActivity(profile)
  expect(G.glanceView(live.attributes, live.state, 'android').buttons).toEqual(['log', 'wDown', 'wUp'])
  const tap = LA.liveActionEvent('wUp', profile)
  row.sides.L.done = true
  row.sides.R.w = 55
  expect(LA.applyLiveEvents([tap], () => ({ S: profile, update: fn => fn(profile) }))).toEqual([tap.id])
  expect(A.entries[0].sets[0].sides).toEqual({ L: set({ done: true }), R: set({ w: 55 }) })
  expect(live.state.cur).toMatchObject({ sid: 'pair', adjustSide: 'L' })
  expect(tap).toMatchObject({ field: 'w', sid: live.state.cur.sid, adjustSide: live.state.cur.adjustSide, value: 62.5 })
})

it.each([false, true])('keeps the notification rep tap on the displayed limb after a side switch (Hide %s)', hide => {
  const row = set({ sid: 'pair', r: 9, sides: { L: { w: 55, r: 0, done: true }, R: { w: 60, r: 9, done: false } } })
  const A = { id: 'w', entries: [entry('0025', [row], { target: { mode: 'reps', side: true } })] }
  const profile = S(A, { wc: { hideSuggestedReps: hide, hideSuggestedRepsWidgets: !hide },
    liveWidget: { kinds: { lift: { b: ['rDown', 'rUp'] } } } })
  const live = LA.buildLiveActivity(profile)
  const card = G.glanceView(live.attributes, live.state, 'android')
  expect(card.buttons).toContain('rUp')
  const cur = live.state.cur
  const tap = LA.liveActionEvent('rUp', profile)
  const st = { S: profile, update: fn => fn(profile) }
  row.sides.L.done = false
  row.sides.R.done = true
  expect(LA.applyLiveEvents([tap], () => st)).toEqual([tap.id])
  expect(A.entries[0].sets[0].sides).toEqual({ L: { w: 55, r: 0, done: false }, R: { w: 60, r: 9, done: true } })
  expect(card.big).toBe(hide ? 'L 55×0 · R 60 kg' : 'L 55×0 · R 60 kg · 9')
  expect(cur).toMatchObject({ sid: 'pair', adjustSide: 'R', adj: { r: { sides: 'R' } } })
  expect(tap).toMatchObject({ sid: cur.sid, adjustSide: cur.adjustSide, rSides: cur.adj.r.sides, value: hide ? 9 : 10 })
  expect(tap.forecast).toBeUndefined()
})

it.each([['R', 9, 9], ['LR', 17, 8]])('replays a delayed ADP %s rep edit without changing a completed limb', (rSides, value, rightReps) => {
  const left = { w: 60, r: 5, done: true, rir: 0 }
  const row = set({ sid: 'lift', r: 12, sides: { L: left, R: { w: 55, r: 7, done: false } } })
  const A = { id: 'w', cur: 0, entries: [entry('0025', [row], { planned: { policy: 'adp' } })] }
  const profile = S(A, { wc: { hideSuggestedReps: true } })
  const event = { id: 'tap', wid: 'w', exId: '0025', sid: 'lift', type: 'adjust', field: 'r',
    adjustSide: 'L', side: 'L', rSides, value }
  const getState = () => ({ S: profile, update: fn => fn(profile) })
  expect(LA.applyLiveEvents([event], getState)).toEqual(['tap'])
  expect(A.entries[0].sets[0].sides.L).toEqual(left)
  expect(A.entries[0].sets[0].sides.R).toMatchObject({ w: 55, r: rightReps, adpReps: { manual: true } })
})

it('changes the ADP log button revision when Hide changes without rep steppers', () => {
  const A = { id: 'w', cur: 0, entries: [entry('0025', [set({ sid: 'lift' })], { planned: { policy: 'adp' } })] }
  const profile = S(A, { liveWidget: { buttons: { adjust: false } } })
  const shown = LA.buildLiveActivity(profile).state.cur
  const hidden = LA.buildLiveActivity({ ...profile, wc: { hideSuggestedReps: true } }).state.cur
  expect(hidden).toMatchObject({ sid: 'lift', blankR: ['set'], adp: shown.adp })
  expect(shown.adj?.r).toBeUndefined()
  expect(hidden.adj?.r).toBeUndefined()
  expect(hidden.adpRev).not.toBe(shown.adpRev)
})

it('revealing ADP reps does not mark inherited hints as manually edited', () => {
  const row = set({ sid: 'lift', r: 12, sides: {
    L: { w: 60, r: 4, adpReps: { base: 8 } }, R: { w: 55, r: 8, adpReps: { base: 9 } },
  } })
  const A = { id: 'w', cur: 0, entries: [entry('0025', [row], { planned: { policy: 'adp' } })] }
  const profile = S(A, { wc: { hideSuggestedReps: true } })
  const reveal = LA.liveActionEvent('rUp', profile)
  expect(LA.applyAdjust(profile, 0, 0, 'r', reveal.value, reveal)).toBe(true)
  expect(A.entries[0].sets[0]).toMatchObject({ sides: row.sides, repEntered: { L: true, R: true } })
})

it('accepts an ADP forecast as a manual draft and never overwrites newer reps', () => {
  const now = Date.UTC(2026, 11, 4, 12)
  const A = { id: 'w', start: now, cur: 0, entries: [entry('0025', [set({ sid: 'lift' })], { planned: { policy: 'adp' } })] }
  const profile = S(A, { wc: { hideSuggestedReps: true }, workouts: [1, 2].map(d => ({
    id: 'old' + d, start: now - d * 86400000, entries: [entry('0025', [set({ r: 12, done: true })])]
  })) })
  const reveal = LA.liveActionEvent('rDown', profile)
  expect(LA.applyAdjust(profile, 0, 0, 'r', reveal.value, reveal)).toBe(true)
  expect(A.entries[0].sets[0]).toMatchObject({ r: 12, done: false, repEntered: { set: true }, adpReps: { manual: true } })
  expect(A.entries[0].sets[0]).not.toHaveProperty('adpUnverified')
  A.entries[0].sets[0].r = 11
  expect(LA.applyAdjust(profile, 0, 0, 'r', reveal.value, reveal)).toBe(false)
  expect(A.entries[0].sets[0].r).toBe(11)
})

it('does not publish an invalid SID when Hide is enabled', () => {
  const now = Date.UTC(2026, 11, 4, 12)
  const A = { id: 'w', start: now, cur: 0, entries: [entry('0025', [set({ sid: 'bad sid' })])] }
  const profile = S(A, { wc: { hideSuggestedReps: true }, liveWidget: { buttons: { adjust: true } }, workouts: [1, 2].map(d => ({
    id: 'old' + d, start: now - d * 86400000, entries: [entry('0025', [set({ r: 12, done: true })])],
  })) })
  const cur = LA.buildLiveActivity(profile).state.cur
  expect(cur).toMatchObject({ blankR: ['set'] })
  expect(cur).not.toHaveProperty('sid')
  expect(cur.adj.r).not.toHaveProperty('forecast')
})

describe('clip', () => {
  it('makes one short line of anything, never half an emoji', () => {
    expect(T.clip(null)).toBe('')
    expect(T.clip('  a\n\tb  ')).toBe('a b')
    const long = '💪'.repeat(80)
    const c = T.clip(long, 10)
    expect(Array.from(c).length).toBe(10)
    expect(c.endsWith('…')).toBe(true)
    expect(c).not.toMatch(/�/)
  })
})

describe('tile texts', () => {
  const A = { id: 'w', name: 'Legs', start: Date.now() - 600e3, cur: 0, entries: [
    entry('0025', [set({ done: true, rir: 2, at: 5, hr: { avg: 130, max: 150 } }), set({ w: 80, r: 6, rir: 1, bands: ['b-red'], note: 'slow down' })]),
    entry('0043', [set({ w: 100, r: 5 })], { sg: 'g' }),
    entry('0001', [set()], { sg: 'g' }),
  ] }
  it('works out the set tiles of one set, leaving out what it has nothing to say about', () => {
    const v = T.setValues(S(A, { bands: [{ id: 'b-red', name: 'Red', color: '#eb5757' }] }), A, 0, 1, ['weight', 'reps', 'effort', 'warm', 'band', 'notes', 'speed', 'dist', 'next', 'partner', 'equip'])
    expect(v.weight).toBe('80 kg')
    expect(v.reps).toBe('6')
    expect(v.effort).toBe('RIR 1')
    expect(v.band).toBe('Red')
    expect(v.notes).toBe('slow down')
    expect(v.speed).toBeUndefined()
    expect(v.dist).toBeUndefined()
    expect(v.next).toMatch(/\+/)
    expect(v.partner).toBeUndefined()
    expect(T.setValues(S(A), A, 1, 0, ['partner']).partner).toBeTruthy()
  })
  it('reads cardio as time, distance, speed and incline', () => {
    const C = { id: 'c', start: 1, cur: 0, entries: [{ id: '0685', target: { mode: 'cardio', min: 20, speed: 8 }, sets: [{ min: 25, speed: 9.5, km: 4, incline: 3, done: false }] }] }
    const v = T.setValues(S(C), C, 0, 0, ['time', 'dist', 'speed', 'incline', 'weight', 'reps'])
    expect(v.time).toBe('25 min')
    expect(v.dist).toMatch(/^4 km/)
    expect(v.speed).toMatch(/9\.5/)
    expect(v.incline).toBe('3%')
    expect(v.weight).toBeUndefined()
  })
  it('takes the live heart rate first, else the watch\'s last set, and hides it without either', () => {
    expect(T.heartNow(A, { bpm: 141 })).toEqual({ bpm: 141, src: 'live' })
    expect(T.heartNow(A, null)).toEqual({ bpm: 130, src: 'watch' })
    expect(T.heartNow({ entries: [] }, { bpm: NaN })).toBeNull()
    expect(T.sessionValues(S({ ...A, entries: [entry('0025', [set()])] }), { entries: [entry('0025', [set()])] }, ['hr', 'hrZone']).hr).toBeUndefined()
  })
  it('gives a zone only with a birth year', () => {
    const now = new Date('2026-06-01').getTime()
    expect(T.hrZone(150, { birthYear: 1996 }, now)).toBe(4)
    expect(T.hrZone(120, { birthYear: 1996 }, now)).toBe(2)
    expect(T.hrZone(150, {}, now)).toBeNull()
    expect(T.hrZone(NaN, { birthYear: 1996 }, now)).toBeNull()
  })
  it('counts sets and keeps every session text short', () => {
    const v = T.sessionValues(S(A), A, ['sets', 'workout', 'gym', 'kcal', 'volume'])
    expect(v.sets).toBe('1/4')
    expect(v.workout).toBe('Legs')
    expect(v.gym).toBeUndefined()
    for (const x of Object.values(v)) expect(Array.from(x).length).toBeLessThanOrEqual(T.TEXT_MAX)
  })
})

describe('− and + lists', () => {
  const A = { id: 'w', cur: 0, entries: [entry('0025', [set({ w: 80, r: 8, rir: 2 })]), { id: '0685', target: { mode: 'cardio' }, sets: [{ min: 20 }] }] }
  it('walks the weight on its step and the reps by one, a few steps either side', () => {
    const adj = J.adjustFor(S(A), A, 0, 0, ['w', 'r', 'e'])
    expect(adj.w.v[adj.w.i]).toBe(80)
    expect(adj.w.v.length).toBeLessThanOrEqual(2 * J.LIVE_STEPS + 1)
    expect(adj.w.t[adj.w.i]).toBe('80 kg')
    expect(adj.r.v[adj.r.i]).toBe(8)
    expect(adj.e.t[adj.e.i]).toBe('RIR 2')
    expect(J.stepped(adj, 'w', 1)).toBeGreaterThan(80)
    expect(J.stepped(adj, 'r', -1)).toBe(7)
    finiteEverywhere(adj)
  })
  it('has nothing for cardio, and no effort with effort off', () => {
    expect(J.adjustFor(S(A), A, 1, 0, ['w', 'r', 'e'])).toEqual({})
    expect(J.adjustFor(S(A, { effort: 'none' }), A, 0, 0, ['e'])).toEqual({})
  })
  it('goes round the effort scale, through "not rated"', () => {
    const lad = J.effortLadder(S(null), 5)
    expect(lad.v[0]).toBe(J.NO_EFFORT)
    expect(J.stepped({ e: lad }, 'e', 1)).toBe(J.NO_EFFORT)
  })
})

describe('the Live Activity with the glance', () => {
  const big = () => {
    const long = 'Ultra wide single arm landmine rotational press with a pause '.repeat(3)
    const entries = Array.from({ length: 10 }, (_, i) => entry('c' + i, Array.from({ length: 6 }, () => set({ bands: ['b-red'], note: 'ноты '.repeat(30) })), { target: { name: long + i, mode: 'reps' } }))
    const everything = { look: 'detailed', show: Object.fromEntries(G.SHOW_KEYS.map(k => [k, true])), buttons: Object.fromEntries(G.BUTTON_KEYS.map(k => [k, true])), kinds: { lift: { d: G.KIND_DETAILS.lift, b: G.KIND_BUTTONS.lift } } }
    return S({ id: 'w', name: 'Day', start: 1, cur: 0, entries }, { liveWidget: everything, bands: [{ id: 'b-red', name: 'красная лента '.repeat(2), color: '#eb5757' }] })
  }
  it.each([false, true])('stays inside 4 KB with every tile and button on, hide reps %s, and every number finite', hide => {
    const live = LA.buildLiveActivity({ ...big(), wc: { hideSuggestedReps: hide } }, { endsAt: 5000, total: 90 }, {}, { live: { bpm: 150 }, now: 1e6 })
    expect(bytes(live)).toBeLessThanOrEqual(3600)
    expect(live.state.cur).toBeTruthy()
    finiteEverywhere(live)
  })
  it('sends each set its kind, its words and its buttons, and the settings once', () => {
    const A = { id: 'w', start: 1, cur: 0, entries: [entry('0025', [set({ w: 80, r: 8 }), set({ w: 82.5, r: 8 })]), entry('0043', [set({ w: 100, r: 5 })])] }
    const live = LA.buildLiveActivity(S(A, { liveWidget: { buttons: { adjust: true } } }))
    const st = live.state
    expect(st.cur.kd).toBeUndefined()
    expect(st.cur.tv.weight).toBe('80 kg')
    expect(st.ahead[0].tv.weight).toBe('82.5 kg')
    expect(st.cur.b).toEqual(['log', 'wDown', 'wUp', 'rDown', 'rUp', 'effort', 'next'])
    expect(st.cur.adj.r.v[st.cur.adj.r.i]).toBe(8)
    expect(st.cur.adj.w.v[st.cur.adj.w.i]).toBe(80)
    // − and + lists only for the set shown and the one right after it, to stay small.
    expect(st.ahead[1]?.adj).toBeUndefined()
    expect(st.g).toMatchObject({ lk: 'detailed', nx: true, rb: ['log', 'restAdd', 'restSkip'] })
    expect(st.tl['a.log']).toBe('Log set')
    expect(st.tl['a.wUp']).toBe('More weight')
    expect(st.lay).toBeUndefined()
  })
  it('carries the 180 px still the app ships, by its path in the package, only when the picture is on', () => {
    const A = { id: 'w', start: 1, cur: 0, entries: [entry('0025', [set()])] }
    const on = LA.buildLiveActivity(S(A, { liveWidget: { show: { picture: true } } }))
    expect(on.state.cur.img).toMatch(/^exercise-media\/still\/[\w-]+\.(webp|png|jpe?g)$/)
    expect(on.state.g.pic).toBe(true)
    const off = LA.buildLiveActivity(S(A))
    expect(off.state.cur.img).toBeUndefined()
  })
  it('keeps a revealed side count when trimming its adjustment list', () => {
    const cur = { target: 'L 60 kg · R 60 kg', tv: { reps: '12' }, adj: { r: { sides: 'LR', v: [12], t: ['12'], i: 0 } } }
    const live = { attributes: {}, state: { cur, ahead: [], unitStarts: [], g: { lk: 'clean' }, tl: { padding: 'x'.repeat(4000) } } }
    LA.fitLive(live)
    expect(cur.adj).toBeUndefined()
    expect(G.bigOf(cur)).toContain('12')
    expect(bytes(live)).toBeLessThanOrEqual(LA.LIVE_BUDGET)
  })
  it('falls back to the classic card rather than going over', () => {
    const live = { attributes: {}, state: { cur: { exName: 'x'.repeat(5000) }, ahead: [], unitStarts: [], g: { lk: 'clean' }, tl: {} } }
    LA.fitLive(live)
    expect(live.state.g).toBeUndefined()
  })
})

describe('the buttons, from any surface', () => {
  const mk = () => {
    let state = { S: S({ id: 'w', start: 1, cur: 0, entries: [entry('0025', [set({ w: 80, r: 8 }), set()]), entry('0043', [set()])] }) }
    ensureSetIds(state.S.active)
    const st = () => ({ ...state, update: fn => { const d = structuredClone(state.S); fn(d); state = { ...state, S: d } } })
    return { st, get S () { return state.S } }
  }
  const handlersFor = box => {
    const calls = []
    LA.bindLiveActions({
      setDone: (i, j) => { calls.push(['done', i, j]); box.st().update(s => { s.active.entries[i].sets[j].done = true }) },
      next: i => calls.push(['next', i]),
      restSkip: () => calls.push(['skip']),
      restAdd: sec => calls.push(['add', sec]),
      addSet: i => calls.push(['addSet', i]),
      pause: on => calls.push(['pause', on]),
      finish: wid => calls.push(['finish', wid]),
      timer: () => ({ endsAt: Date.now() + 60e3, total: 90 }),
    })
    return calls
  }
  it('applies a weight step once, whatever the queue sends twice', () => {
    const box = mk()
    handlersFor(box)
    const ev = { id: 'n1', type: 'adjust', wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0, field: 'w', value: 82.5 }
    expect(LA.applyLiveEvents([ev, ev], box.st)).toEqual(['n1', 'n1'])
    expect(box.S.active.entries[0].sets[0].w).toBe(82.5)
    expect(LA.applyLiveEvents([ev], box.st)).toEqual(['n1'])
  })
  it('consumes queued Add and Warm while locked and keeps the adjacent actual adjustment', () => {
    const box = mk()
    const change = fn => box.st().update(fn)
    change(s => {
      s.active.routineIds = ['r']
      s.active.structureUnlocked = true
      s.liveWidget = { kinds: { lift: { b: ['warm', 'addSet', 'rUp'] } } }
    })
    const rows = () => {
      const { cur, ahead, unitStarts } = LA.buildLiveActivity(box.S).state
      return [cur, ...ahead, ...unitStarts]
    }
    for (const row of rows()) expect(row.b).toEqual(expect.arrayContaining(['warm', 'addSet']))
    const events = ['addSet', 'warm', 'rUp'].map(k => LA.liveActionEvent(k, box.S))
    const undelivered = LA.liveActionEvent('addSet', box.S)
    change(s => { s.active.structureUnlocked = false })
    for (const row of rows()) {
      expect(row.b).not.toContain('warm')
      expect(row.b).not.toContain('addSet')
    }
    expect(LA.liveActionEvent('addSet', box.S)).toBeNull()
    expect(LA.liveActionEvent('warm', box.S)).toBeNull()
    expect(LA.applyLiveEvents(events, box.st)).toEqual(events.map(e => e.id))
    const sets = () => box.S.active.entries[0].sets
    expect(sets()).toHaveLength(2)
    expect(sets()[0]).toMatchObject({ r: 9, done: false })
    expect(sets()[0].phase).not.toBe('warmup')
    change(s => { s.active.structureUnlocked = true })
    LA.bindLiveActions({ addSet: idx => change(s => s.active.entries[idx].sets.push(set())) })
    const fresh = LA.liveActionEvent('addSet', box.S)
    LA.applyLiveEvents([...events, fresh, fresh], box.st)
    expect(sets()).toHaveLength(3)
    // Never delivered during the lock: permission is evaluated when the card is heard.
    LA.applyLiveEvents([undelivered, undelivered], box.st)
    expect(sets()).toHaveLength(4)
  })
  it('adds once to the occurrence shown on the card, even after another copy takes its position', () => {
    const box = mk()
    box.st().update(s => { s.active.entries[0].sets.forEach(row => { row.done = true }) })
    const add = LA.liveActionEvent('addSet', box.S)
    box.st().update(s => {
      s.active.entries.splice(1, 0, entry('0043', [set()]))
      ensureSetIds(s.active)
    })
    expect(LA.applyLiveEvents([add], box.st)).toEqual([]) // still valid: wait for the workout screen
    const calls = handlersFor(box)
    expect(LA.applyLiveEvents([add, add], box.st)).toEqual([add.id, add.id])
    expect(calls).toEqual([['addSet', 2]])
  })
  it('consumes an Add for a replaced occurrence without waiting for the screen or retrying it', () => {
    const box = mk()
    const add = LA.liveActionEvent('addSet', box.S)
    box.st().update(s => {
      s.active.entries[0] = entry('0025', [set(), set(), set()])
      ensureSetIds(s.active)
    })
    expect(LA.applyLiveEvents([add], box.st)).toEqual([add.id])
    const calls = handlersFor(box)
    expect(LA.applyLiveEvents([add], box.st)).toEqual([add.id])
    expect(calls).toEqual([])
  })
  it('a queued Warm without a SID does not turn the deleted row’s neighbour into a warm-up', () => {
    const box = mk()
    const warm = LA.liveActionEvent('warm', box.S)
    delete warm.sid
    box.st().update(s => {
      s.active.entries[0].sets.shift()
      s.active.entries[0].sets.push(set())
      ensureSetIds(s.active)
    })
    const before = structuredClone(box.S.active)
    expect(LA.applyLiveEvents([warm, warm], box.st)).toEqual([warm.id, warm.id])
    expect(box.S.active).toEqual(before)
  })
  it('keeps an actual rep adjustment when hiding is enabled later', () => {
    const box = mk()
    expect(LA.applyAdjust(box.S, 0, 0, 'r', 13)).toBe(true)
    expect(box.S.active.entries[0].sets[0]).toMatchObject({ r: 13, repEntered: { set: true } })
    box.S.wc = { hideSuggestedReps: true }
    expect(LA.buildLiveActivity(box.S).state.cur).not.toHaveProperty('blankR')
    expect(LA.buildLiveActivity(box.S).state.cur.tv.reps).toBe('13')
  })
  it('leaves a logged set alone and refuses junk numbers', () => {
    const box = mk()
    handlersFor(box)
    box.st().update(s => { s.active.entries[0].sets[0].done = true })
    LA.applyLiveEvents([{ id: 'n2', type: 'adjust', wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0, field: 'w', value: 200 }], box.st)
    LA.applyLiveEvents([{ id: 'n3', type: 'adjust', wid: 'w', exId: '0025', entryIdx: 0, setIdx: 1, field: 'r', value: NaN }], box.st)
    expect(box.S.active.entries[0].sets[0].w).toBe(80)
    expect(box.S.active.entries[0].sets[1].r).toBe(8)
  })
  it('sets the effort on the profile\'s scale, and clears it with "not rated"', () => {
    const box = mk()
    handlersFor(box)
    LA.applyLiveEvents([{ id: 'e1', type: 'adjust', wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0, field: 'e', value: 3 }], box.st)
    expect(box.S.active.entries[0].sets[0].rir).toBe(3)
    LA.applyLiveEvents([{ id: 'e2', type: 'adjust', wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0, field: 'e', value: J.NO_EFFORT }], box.st)
    expect(box.S.active.entries[0].sets[0].rir).toBeUndefined()
  })
  it('runs the in-app card\'s Log set through the same path, so a Lock Screen tap for that set does nothing more', () => {
    const box = mk()
    const calls = handlersFor(box)
    expect(LA.runLiveAction('log', box.st)).toBe(true)
    LA.applyLiveEvents([{ id: 'lock-1', type: 'setDone', wid: 'w', exId: '0025', entryIdx: 0, setIdx: 0 }], box.st)
    expect(calls.filter(c => c[0] === 'done')).toEqual([['done', 0, 0]])
  })
  it('pauses to the state asked for, not as a toggle', () => {
    const box = mk()
    const calls = handlersFor(box)
    LA.applyLiveEvents([{ id: 'p1', type: 'pause', wid: 'w', on: true }, { id: 'p2', type: 'pause', wid: 'w', on: false }], box.st)
    expect(calls).toEqual([['pause', true]])
  })
  it('adds rest only to the rest it was tapped on, a minute at the most', () => {
    const box = mk()
    const calls = handlersFor(box)
    LA.applyLiveEvents([{ id: 'r1', type: 'restAdd', wid: 'w', sec: 9999, at: Date.now() }], box.st)
    expect(calls).toEqual([['add', 60]])
  })
  it('goes back an exercise, adds a set, and makes a set a warm-up', () => {
    const box = mk()
    const calls = handlersFor(box)
    const warm = LA.liveActionEvent('warm', box.S)
    box.st().update(s => { s.active.cur = 1 })
    LA.applyLiveEvents([{ id: 'v1', type: 'prev', wid: 'w', fromEntryIdx: 1 }, LA.liveActionEvent('addSet', box.S)], box.st)
    expect(calls).toEqual([['next', 0], ['addSet', 1]])
    LA.applyLiveEvents([warm], box.st)
    expect(box.S.active.entries[0].sets.some(x => x.phase === 'warmup' || x.warmup === true)).toBe(true)
  })
  it('makes no event for a button that means nothing now', () => {
    const box = mk()
    expect(LA.liveActionEvent('restSkip', box.S, { timer: null })).toBeNull()
    expect(LA.liveActionEvent('restAdd', box.S, { timer: { endsAt: 1, total: 1 } })).toMatchObject({ type: 'restAdd', sec: LL.REST_ADD_SEC })
    expect(LA.liveActionEvent('wUp', box.S)).toMatchObject({ type: 'adjust', field: 'w' })
    expect(LA.liveActionEvent('nope', box.S)).toBeNull()
  })
  it('opens the Finish sheet once the workout screen is there', async () => {
    const box = mk()
    LA._setLivePluginForTest({ drain: async () => ({ events: [] }) }, box.st)
    LA.requestLiveFinish('w')
    const calls = handlersFor(box)
    await LA.drainLiveEvents()
    expect(calls).toEqual([['finish', 'w']])
  })
})

it('requires a real live weight edit to prove an ADP zero and keeps its manual provenance', () => {
  const row = { w: 0, r: 8, done: false }
  const e = { id: '0017', planned: { policy: 'adp' }, sets: [row] }
  const s = { active: { entries: [e] } }
  LA.applyAdjust(s, 0, 0, 'w', 0)
  expect(e.sets[0]).not.toHaveProperty('adpZero')
  LA.applyAdjust(s, 0, 0, 'w', 5)
  LA.applyAdjust(s, 0, 0, 'w', 0)
  expect(e.sets[0]).toMatchObject({ w: 0, adpZero: true, weightOrigin: 'manual' })
  LA.applyAdjust(s, 0, 0, 'w', 5)
  expect(e.sets[0]).not.toHaveProperty('adpZero')
})
