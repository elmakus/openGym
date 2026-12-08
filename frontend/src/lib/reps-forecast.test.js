import { describe, expect, it } from 'vitest'
import { canReplayRepForecast, estimatedRepsForRow, estimatedRepsForKeys } from './reps-forecast.ts'
import { convertStateUnit } from './units.js'
import { registerCustom } from './exercises.js'
import { buildCombinedEntries } from './session-merge.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { syncSideAggregate } from './workout-model.js'

const day = 86400000
const now = Date.UTC(2026, 11, 4, 12)
const row = (w, r, done = true) => ({ w, r, done })
const entry = (sets, extra = {}) => ({ id: '0861', target: { mode: 'reps', sets: 2 }, sets, ...extra })
const session = (days, e, extra = {}) => ({ id: 'w' + days, start: now - days * day, entries: [e], ...extra })
const state = (entries, history, extra = {}) => ({ unit: 'kg', active: { id: 'active', start: now, entries }, workouts: history, ...extra })
const forecast = S => estimatedRepsForRow(S, 0, 0)
const pair = (L, R) => syncSideAggregate({ sides: { L, R } })

describe('estimated reps from comparable history', () => {
  it('returns actual reps at the same load through native aliases and falls back very near failure capacity one', () => {
    const lift = (id, w, r, done = true) => entry([row(w, r, done)], { id })
    const hist = [session(1, lift('1066', 60, 12)), session(2, lift('3359', 60, 12))]
    expect.soft(forecast(state([lift('3359', 60, 8, false)], hist))).toBe(12)
    expect(forecast(state([lift('3359', 100, 8, false)], [
      session(1, lift('1066', 97.5, 1)), session(2, lift('3359', 97.5, 1)),
    ]))).toBeNull()
  })

  it('uses the median of three most recent comparable observations without mutating state', () => {
    const S = state([entry([row(65, 8, false)])], [
      session(5, entry([row(60, 50)])), session(3, entry([row(60, 13)])),
      session(1, entry([row(60, 15)])), session(2, entry([row(60, 14)])),
      session(-1, entry([row(65, 40)])),
      session(0.5, entry([row(65, 40)]), { id: 'active' }),
    ])
    const before = structuredClone(S)
    expect(forecast(S)).toBe(11)
    expect(S).toEqual(before)
  })
  it('does not expand the three-session window when load conversions are outside the model', () => {
    const S = state([entry([row(20, 8, false)])], [
      session(1, entry([row(200, 1)])), session(2, entry([row(200, 1)])),
      session(3, entry([row(20, 12)])), session(4, entry([row(20, 13)])),
    ])
    expect(forecast(S)).toBeNull()
    S.workouts[1] = session(2, entry([row(20, 13)]))
    expect(forecast(S)).toBe(13)
    S.workouts[3] = session(4, entry([row(20, 99)]))
    expect(forecast(S)).toBe(13)
  })
  it.each([['0025', 23], ['0739', 26], ['0861', 21], ['1425', 21], ['1391', 21]])(
    'uses the appropriate canonical curve for %s', (id, expected) => {
      const S = state([entry([row(45, 8, false)], { id })],
        [1, 2].map(d => session(d, entry([row(60, 12)], { id }))))
      expect(forecast(S)).toBe(expected)
    },
  )
  it.each([['0739', 82, 5, 84.5, 2], ['0025', 58.9, 15, 56.4, 17]])(
    'rounds a mathematical half up at the final median for %s', (id, w, r, load, rounded) => {
      const current = row(load, 8, false)
      for (const days of [[1, 2], [1, 2, 3]]) {
        const S = state([entry([current], { id })], days.map(d => session(d, entry([row(w, r)], { id }))))
        for (const [change, expected] of [[1e-11, rounded - 1], [0, rounded], [-1e-11, rounded]]) {
          current.w = load + change
          expect.soft(forecast(S)).toBe(expected)
        }
      }
    },
  )
  it('averages the two unrounded estimates', () => {
    const S = state([entry([row(65, 8, false)])], [8, 9].map((r, i) => session(i + 1, entry([row(60, r)]))))
    // Adjusted 4.64… and 5.62… average to 5.13…; rounding to 5 and 6 first would give 6.
    expect(forecast(S)).toBe(5)
  })
  it.each([['0739', 11], ['1463', 11], ['1464', 11], ['1425', 12], ['1391', 12], ['0861', 12]])(
    'uses the leg curve for bilateral sled leg presses including camera views (%s)', (id, expected) => {
      const S = state([entry([row(65, 8, false)], { id })],
        [1, 2].map(d => session(d, entry([row(60, 15)], { id }))))
      expect(forecast(S)).toBe(expected)
    },
  )
  it('needs two completed positive observations within 42 days', () => {
    const S = state([entry([row(60, 8, false)])], [
      session(43, entry([row(60, 12)])), session(1, entry([row(60, 12)])),
      session(2, entry([row(60, 12, false)])), session(3, entry([row(60, 0)])),
    ])
    expect(forecast(S)).toBeNull()
    S.workouts.push(session(42, entry([row(60, 12)])))
    expect(forecast(S)).toBe(12)
  })
  it('keeps the 42-day cutoff at the original start after a pause', () => {
    const S = state([entry([row(60, 8, false)])], [
      session(1, entry([row(60, 12)])), session(42, entry([row(60, 12)])),
    ])
    expect(forecast(S)).toBe(12)
    S.active.start += 3600000
    S.active.pausedMs = 3600000
    expect(forecast(S)).toBe(12)
  })
  it('never reads a row or a workout completed after the active session began', () => {
    const S = state([entry([row(60, 8, false)])], [
      session(1, entry([row(60, 12)])),
      session(2, entry([{ ...row(60, 12), at: now + 1000 }])),
    ])
    expect(forecast(S)).toBeNull()
    S.workouts[1].entries[0].sets[0].at = now - 1000
    S.workouts[1].end = now + 1000
    expect(forecast(S)).toBeNull()
  })
  it('does not compress incomplete ordinary rows', () => {
    const S = state([entry([row(60, 8, false), row(60, 8, false)])], [
      session(1, entry([{ ...row(60, 30), warmup: true }, row(60, 20, false), row(60, 7)])),
      session(2, entry([row(60, 20, false), row(60, 9)])),
    ])
    expect(forecast(S)).toBeNull()
    expect(estimatedRepsForRow(S, 0, 1)).toBe(8)
  })
  it('keeps unilateral observations separate', () => {
    const sideRow = (l, r, done = true) => ({ w: 60, r: l + r, done, sides: { L: row(60, l, done), R: row(60, r, done) } })
    const S = state([entry([sideRow(8, 8, false)])], [
      session(1, entry([sideRow(10, 14)])), session(2, entry([sideRow(12, 16)])),
    ])
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBe(11)
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBe(15)
    expect(forecast(S)).toBeNull()
    expect(estimatedRepsForKeys(S, 0, 0, ['L'], 60)).toBe(11)
    expect(estimatedRepsForKeys(S, 0, 0, ['L','R'], 60)).toBeNull()
    expect(estimatedRepsForKeys(S, 0, 0, ['R'], 55)).toBeNull()
    S.workouts = [session(1, entry([sideRow(12, 11)])), session(2, entry([sideRow(12, 11)]))]
    expect(estimatedRepsForKeys(S, 0, 0, ['L','R'], 60)).toBe(23)
    expect(estimatedRepsForKeys(S, 0, 0, ['L','R','L'], 60)).toBeNull()
  })
  it('reads a recorded both-sides total in comparable whole reps, never as a limb result', () => {
    const target = { mode: 'reps', side: true }
    const saved = total => [1, 2].map(d => buildCompletedWorkout(session(d, entry([row(60, total)], { target })), { end: now - d * day + 1000 }))
    const S = state([entry([row(60, 8, false)])], saved(24))
    expect.soft(forecast(S)).toBe(12)
    S.workouts = saved(25)
    expect.soft(forecast(S)).toBeNull()
    S.workouts = saved(24)
    S.active.entries[0].target = target
    expect.soft(forecast(S)).toBe(24) // the scalar field itself asks for the total
    S.active.entries = [entry([pair(row(60, 8, false), row(60, 8, false))], { target })]
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBeNull()
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBeNull()
  })
  it('uses the native parent timestamp when a historical limb has no own stamp', () => {
    const sideRow = (done, at) => ({ w: 60, r: 24, done, at, sides: { L: row(60, 12, done), R: row(60, 12, done) } })
    const S = state([entry([sideRow(false)])], [
      session(1, entry([sideRow(true, now - day)])),
      session(2, entry([sideRow(true, now + 1000)]), { end: now - 1000 }),
    ])
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBeNull()
    S.workouts[1].entries[0].sets[0].sides.L.at = now - day
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBe(12)
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBeNull()
  })
  it('keeps an unchecked limb in its own work-set position', () => {
    const open = () => pair(row(60, 8, false), row(60, 8, false))
    const history = [1, 2].map(d => session(d, entry([
      pair(row(60, 10), row(60, 8, false)), pair(row(60, 12), row(60, 14)),
    ])))
    const S = state([entry([open(), open()])], history)
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBe(10)
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBeNull()
    expect(estimatedRepsForRow(S, 0, 1, 'L')).toBe(12)
    expect(estimatedRepsForRow(S, 0, 1, 'R')).toBe(14)
  })
  it('does not read a partial side record as a scalar result', () => {
    const partial = { ...row(60, 12), sides: { L: row(60, 12) } }
    const S = state([entry([row(60, 8, false)])], [1, 2].map(d => session(d, entry([partial]))))
    expect(forecast(S)).toBeNull()
    S.active.entries[0].sets[0] = { ...partial, done: false }
    expect(canReplayRepForecast(S, 0, 0, ['set'], 60)).toBe(false)
  })
  it('does not use a warmup, a completed active row, bands or zero external load', () => {
    const history = [1, 2].map(d => session(d, entry([row(60, 12)])))
    for (const active of [
      { ...row(60, 8, false), phase: 'warmup' }, { ...row(60, 8, false), bands: ['red'] }, row(60, 8), row(0, 8, false),
    ]) {
      expect(forecast(state([entry([active])], history))).toBeNull()
    }
    history[0].entries[0].sets[0].bands = ['red']
    expect(forecast(state([entry([row(60, 8, false)])], history))).toBeNull()
  })
  it('rejects incompatible back-off and special-set configurations', () => {
    const current = entry([row(60, 8, false), row(60, 8, false)])
    const old = entry([row(60, 12), row(60, 12)], { target: { mode: 'reps', backoff: true } })
    const S = state([current], [1, 2].map(d => session(d, old)))
    expect(forecast(S)).toBeNull()
    S.workouts = [1, 2].map(d => session(d, entry([{ ...row(60, 12), type: 'dropset' }, row(60, 12), row(60, 12)])))
    expect(estimatedRepsForRow(S, 0, 1)).toBeNull()
  })
  it.each([false, true])('pools actual reps across routines, ranges, gyms and brands (Per gym: %s)', split => {
    const slot = { id: '0861', sets: 1, repsMin: 5, reps: 8, weight: 60 }
    const routines = [
      { id: 'heavy', prog: 'off', ex: [slot] },
      { id: 'light', prog: 'off', ex: [{ ...slot, id: '0025', sg: 1 }, { ...slot, sg: 1, repsMin: 10, reps: 15 }] },
    ]
    const S = state([], [], { routines, exGym: { '0861': { split, brands: { here: 'Gamma' } } } })
    const build = rid => buildCombinedEntries(S, [rid]).entries
    S.active.entries = build('heavy')
    S.active.gym = { id: 'here' }
    S.workouts = [['light', 'Alpha', 10], ['heavy', 'Beta', 14]].map(([rid, brand, r], i) => {
      const entries = build(rid)
      for (const e of entries) Object.assign(e.sets[0], { r: e.id === slot.id ? r : 30, done: true })
      const w = { ...session(i + 1), entries, gym: { id: 'gym-' + i }, routineIds: [rid] }
      return buildCompletedWorkout(w, { end: w.start + 60000, brandFor: () => brand })
    })
    const before = structuredClone(S)
    expect(forecast(S)).toBe(12)
    expect(S).toEqual(before)
  })
  it('pools drawing aliases but skips a repeated canonical exercise in history or today', () => {
    const lift = (id, r, done = true) => entry([row(60, r, done)], { id })
    const S = state([lift('3359', 8, false)], [
      session(1, lift('3359', 10)), session(2, lift('1066', 14)), session(3, lift('0861', 40)),
    ])
    expect(forecast(S)).toBe(12)
    S.workouts[1].entries.push(lift('3359', 30))
    expect(forecast(S)).toBeNull()
    S.workouts[1].entries.pop()
    expect(canReplayRepForecast(S, 0, 0, ['set'], 60)).toBe(true)
    expect(canReplayRepForecast(S, 0, 0, ['set'], 65)).toBe(false)
    S.active.entries.push(lift('1066', 8, false))
    for (const i of [0, 1]) {
      expect(estimatedRepsForRow(S, i, 0)).toBeNull()
      expect(canReplayRepForecast(S, i, 0, ['set'], 60)).toBe(false)
    }
  })
  it('uses the general curve for legacy custom exercises even with catalogue-like names', () => {
    const id = 'c-forecast-legacy'
    const custom = { id, n: 'leg press', eq: 'sled machine', bp: 'upper legs', tg: 'quads', sm: [] }
    const S = state([entry([row(65, 8, false)], { id })], [1, 2].map(d => session(d, entry([row(60, 15)], { id }))), { customEx: [custom] })
    registerCustom(S.customEx)
    try { expect(forecast(S)).toBe(12) } finally { registerCustom([]) }
  })
  it('ignores actual effort metadata', () => {
    const history = [1, 2].map(d => session(d, entry([{ ...row(60, 12), rir: d, rpe: 10 - d }])))
    expect(forecast(state([entry([row(60, 8, false)])], history))).toBe(12)
  })
  it('supports ordinary unweighted bodyweight repetitions', () => {
    const bw = sets => entry(sets, { id: '0652', target: { mode: 'reps', bodyweight: true } })
    expect(forecast(state([bw([row(0, 8, false)])], [1, 2].map(d => session(d, bw([row(0, 12)])))))).toBe(12)
  })
  it.each(['0017', '0841'])('requires a known current zero for a body-load forecast and replay (%s)', id => {
    const lift = sets => entry(sets, { id, planned: { policy: 'adp' } })
    const current = row(0, 8, false)
    const S = state([lift([current])], [1, 2].map(d =>
      session(d, lift([{ ...row(0, 12), adpZero: true }]), { bw: 80 })))
    S.active.bw = 80
    const replay = () => canReplayRepForecast(S, 0, 0, ['set'], 0)
    current.adpZero = true
    expect(forecast(S)).toBe(12)
    expect(replay()).toBe(true)
    delete current.adpZero
    current.adpZeroIntent = true
    expect(forecast(S)).toBe(12)
    expect(replay()).toBe(true)
    delete current.adpZeroIntent
    expect.soft(forecast(S)).toBeNull()
    expect(replay()).toBe(false)
    Object.assign(current, { adpZero: true, adpUnverified: true })
    expect(forecast(S)).toBeNull()
  })

  it('does not borrow zero evidence from the opposite limb', () => {
    const pair = (r, done) => ({ ...row(0, r * 2, done), sides: {
      L: { ...row(0, r, done), adpZero: true }, R: { ...row(0, r, done), adpZero: true },
    } })
    const lift = set => entry([set], { id: '0017', planned: { policy: 'adp' }, target: { mode: 'reps', side: true } })
    const current = pair(8, false)
    delete current.sides.R.adpZero
    const S = state([lift(current)], [1, 2].map(d => session(d, lift(pair(12, true)), { bw: 80 })))
    S.active.bw = 80
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBe(12)
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBeNull()
    expect(canReplayRepForecast(S, 0, 0, ['L', 'R'], 0)).toBe(false)
  })
  it.each([{ backoff: true }, { pyramid: [12, 8] }])('leaves matching special plans to their seed (%j)', target => {
    const S = state([entry([row(60, 8, false)], { target })],
      [1, 2].map(d => session(d, entry([row(60, 12)], { target }))))
    expect(forecast(S)).toBeNull()
    expect(canReplayRepForecast(S, 0, 0, ['set'], 60)).toBe(false)
  })
  it('leaves a per-side intensifier to the native seed', () => {
    const mixed = pair({ ...row(60, 12), type: 'restpause', cluster: true }, row(60, 12))
    const open = pair(row(60, 8, false), row(60, 8, false))
    const S = state([entry([open])], [1, 2].map(d => session(d, entry([mixed]))))
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBeNull()
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBeNull()
  })
  it('uses ordinary unweighted push-ups but not their unsupported added weight', () => {
    const pushup = sets => entry(sets, { id: '0259', target: { mode: 'reps', bodyweight: true } })
    const S = state([pushup([row(0, 8, false)])], [1, 2].map(d => session(d, pushup([row(0, 12)]))))
    expect(forecast(S)).toBe(12)
    S.active.entries[0].sets[0].w = 10
    S.workouts.forEach(w => { w.entries[0].sets[0].w = 10 })
    expect(forecast(S)).toBeNull()
  })
  it('supports added weight on an ordinary whole-body pull-up and excludes unknown weighted resistance', () => {
    const pullup = sets => entry(sets, { id: '0652', target: { mode: 'reps', bodyweight: true } })
    const S = state([pullup([row(15, 8, false)])], [1, 2].map(d => session(d, pullup([row(10, 12)]), { bw: 90 })))
    S.active.bw = 90
    const expected = forecast(S)
    expect(expected).toBe(10)
    expect(forecast(convertStateUnit(S, 'lb'))).toBe(expected)
    S.workouts[0].entries[0].sets[0].w = 0
    expect(forecast(S)).toBeNull()
    const crunch = sets => entry(sets, { id: '1250' })
    expect(forecast(state([crunch([row(10, 8, false)])], [1, 2].map(d => session(d, crunch([row(10, 12)])))))).toBeNull()
  })
  it('uses actual prior readings, not a daily average containing later readings', () => {
    const assist = sets => entry(sets, { id: '0017', target: { mode: 'reps' } })
    const S = state([assist([row(25, 8, false)])], [1, 2].map(d => session(d, assist([row(30, 12)]), { bw: 90 })))
    S.active.start = new Date(2026, 11, 4, 15).getTime()
    S.bodyweight = [{ d: '2026-12-04', w: 100, ins: [{ id: 'am', at: '08:00', w: 90 }, { id: 'pm', at: '20:00', w: 110 }] }]
    expect(forecast(S)).toBe(9)
    S.bodyweight[0].ins = [S.bodyweight[0].ins[1]]
    expect(forecast(S)).toBeNull()
    S.active.bw = 90
    Object.assign(S.active.entries[0].sets[0], { w: 0, adpZero: true })
    S.workouts.forEach(w => { w.entries[0].sets[0].w = 0 })
    expect(forecast(S)).toBe(12)
  })
  it('does not admit a weigh-in taken during a pause when resuming', () => {
    const assist = sets => entry(sets, { id: '0017', target: { mode: 'reps' } })
    const S = state([assist([row(25, 8, false)])], [1, 2].map(d => session(d, assist([row(30, 12)]), { bw: 90 })))
    S.active.start = new Date(2026, 11, 4, 15).getTime()
    S.bodyweight = [{ d: '2026-12-04', w: 90, t: S.active.start + 1800000 }]
    expect(forecast(S)).toBeNull()
    S.active.start += 3600000
    S.active.pausedMs = 3600000
    expect(forecast(S)).toBeNull()
  })
  it('does not assume an untimed same-day weigh-in preceded the session', () => {
    const assist = sets => entry(sets, { id: '0017', target: { mode: 'reps' } })
    const S = state([assist([row(25, 8, false)])], [1, 2].map(d => session(d, assist([row(30, 12)]), { bw: 90 })))
    S.active.start = new Date(2026, 11, 4, 15).getTime()
    for (const reading of [{ d: '2026-12-04', w: 90 }, { d: '2026-12-04', w: 90, ins: [{ id: 'untimed', at: null, w: 90 }] }]) {
      S.bodyweight = [reading]
      expect(forecast(S)).toBeNull()
      S.bodyweight.unshift({ d: '2026-12-03', w: 90 })
      expect(forecast(S)).toBe(9)
    }
    S.bodyweight = [{ d: '2026-12-04', w: 90, t: new Date(2026, 11, 4, 14, 59, 59).getTime() }]
    expect(forecast(S)).toBe(9)
    S.bodyweight[0].t = new Date(2026, 11, 4, 15, 0, 1).getTime()
    expect(forecast(S)).toBeNull()
  })
  it('uses frozen ADP bodyweight and never guesses the time of a dated workout', () => {
    const assist = sets => entry(sets, { id: '0017', target: { mode: 'reps' } })
    const S = state([assist([row(25, 8, false)])], [1, 2].map(d =>
      session(d, assist([row(30, 12)]), { bw: 90, adpBw: { value: 90, unit: 'kg' } })))
    S.active.adpBw = { value: 90, unit: 'kg' }
    S.active.bw = 100
    expect(forecast(S)).toBe(9)
    S.workouts[0].adpBw.value = 0
    expect(forecast(S)).toBeNull()
    delete S.workouts[0].adpBw
    delete S.active.adpBw
    delete S.active.bw
    delete S.active.start
    S.active.d = '2026-12-04'
    S.bodyweight = [{ d: '2026-12-04', ins: [{ id: 'am', at: '08:00', w: 90 }] }]
    expect(forecast(S)).toBeNull()
    S.bodyweight.unshift({ d: '2026-12-03', w: 90 })
    expect(forecast(S)).toBe(9)
  })
  it('normalizes explicit dumbbell meanings across routines and skips ambiguous or excluded loads', () => {
    const bell = (sets, meaning, rid = 'heavy') => entry(sets, { id: '0294', rid, target: { mode: 'reps', dbLoad: meaning } })
    const S = state([bell([row(20, 8, false)], 'each')], [
      session(1, bell([row(40, 10)], 'total')), session(2, bell([row(20, 40)], 'as')),
      session(3, bell([row(20, 14)], 'each', 'light')),
    ])
    expect(forecast(S)).toBe(12)
    S.workouts[2].entries[0].noProg = true
    expect(forecast(S)).toBeNull()
  })
  it('does not interpret a per-bell load as an ordinary machine load on reveal or replay', () => {
    const current = entry([row(60, 8, false)], { target: { dbLoad: 'each' } })
    const S = state([current], [1, 2].map(d => session(d, entry([row(60, 12)]))))
    expect(forecast(S)).toBeNull()
    expect(canReplayRepForecast(S, 0, 0, ['set'], 60)).toBe(false)
  })
  it('uses net load for assistance and does not borrow future bodyweight', () => {
    const assist = sets => entry(sets, { id: '0017', target: { mode: 'reps' } })
    const S = state([assist([row(25, 8, false)])], [1, 2].map(d => session(d, assist([row(30, 12)]), { bw: 90 })))
    S.active.bw = 90
    expect(forecast(S)).toBe(9)
    delete S.active.bw
    S.bodyweight = [{ d: '2026-12-05', w: 90 }]
    expect(forecast(S)).toBeNull()
  })
  it('excludes unverified and ambiguous ADP observations but keeps legacy assistance zeros', () => {
    const assist = sets => entry(sets, { id: '0017', target: { mode: 'reps' } })
    const adp = sets => entry(sets, { id: '0017', target: { mode: 'reps' }, planned: { policy: 'adp' } })
    const S = state([assist([row(25, 8, false)])], [1, 2].map(d => session(d, assist([row(30, 12)]), { bw: 90 })))
    S.active.bw = 90
    expect(forecast(S)).toBe(9)
    S.workouts = [1, 2].map(d => session(d, assist([{ ...row(30, 12), adpUnverified: true }]), { bw: 90 }))
    expect(forecast(S)).toBeNull()
    Object.assign(S.active.entries[0].sets[0], { w: 0, adpZero: true })
    S.workouts = [1, 2].map(d => session(d, adp([row(0, 12)]), { bw: 90 }))
    expect(forecast(S)).toBeNull()
    S.workouts.forEach(w => { w.entries[0].sets[0].adpZeroIntent = true })
    expect(forecast(S)).toBeNull()
    S.workouts = [1, 2].map(d => session(d, adp([{ ...row(0, 12), adpZero: true }]), { bw: 90 }))
    expect(forecast(S)).toBe(12)
    S.workouts = [1, 2].map(d => session(d, assist([row(0, 12)]), { bw: 90 }))
    expect(forecast(S)).toBe(12)
  })
})
