import { describe, expect, it } from 'vitest'
import { strengthTrends, trendStatus } from './strength-trends.ts'
import { primaryGroupsOf } from './muscles.js'
import { convertStateUnit } from './units.js'
import { registerCustom } from './exercises.js'
import { editCompletedSession } from './session-edit.js'

const today = new Date(2024, 2, 31, 12)
const row = (w, r = 15, extra = {}) => ({ w, r, done: true, ...extra })
const entry = (sets, extra = {}) => ({ id: '0861', sets, ...extra })
const workout = (d, entries, extra = {}) => ({ id: d, d, entries, ...extra })
const log = weights => weights.map((w, i) => workout(`2024-03-0${i + 1}`, [entry([row(w)])]))
const groups = (workouts, months = 3, extra = {}) => strengthTrends({ workouts, ...extra }, months, today)
const lift = (...args) => groups(...args)[0]?.rows[0]

describe('strength trends from completed history', () => {
  it.each([[3, null], [4, 35], [5, 8.3333333333], [6, 8.3333333333]])('uses disjoint endpoint medians at %i sessions', (n, change) => {
    const weights = n === 4 ? [40, 60, 65, 70] : n === 5 ? [60, 60, 500, 65, 65] : [600, 60, 60, 65, 65, 1]
    const e = lift(log(weights.slice(0, n)).reverse())
    expect(e.points).toHaveLength(n)
    if (change === null) expect(e.change).toBeNull()
    else {
      expect(e.change).toBeCloseTo(change)
      expect(e.early.at(-1).at).toBeLessThan(e.recent[0].at)
    }
  })
  it('clamps to leap day, includes both calendar endpoints, and never includes tomorrow or active', () => {
    const dates = ['2023-03-01', '2024-02-28', '2024-02-29', '2024-03-31', '2024-04-01']
    const ws = dates.map(d => workout(d, [entry([row(60)])]))
    expect(lift(ws, 1).points).toHaveLength(2)
    expect(lift(ws, 0).points).toHaveLength(4)
    expect(lift(ws, 24, { active: ws[1] }).points).toHaveLength(3)
    expect(strengthTrends({ workouts: ['2023-02-27', '2023-02-28'].map(d => workout(d, [entry([row(60)])])) }, 1,
      new Date(2023, 2, 31))[0].rows[0].points).toHaveLength(1)
  })
  it('selects the first valid ordinary row and occurrence, ignoring effort, best sets and deloads', () => {
    const ws = log([60, 60, 65, 65])
    for (const w of ws) {
      w.entries[0].sets.unshift(row(500, 15, { warmup: true }), row(500, 15, { type: 'dropset' }),
        row(500, 15, { type: 'restpause', cluster: true }), row(500, 15, { mode: 'time' }),
        row(500, 15, { done: false }), row(500, 0), row(500, 15, { adpUnverified: true }))
      w.entries.unshift(entry([row(400)], { noProg: true }))
      w.entries[1].sets.push(row(900))
      Object.assign(w.entries[1].sets.at(-2), { failure: true, rir: 7 })
      w.entries.push(entry([row(300)]))
    }
    ws.push(workout('2024-03-10', [entry([row(1)])], { excludeFromProgression: true }))
    const before = structuredClone(ws)
    const e = lift(ws)
    expect(e.points).toHaveLength(4)
    expect(e.points[0].index).toBeCloseTo(91.9708, 3)
    expect(e.change).toBeCloseTo(8.3333)
    expect(ws).toEqual(before)
  })
  it('does not count a later matching pyramid set when the first valid set differs', () => {
    const ws = log([60, 60, 60, 60])
    for (const [i, w] of ws.entries()) {
      w.entries = [entry([row(60, 12, { done: i < 2 }), row(70, 8)], { target: { pyramid: [12, 8] } })]
    }
    const result = lift(ws)
    expect(result.points.map(p => new Date(p.at).getDate())).toEqual([3, 4])
    expect(result.change).toBeNull()
  })
  it('keeps straight sets preceded by rest-pause separate from straight-only sessions', () => {
    const ws = log([60, 60, 65, 65])
    for (const w of ws.slice(2)) w.entries[0].sets.unshift(row(50, 12, { type: 'restpause' }))
    const result = lift(ws)
    expect(result.points.map(p => new Date(p.at).getDate())).toEqual([3, 4])
    expect(result.change).toBeNull()
  })
  it('compares the pyramid through the first completed set, ignoring warmups and later sets', () => {
    const ws = log([60, 60, 65, 65])
    for (const w of ws) {
      const e = w.entries[0]
      e.sets.unshift(row(50, 12, { done: false }))
      e.target = { pyramid: [12, 15] }
    }
    for (const w of ws.slice(2)) {
      const e = w.entries[0]
      e.sets.unshift(row(20, 10, { phase: 'warmup' }))
      e.sets.push(row(70, 8))
      e.target.pyramid.push(8)
    }
    expect(lift(ws).change).toBeCloseTo(8.3333)
    for (const w of ws.slice(2)) w.entries[0].target.pyramid[0] = 10
    expect(lift(ws).points).toHaveLength(2)
  })
  it('counts the saved weight while a native edit draft holds a different weight', () => {
    const S = { workouts: log([50, 50, 55, 55]) }
    editCompletedSession(S, S.workouts[3].id).entries[0].sets[0].w = 90
    const result = strengthTrends(S, 3, today)[0].rows[0]
    expect(result.points).toHaveLength(4)
    expect(result.change).toBeCloseTo(10)
  })
  it('keeps the latest gym/brand and logging shape even when another machine has more history', () => {
    const ws = log([60, 60, 65, 65, 70])
    ws.forEach((w, i) => { w.gym = { id: i === 4 ? 'B' : 'A' }; w.entries[0].brand = 'Brand' })
    expect(lift(ws).points).toHaveLength(1)
    const split = { exGym: { '0861': { split: true } } }
    expect(lift(ws, 3, split).points).toHaveLength(5)
    ws[4].entries[0].brand = 'Other'
    expect(lift(ws, 3, split).change).toBeNull()
    ws[4].entries[0].sets[0].w = 0
    expect(lift(ws, 3, split).points).toHaveLength(0)
  })
  it('normalizes each/total in the stored unit; as-entered remains separate', () => {
    const ws = log([30, 30, 65, 65])
    ws.forEach((w, i) => Object.assign(w.entries[0], { id: '0294', target: { dbLoad: i < 2 ? 'each' : 'total' } }))
    expect(lift(ws).change).toBeCloseTo(8.3333)
    expect(strengthTrends(convertStateUnit({ workouts: ws, unit: 'kg', exUnit: { '0294': { unit: 'lb' } } }, 'lb'), 3, today)[0].rows[0].change).toBeCloseTo(8.3333, 1)
    delete ws[3].entries[0].target
    expect(lift(ws).points).toHaveLength(1)
  })
  it('averages independent limb estimates and skips incomplete pairs', () => {
    const ws = log([60, 60, 60, 60])
    for (const [i, w] of ws.entries()) w.entries[0].sets = [row(500, 15, { sides: { L: row(90), R: row(50, 0) } }),
      { sides: { L: row(60, i < 2 ? 15 : 17), R: row(30, 15) } }]
    const e = lift(ws)
    expect(e.points[0].index).toBeCloseTo(91.9708 * .75, 3)
    expect(e.change).toBeGreaterThan(0)
    ws.push(workout('2024-03-10', [entry([row(60)])]))
    expect(lift(ws).points).toHaveLength(1)
  })
  it('selects the earliest comparable occurrence rather than a different slot in the same session', () => {
    const ws = log([60, 60, 65, 65])
    ws.forEach(w => { w.entries[0].rid = 'A' })
    ws[0].entries.unshift(entry([row(200)], { rid: 'B' }))
    ws[1].entries.unshift(entry([row(100)], { rid: 'A', noProg: true }))
    ws[2].entries.push(entry([row(200)], { rid: 'A' }))
    expect(lift(ws).change).toBeCloseTo(8.3333)
    ws[3].entries[0].sets[0].bands = ['red']
    expect(lift(ws).points).toHaveLength(0)
  })
  it('keeps a deleted snapshot’s primary assignments without guessing at lost equipment', () => {
    const gone = entry([row(60)], { id: 'gone', muscleSnapshot: { n: 'Custom press', primaries: ['chest'], secondaries: ['triceps'] } })
    const result = groups([workout('2024-03-01', [gone])])
    expect(result.map(g => g.muscle)).toEqual(['chest'])
    expect(result[0].rows[0]).toMatchObject({ name: 'Custom press', change: null, points: [] })
  })
  it.each([['0652', 0, 90], ['0017', 30, 60], ['0017', 0, 90], ['0841', 10, 100]])(
    '%s uses contemporaneous body mass with logged resistance %i', (id, weight, load) => {
      const w = workout('2024-03-31', [entry([row(weight)], { id })])
      const point = extra => lift([w], 3, extra).points[0]
      expect(point({ bodyweight: [{ d: '2024-03-01', w: 90 }] }).index).toBeCloseTo(91.9708 * load / 60, 3)
      for (const d of ['2024-02-29', '2024-03-31', '2024-04-01']) expect(point({ bodyweight: [{ d, w: 90 }] })).toBeUndefined()
      w.bw = 90
      expect(point({})).toBeDefined()
      w.adpBw = null
      expect(point({})).toBeUndefined()
    })
  it.each([['0259', row(0)], ['0861', row(0)], ['0861', row(60, 100)], ['0017', row(-1)],
    ['0017', row(95)], ['0861', row(60, 15, { bands: ['red'] })]])('omits unsupported load or capacity for %s', (id, value) => {
    expect(lift([workout('2024-03-01', [entry([value], { id })], { bw: 90 })]).points).toEqual([])
  })
  it('weights distinct valid primary exercises equally and keeps incomplete and unassigned rows', () => {
    const custom = [1, 2, 3].map(i => ({ id: `cx${i}`, n: `Lift ${i}`, eq: 'barbell', primaries: ['pectorals', 'abs'], secondaries: ['triceps'] }))
    registerCustom(custom)
    try {
      const ws = log([100, 100, 108, 108])
      ws.forEach((w, i) => { w.entries = custom.slice(0, i === 0 ? 3 : 2).map((ex, j) =>
        entry([row(j === 1 && i >= 2 ? 104 : w.entries[0].sets[0].w)], { id: ex.id })) })
      ws[0].entries.push(entry([row(10)], { id: 'gone', muscleSnapshot: { n: 'Lost', bp: 'back', muscleWeights: { lats: 1 } } }))
      const result = groups(ws)
      expect(result.map(g => g.muscle)).toEqual(['chest', 'abs', ''])
      expect(result[0].valid).toBe(2)
      expect(result[0].rows).toHaveLength(3)
      expect(result[0].change).toBeCloseTo(6)
      expect(result[2].rows[0]).toMatchObject({ name: 'Lost', change: null })
      expect(primaryGroupsOf({ muscleSnapshot: { primaries: ['upper back', 'shoulders'] } })).toEqual(['front-delts', 'side-delts', 'rear-delts', 'lats', 'upper-back'])
      expect(primaryGroupsOf({ tg: 'triceps', secondaries: ['triceps'] })).toEqual([])
    } finally { registerCustom([]) }
  })
  it.each([[-2, 'Falling'], [-1.99, 'Stable'], [1.99, 'Stable'], [2, 'Rising']])('classifies %f before rounding', (change, status) => {
    expect(trendStatus(change)).toBe(status)
  })
  it.each([[98, 'Falling'], [102, 'Rising'], [101.99, 'Stable']])('classifies actual endpoint loads at %i', (loadKg, status) => {
    expect(trendStatus(lift(log([100, 100, loadKg, loadKg])).change)).toBe(status)
  })
})
