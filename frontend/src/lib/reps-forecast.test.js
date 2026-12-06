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
  it('uses the median of three most recent comparable observations without mutating state', () => {
    const S = state([entry([row(65, 8, false)])], [
      session(5, entry([row(60, 50)])), session(3, entry([row(60, 13)])),
      session(1, entry([row(60, 15)])), session(2, entry([row(60, 14)])),
      session(-1, entry([row(65, 40)])),
    ])
    const before = structuredClone(S)
    expect(forecast(S)).toBe(13)
    expect(S).toEqual(before)
  })
  it('does not expand the three-session window when load conversions are outside the model', () => {
    const S = state([entry([row(20, 8, false)])], [
      session(1, entry([row(200, 1)])), session(2, entry([row(200, 1)])),
      session(3, entry([row(20, 12)])), session(4, entry([row(20, 13)])),
    ])
    expect(forecast(S)).toBeNull()
    S.workouts[1] = session(2, entry([row(20, 13)]))
    expect(forecast(S)).toBe(15)
    S.workouts[3] = session(4, entry([row(20, 99)]))
    expect(forecast(S)).toBe(15)
  })
  it.each([['0025', 25], ['0739', 28], ['0861', 23], ['1425', 23], ['1391', 23]])(
    'uses the appropriate canonical curve for %s', (id, expected) => {
      const S = state([entry([row(45, 8, false)], { id })],
        [1, 2].map(d => session(d, entry([row(60, 12)], { id }))))
      expect(forecast(S)).toBe(expected)
    },
  )
  it.each([['0739', 82, 5, 84.5, 4], ['0025', 58.9, 15, 56.4, 19]])(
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
    // 6.64… and 7.62… average to 7.13…; rounding them to 7 and 8 first would give 8.
    expect(forecast(S)).toBe(7)
  })
  it.each([['0739', 13], ['1463', 13], ['1464', 13], ['1425', 14], ['1391', 14], ['0861', 14]])(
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
    expect(forecast(S)).toBe(14)
  })
  it('keeps the 42-day cutoff at the original start after a pause', () => {
    const S = state([entry([row(60, 8, false)])], [
      session(1, entry([row(60, 12)])), session(42, entry([row(60, 12)])),
    ])
    expect(forecast(S)).toBe(14)
    S.active.start += 3600000
    S.active.pausedMs = 3600000
    expect(forecast(S)).toBe(14)
  })
  it('never reads a historical row completed after the active session began', () => {
    const S = state([entry([row(60, 8, false)])], [
      session(1, entry([row(60, 12)])),
      session(2, entry([{ ...row(60, 12), at: now + 1000 }])),
    ])
    expect(forecast(S)).toBeNull()
  })
  it('does not compress incomplete ordinary rows', () => {
    const S = state([entry([row(60, 8, false), row(60, 8, false)])], [
      session(1, entry([row(60, 20, false), row(60, 7)])),
      session(2, entry([row(60, 20, false), row(60, 9)])),
    ])
    expect(forecast(S)).toBeNull()
    expect(estimatedRepsForRow(S, 0, 1)).toBe(10)
  })
  it('keeps unilateral observations separate', () => {
    const sideRow = (l, r, done = true) => ({ w: 60, r: l + r, done, sides: { L: row(60, l, done), R: row(60, r, done) } })
    const S = state([entry([sideRow(8, 8, false)])], [
      session(1, entry([sideRow(10, 14)])), session(2, entry([sideRow(12, 16)])),
    ])
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBe(13)
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBe(17)
    expect(forecast(S)).toBeNull()
    expect(estimatedRepsForKeys(S, 0, 0, ['L'], 60)).toBe(13)
    expect(estimatedRepsForKeys(S, 0, 0, ['L','R'], 60)).toBeNull()
    expect(estimatedRepsForKeys(S, 0, 0, ['R'], 55)).toBeNull()
    S.workouts = [session(1, entry([sideRow(12, 11)])), session(2, entry([sideRow(12, 11)]))]
    expect(estimatedRepsForKeys(S, 0, 0, ['L','R'], 60)).toBe(27)
    expect(estimatedRepsForKeys(S, 0, 0, ['L','R','L'], 60)).toBeNull()
  })
  it('reads a recorded both-sides total in comparable whole reps, never as a limb result', () => {
    const target = { mode: 'reps', side: true }
    const saved = total => [1, 2].map(d => buildCompletedWorkout(session(d, entry([row(60, total)], { target })), { end: now - d * day + 1000 }))
    const S = state([entry([row(60, 8, false)])], saved(24))
    expect.soft(forecast(S)).toBe(14)
    S.workouts = saved(25)
    expect.soft(forecast(S)).toBeNull()
    S.workouts = saved(24)
    S.active.entries[0].target = target
    expect.soft(forecast(S)).toBe(28) // the scalar field itself asks for the total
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
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBe(14)
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBeNull()
  })
  it('excludes a selected-side active dropset while keeping the ordinary opposite side', () => {
    const sideRow = (l, r, done = true) => ({ w: 60, r: l + r, done, sides: { L: row(60, l, done), R: row(60, r, done) } })
    const active = pair({ ...row(60, 8, false), type: 'dropset', drops: [{ w: 50, r: 6 }] }, row(60, 8, false))
    const S = state([entry([active])], [
      session(1, entry([sideRow(10, 14)])), session(2, entry([sideRow(12, 16)])),
    ])
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBeNull()
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBe(17)
  })
  it.each([
    { type: 'dropset', drops: [{ w: 50, r: 6 }] },
    { type: 'restpause', clusters: [{ r: 4, restSec: 15 }] },
    { type: 'restpause', cluster: true, clusters: [{ r: 4, restSec: 20 }] },
  ])('reads the ordinary limb of an aggregate marked $type', extra => {
    const hist = pair({ ...row(60, 12), ...extra }, row(60, 12))
    const target = { side: true, mode: 'reps' }
    const S = state([entry([pair(row(60, 8, false), row(60, 8, false))], { target })],
      [1, 2].map(d => session(d, entry([hist], { target }))))
    expect(hist.type).toBe(extra.type)
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBeNull()
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBe(14)
  })
  it('keeps skipped limb positions and compares the selected limb’s special-set prefix', () => {
    const next = pair(row(60, 8, false), row(60, 8, false))
    const burst = { ...row(60, 6), type: 'restpause', clusters: [{ r: 2 }] }
    const S = state([entry([pair(burst, row(60, 8, false)), next])], [1, 2].map(d =>
      session(d, entry([pair({ ...burst, cluster: true }, row(60, 10, false)), pair(row(60, 12), row(60, 14))]))))
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBeNull()
    expect(estimatedRepsForRow(S, 0, 1, 'R')).toBe(16)
    expect(estimatedRepsForRow(S, 0, 1, 'L')).toBeNull()
    S.active.entries[0].sets[0] = structuredClone(next) // no intensifier on either limb today
    expect(estimatedRepsForRow(S, 0, 1, 'R')).toBe(16)
  })
  it('does not use a warmup, a completed active row or zero external load', () => {
    const history = [1, 2].map(d => session(d, entry([row(60, 12)])))
    for (const active of [{ ...row(60, 8, false), phase: 'warmup' }, row(60, 8), row(0, 8, false)]) {
      expect(forecast(state([entry([active])], history))).toBeNull()
    }
  })
  it('rejects incompatible back-off and special-set configurations', () => {
    const current = entry([row(60, 8, false), row(60, 8, false)])
    const old = entry([row(60, 12), row(60, 12)], { target: { mode: 'reps', backoff: true } })
    const S = state([current], [1, 2].map(d => session(d, old)))
    expect(forecast(S)).toBeNull()
    S.workouts = [1, 2].map(d => session(d, entry([{ ...row(60, 12), type: 'dropset' }, row(60, 12), row(60, 12)])))
    expect(estimatedRepsForRow(S, 0, 1)).toBeNull()
  })
  it('does not combine histories from different known gyms', () => {
    const S = state([entry([row(60, 8, false)])], [1, 2].map(d => session(d, entry([row(60, 12)]), { gym: { id: 'other' } })))
    S.active.gym = { id: 'here' }
    expect(forecast(S)).toBeNull()
    S.workouts = S.workouts.map(w => ({ ...w, gym: { id: 'here' } }))
    expect(forecast(S)).toBe(14)
  })
  it('keeps known machine brands apart with Per gym off and preserves the opted-in gym view', () => {
    const gym = { id: 'g' }
    const saved = (d, r, brand) => buildCompletedWorkout(session(d, entry([row(60, r)]), { gym }),
      { end: now - d * day + 1000, brandFor: () => brand })
    const settings = { split: false, brands: {} }
    const S = state([entry([row(60, 8, false)])], [saved(1, 10, 'Alpha'), saved(2, 14, 'Beta')], { exGym: { '0861': settings } })
    S.active.gym = gym
    expect.soft(forecast(S)).toBeNull()
    settings.split = true
    expect(forecast(S)).toBe(14)
    settings.split = false
    S.workouts = [saved(1, 10, 'Alpha max'), saved(2, 14, '  ALPHA   Max ')]
    expect(forecast(S)).toBe(14)
    S.workouts = [saved(1, 10, 'Alpha'), saved(2, 12, ''), saved(3, 14, 'Beta')]
    expect(forecast(S)).toBeNull()
    settings.brands.g = 'Alpha'
    expect(forecast(S)).toBe(13) // 10 and 12; the known Beta is not comparable
  })
  it('uses only the identifiable first of a repeated routine exercise', () => {
    const slot = { id: '0861', sets: 1, reps: 8, weight: 60 }
    const routine = { id: 'r', prog: 'off', ex: [slot, slot] }
    const S = state([], [], { routines: [routine], startFrom: 'plan' })
    const build = () => buildCombinedEntries(S, ['r']).entries
    const saved = (d, counts) => {
      const entries = build()
      counts.forEach((r, i) => {
        if (r != null) Object.assign(entries[i].sets[0], { r, done: true })
      })
      return buildCompletedWorkout({ ...session(d), entries, routineIds: ['r'] }, { end: now - d * day + 1000 })
    }
    S.active.entries = [build()[0]]
    S.workouts = [1, 2].map(d => saved(d, [null, 18]))
    expect(S.workouts[0].entries.map(e => e.planned.first)).toEqual([false])
    expect.soft(forecast(S)).toBeNull()
    expect.soft(forecast({ ...S, routines: [] })).toBeNull()
    S.workouts = [1, 2].map(d => saved(d, [12]))
    expect(forecast(S)).toBe(14)
    S.active.routineIds = ['r']
    for (const [counts, expected] of [[[12], 14], [[12, 18], 14], [[null, 18], null]]) {
      S.workouts = [2, 1].map(d => saved(d, counts))
      S.active.entries = build()
      const before = structuredClone(S)
      expect.soft([forecast(S), estimatedRepsForRow(S, 1, 0)]).toEqual([expected, null])
      expect(S).toEqual(before)
    }
    expect(canReplayRepForecast(S, 0, 0, ['set'], 60)).toBe(true)
    expect(canReplayRepForecast(S, 0, 0, ['set'], 65)).toBe(false)
    expect(canReplayRepForecast(S, 1, 0, ['set'], 60)).toBe(false)
    S.active.entries[1].planned.first = true
    expect(canReplayRepForecast(S, 0, 0, ['set'], 60)).toBe(false)
    // Both twins are later when a different exercise leads. Finish can omit either twin.
    routine.ex = [{ ...slot, id: '0025' }, slot, slot]
    S.active.entries = [build()[1]]
    S.workouts = [1, 2].map(d => saved(d, [null, null, 18]))
    expect(forecast(S)).toBeNull()
  })
  it('recognizes a unique routine slot when combining routines changes the whole-session first marker', () => {
    const slot = { id: '0861', sets: 1, reps: 8, weight: 60 }
    const S = state([], [], { routines: ['a', 'b'].map(id => ({ id, prog: 'off', ex: [slot] })) })
    const build = ids => buildCombinedEntries(S, ids).entries
    for (const [current, past] of [[['a'], ['b', 'a']], [['b', 'a'], ['a']]]) {
      S.active = { ...S.active, routineIds: current, entries: build(current) }
      S.workouts = [1, 2].map(d => {
        const entries = build(past)
        for (const e of entries) Object.assign(e.sets[0], { r: e.rid === 'a' ? 12 : 18, done: true })
        return buildCompletedWorkout({ ...session(d), entries, routineIds: past }, { end: now - d * day + 1000 })
      })
      expect(estimatedRepsForRow(S, current.indexOf('a'), 0)).toBe(14)
    }
  })
  it('keeps original routine identity when gym filtering removes a labelled occurrence', () => {
    const id = '0861'
    const current = entry([row(60, 8, false)], { rid: 'A' })
    const history = [1, 2].map(d => ({ ...session(d, entry([row(60, 12)], { brand: 'Life Fitness' }), { routineIds: ['A', 'B'], gym: { id: 'g' } }),
      entries: [entry([row(60, 12)], { brand: 'Life Fitness' }), entry([row(60, 30)], { rid: 'B', brand: 'Other' })] }))
    const S = state([current], history, { activeEquipId: 'other', exGym: { [id]: { split: true, brands: { g: 'Life Fitness' } } } })
    S.active.gym = { id: 'g' }
    expect(forecast(S)).toBeNull()
    S.workouts = history.map(w => ({ ...w, entries: [{ ...w.entries[0], rid: 'A' }, w.entries[1]] }))
    expect(forecast(S)).toBe(14)
    S.workouts = S.workouts.map(w => ({ ...w, gym: { id: 'another' } }))
    expect(forecast(S)).toBe(14)
    S.exGym[id].split = false
    expect(forecast(S)).toBeNull()
  })
  it('uses the general curve for legacy custom exercises even with catalogue-like names', () => {
    const id = 'c-forecast-legacy'
    const custom = { id, n: 'leg press', eq: 'sled machine', bp: 'upper legs', tg: 'quads', sm: [] }
    const S = state([entry([row(65, 8, false)], { id })], [1, 2].map(d => session(d, entry([row(60, 15)], { id }))), { customEx: [custom] })
    registerCustom(S.customEx)
    try { expect(forecast(S)).toBe(14) } finally { registerCustom([]) }
  })
  it('ignores actual effort metadata', () => {
    const history = [1, 2].map(d => session(d, entry([{ ...row(60, 12), rir: d, rpe: 10 - d }])))
    expect(forecast(state([entry([row(60, 8, false)])], history))).toBe(14)
  })
  it('supports ordinary unweighted bodyweight repetitions', () => {
    const bw = sets => entry(sets, { id: '0652', target: { mode: 'reps', bodyweight: true } })
    expect(forecast(state([bw([row(0, 8, false)])], [1, 2].map(d => session(d, bw([row(0, 12)])))))).toBe(14)
  })
  it.each(['0017', '0841'])('requires a known current zero for a body-load forecast and replay (%s)', id => {
    const lift = sets => entry(sets, { id, planned: { policy: 'adp' } })
    const current = row(0, 8, false)
    const S = state([lift([current])], [1, 2].map(d =>
      session(d, lift([{ ...row(0, 12), adpZero: true }]), { bw: 80 })))
    S.active.bw = 80
    const replay = () => canReplayRepForecast(S, 0, 0, ['set'], 0)
    current.adpZero = true
    expect(forecast(S)).toBe(14)
    expect(replay()).toBe(true)
    delete current.adpZero
    current.adpZeroIntent = true
    expect(forecast(S)).toBe(14)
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
    expect(estimatedRepsForRow(S, 0, 0, 'L')).toBe(14)
    expect(estimatedRepsForRow(S, 0, 0, 'R')).toBeNull()
    expect(canReplayRepForecast(S, 0, 0, ['L', 'R'], 0)).toBe(false)
  })
  it('does not mix different pyramid prefixes but allows changes to later rows', () => {
    const pyramid = (sets, values) => entry(sets, { target: { mode: 'reps', pyramid: values } })
    const current = pyramid([row(60, 8, false), row(60, 8, false)], [12, 8])
    const old = pyramid([row(60, 12), row(60, 9)], [8, 12])
    const S = state([current], [1, 2].map(d => session(d, old)))
    expect(forecast(S)).toBeNull()
    old.target.pyramid = [12, 10]
    expect(forecast(S)).toBe(14)
    expect(estimatedRepsForRow(S, 0, 1)).toBeNull()
  })
  it('uses ordinary unweighted push-ups but not their unsupported added weight', () => {
    const pushup = sets => entry(sets, { id: '0259', target: { mode: 'reps', bodyweight: true } })
    const S = state([pushup([row(0, 8, false)])], [1, 2].map(d => session(d, pushup([row(0, 12)]))))
    expect(forecast(S)).toBe(14)
    S.active.entries[0].sets[0].w = 10
    S.workouts.forEach(w => { w.entries[0].sets[0].w = 10 })
    expect(forecast(S)).toBeNull()
  })
  it('supports added weight on an ordinary whole-body pull-up and excludes unknown weighted resistance', () => {
    const pullup = sets => entry(sets, { id: '0652', target: { mode: 'reps', bodyweight: true } })
    const S = state([pullup([row(15, 8, false)])], [1, 2].map(d => session(d, pullup([row(10, 12)]), { bw: 90 })))
    S.active.bw = 90
    const expected = forecast(S)
    expect(expected).toBe(12)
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
    expect(forecast(S)).toBe(11)
    S.bodyweight[0].ins = [S.bodyweight[0].ins[1]]
    expect(forecast(S)).toBeNull()
    S.active.bw = 90
    Object.assign(S.active.entries[0].sets[0], { w: 0, adpZero: true })
    S.workouts.forEach(w => { w.entries[0].sets[0].w = 0 })
    expect(forecast(S)).toBe(14)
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
      expect(forecast(S)).toBe(11)
    }
    S.bodyweight = [{ d: '2026-12-04', w: 90, t: new Date(2026, 11, 4, 14, 59, 59).getTime() }]
    expect(forecast(S)).toBe(11)
    S.bodyweight[0].t = new Date(2026, 11, 4, 15, 0, 1).getTime()
    expect(forecast(S)).toBeNull()
  })
  it('uses frozen ADP bodyweight and never guesses the time of a dated workout', () => {
    const assist = sets => entry(sets, { id: '0017', target: { mode: 'reps' } })
    const S = state([assist([row(25, 8, false)])], [1, 2].map(d =>
      session(d, assist([row(30, 12)]), { bw: 90, adpBw: { value: 90, unit: 'kg' } })))
    S.active.adpBw = { value: 90, unit: 'kg' }
    S.active.bw = 100
    expect(forecast(S)).toBe(11)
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
    expect(forecast(S)).toBe(11)
  })
  it('normalizes explicit dumbbell meanings without pooling ambiguous or other routine slots', () => {
    const bell = (sets, meaning, rid = 'heavy') => entry(sets, { id: '0294', rid, target: { mode: 'reps', dbLoad: meaning } })
    const S = state([bell([row(20, 8, false)], 'each')], [
      session(1, bell([row(40, 12)], 'total')), session(2, bell([row(20, 12)], 'each')),
      session(3, bell([row(20, 40)], 'as')), session(4, bell([row(20, 40)], 'each', 'light')),
    ])
    expect(forecast(S)).toBe(14)
    S.workouts[1].entries[0].noProg = true
    expect(forecast(S)).toBeNull()
  })
  it('uses net load for assistance and does not borrow future bodyweight', () => {
    const assist = sets => entry(sets, { id: '0017', target: { mode: 'reps' } })
    const S = state([assist([row(25, 8, false)])], [1, 2].map(d => session(d, assist([row(30, 12)]), { bw: 90 })))
    S.active.bw = 90
    expect(forecast(S)).toBe(11)
    delete S.active.bw
    S.bodyweight = [{ d: '2026-12-05', w: 90 }]
    expect(forecast(S)).toBeNull()
  })
  it('excludes unverified and ambiguous ADP observations but keeps legacy assistance zeros', () => {
    const assist = sets => entry(sets, { id: '0017', target: { mode: 'reps' } })
    const adp = sets => entry(sets, { id: '0017', target: { mode: 'reps' }, planned: { policy: 'adp' } })
    const S = state([assist([row(25, 8, false)])], [1, 2].map(d => session(d, assist([row(30, 12)]), { bw: 90 })))
    S.active.bw = 90
    expect(forecast(S)).toBe(11)
    S.workouts = [1, 2].map(d => session(d, assist([{ ...row(30, 12), adpUnverified: true }]), { bw: 90 }))
    expect(forecast(S)).toBeNull()
    Object.assign(S.active.entries[0].sets[0], { w: 0, adpZero: true })
    S.workouts = [1, 2].map(d => session(d, adp([row(0, 12)]), { bw: 90 }))
    expect(forecast(S)).toBeNull()
    S.workouts.forEach(w => { w.entries[0].sets[0].adpZeroIntent = true })
    expect(forecast(S)).toBeNull()
    S.workouts = [1, 2].map(d => session(d, adp([{ ...row(0, 12), adpZero: true }]), { bw: 90 }))
    expect(forecast(S)).toBe(14)
    S.workouts = [1, 2].map(d => session(d, assist([row(0, 12)]), { bw: 90 }))
    expect(forecast(S)).toBe(14)
  })
})
