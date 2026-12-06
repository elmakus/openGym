import { describe, expect, it, vi } from 'vitest'
import { strengthTrends, trendStatus } from './strength-trends.ts'
import { primaryGroupsOf } from './muscles.js'
import { convertStateUnit } from './units.js'
import { registerCustom } from './exercises.js'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'
import { buildCombinedEntries } from './session-merge.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { parseWorkoutCSV } from './import-csv.js'
import { stampChange, stampRoutines } from './sync-merge.js'
import { brandAt } from './gym-split.js'
import { syncSideAggregate } from './workout-model.js'
import { pauseWorkout, resumeWorkout } from './workout-pause.js'
import { patchSetIn } from './watch-sync.js'
import { retimeWorkout, setWorkoutDuration } from './workout-date.js'
import { addWeighIn } from './weigh-ins.js'

const today = new Date(2024, 2, 31, 12)
const row = (w, r = 15, extra = {}) => ({ w, r, done: true, ...extra })
const entry = (sets, extra = {}) => ({ id: '0861', sets, ...extra })
const workout = (d, entries, extra = {}) => ({ id: d, d, entries, ...extra })
const log = weights => weights.map((w, i) => workout(`2024-03-0${i + 1}`, [entry([row(w)])]))
const groups = (workouts, months = 3, extra = {}) => strengthTrends({ workouts, ...extra }, months, today)
const lift = (...args) => groups(...args)[0]?.rows[0]
const day = '2024-03-04'
const at = time => +new Date(`${day}T${time}:00`)
const weighIns = { bodyweight: [{ d: day, ins: [{ id: 'a', at: '09:00', w: 80 }, { id: 'b', at: '10:20', w: 90 }] }] }

function finishRoutine(S, ids, day, weights, reps) {
  const { entries, routineIds } = buildCombinedEntries(S, ids)
  weights.forEach((weight, j) => {
    if (weight != null) Object.assign(entries[j].sets[0], row(weight, reps))
  })
  return buildCompletedWorkout(workout(`2024-03-0${day}`, entries, { routineIds }), { end: +today })
}

function loggedSlots(slots, days, reps) {
  const routine = { id: 'two-slots', prog: 'off', ex: slots }
  const S = { unit: 'kg', routines: [routine], workouts: [] }
  for (const [i, weights] of days.entries()) S.workouts.push(finishRoutine(S, [routine.id], i + 1, weights, reps))
  return S.workouts
}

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
  it.each([
    ['0739', 12.495428], ['1463', 12.495428], ['1464', 12.495428],
    ['1425', 16.045857], ['1391', 16.045857], ['0861', 16.045857],
  ])('uses the shared curve for bilateral sled leg press camera views (%s)', (id, expected) => {
    const ws = [10, 10, 15, 15].map((r, i) => {
      const set = id === '1425' ? syncSideAggregate({ sides: { L: row(60, r), R: row(60, r) } }) : row(60, r)
      return workout(`2024-03-0${i + 1}`, [entry([set], { id })])
    })
    const result = lift(ws)
    expect(result.points).toHaveLength(4)
    expect(result.change).toBeCloseTo(expected, 5)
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
  it('uses the saved workout day on both sides of a month while ordering by the workout clock', () => {
    const saved = ['2026-02-27', '2026-02-28', '2026-03-31'].map(d => {
      const start = +new Date(`${d}T23:45:00`)
      const active = workout(d, [entry([row(60)])], { start })
      pauseWorkout(active, start + 5 * 60000)
      resumeWorkout(active, start + 35 * 60000)
      return buildCompletedWorkout(active, { end: start + 45 * 60000 })
    })
    const earlier = workout('2026-03-01', [entry([row(65)])], { start: +new Date('2026-03-01T00:05:00') })
    const points = strengthTrends({ workouts: [...saved, earlier] }, 1, new Date(2026, 2, 31))[0].rows[0].points
    expect(points.map(p => p.at)).toEqual([earlier.start, saved[1].start, saved[2].start])
    expect(points.map(p => p.d)).toEqual(['2026-03-01', '2026-02-28', '2026-03-31'])
  })
  it('falls back to a recorded start for an invalid or missing day, and omits undatable history', () => {
    const ws = [undefined, 'bad', '2024-02-30'].map((d, i) =>
      workout(d, [entry([row(60)])], { start: +new Date(2024, 2, i + 1, 0, 5) }))
    ws[2].start = String(ws[2].start)
    ws.push(workout('2024-02-30', [entry([row(100)])]))
    const { points } = lift(ws, 0)
    expect(points.map(p => p.d)).toEqual(['2024-03-01', '2024-03-02', '2024-03-03'])
    expect(points.map(p => p.at)).toEqual(ws.slice(0, 3).map(w => Number(w.start)))
  })
  it('selects the first valid ordinary row, ignoring effort, best sets and deloads', () => {
    const ws = log([60, 60, 65, 65])
    for (const w of ws) {
      w.entries[0].sets.unshift(row(500, 15, { warmup: true }), row(500, 15, { type: 'dropset' }),
        row(500, 15, { type: 'restpause', cluster: true }), row(500, 15, { mode: 'time' }),
        row(500, 15, { done: false }), row(500, 0), row(500, 15, { adpUnverified: true }))
      w.entries[0].sets.push(row(900))
      Object.assign(w.entries[0].sets.at(-2), { failure: true, rir: 7 })
    }
    ws.push(workout('2024-03-09', [entry([row(400)], { noProg: true })]))
    ws.push(workout('2024-03-10', [entry([row(1)])], { excludeFromProgression: true }))
    const before = structuredClone(ws)
    const e = lift(ws)
    expect(e.points).toHaveLength(4)
    expect(e.points[0].index).toBeCloseTo(91.9708, 3)
    expect(e.change).toBeCloseTo(8.3333)
    expect(ws).toEqual(before)
  })
  it.each([
    ['unfinished straight', row(10, 0, { done: false })],
    ['invalid straight', row(0)],
    ['unfinished rest-pause', row(50, 12, { type: 'restpause', done: false })],
  ])('ignores a preceding %s row when comparing ordinary sessions', (_, skipped) => {
    const ws = log([60, 60, 65, 65])
    for (const w of ws.slice(0, 2)) w.entries[0].sets.unshift(skipped)
    const result = lift(ws.map(w => buildCompletedWorkout(w, { end: +today })))
    expect(result.points).toHaveLength(4)
    expect(result.change).toBeCloseTo(8.3333)
  })
  it('counts the saved weight while a native edit draft holds a different weight', () => {
    const S = { workouts: log([50, 50, 55, 55]) }
    editCompletedSession(S, S.workouts[3].id).entries[0].sets[0].w = 90
    const result = strengthTrends(S, 3, today)[0].rows[0]
    expect(result.points).toHaveLength(4)
    expect(result.change).toBeCloseTo(10)
  })
  it('ignores unperformed, warm-up, non-rep, special-only and excluded workouts', () => {
    const ws = log([60, 60, 65, 65])
    for (const last of [entry([row(70, 15, { done: false })]), entry([row(70, 15, { phase: 'warmup' })]),
      entry([{ sec: 10, done: true }]), entry([row(70, 15, { mode: 'cardio' })]), entry([row(70, 15, { mode: 'distance' })]),
      entry([row(70, 15, { type: 'dropset' })]), entry([row(70)], { noProg: true })]) {
      const saved = buildCompletedWorkout(workout('2024-03-05', [last]), { end: +today })
      expect(lift([...ws, saved]).points).toEqual(lift(ws).points)
    }
  })
  it('normalizes tagged totals to per-hand weight in the stored unit', () => {
    const ws = log([30, 30, 65, 65])
    ws.forEach((w, i) => Object.assign(w.entries[0], { id: '0294', target: { dbLoad: i < 2 ? 'each' : 'total' } }))
    expect(lift(ws).change).toBeCloseTo(8.3333)
    expect(strengthTrends(convertStateUnit({ workouts: ws, unit: 'kg', exUnit: { '0294': { unit: 'lb' } } }, 'lb'), 3, today)[0].rows[0].change).toBeCloseTo(8.3333, 1)
  })
  it('continues per-hand hammer curls across gyms, brands and successive plans', () => {
    const id = '0313', slot = { id, sets: 1, reps: 15 }
    const routines = [{ id: 'A', prog: 'off', ex: [slot] }, { id: 'B', prog: 'off', ex: [{ ...slot, dbLoad: 'each' }] }]
    const S = { routines, unit: 'kg', workouts: [], exGym: { [id]: { split: true, brands: { N: 'Alpha', S: 'Beta' } } } }
    for (const [i, w] of log([12, 12, 13, 13]).entries()) {
      S.activeEquipId = i < 2 ? 'N' : 'S'
      const { entries, routineIds } = buildCombinedEntries(S, [i < 2 ? 'A' : 'B'])
      Object.assign(entries[0].sets[0], w.entries[0].sets[0])
      const start = +new Date(`${w.d}T10:00:00`)
      S.workouts.push(buildCompletedWorkout({ ...w, start, entries, routineIds, gym: { id: S.activeEquipId } },
        { end: start + 3600000, brandFor: exId => brandAt(S, exId, S.activeEquipId) }))
    }
    const ws = S.workouts
    expect(ws.map(w => [w.entries[0].rid, w.entries[0].target.dbLoad, w.gym.id, w.entries[0].brand])).toEqual([
      ['A', undefined, 'N', 'Alpha'], ['A', undefined, 'N', 'Alpha'], ['B', 'each', 'S', 'Beta'], ['B', 'each', 'S', 'Beta'],
    ])
    for (const split of [false, true]) {
      const [biceps] = groups(ws, 3, { exGym: { [id]: { split } } })
      expect(biceps).toMatchObject({ muscle: 'biceps', valid: 1, change: null })
      const [e] = biceps.rows
      expect(e.points.map(p => p.d)).toEqual(ws.map(w => w.d))
      expect(e.points[0].index).toBeCloseTo(91.9708 * 12 / 60, 3)
      expect(e.change).toBeCloseTo(8.3333)
    }
  })
  it('averages independent limb estimates and skips incomplete pairs', () => {
    const id = '0313'
    const ws = [15, 15, 17, 17].map((reps, i) => workout(`2024-03-0${i + 1}`, [entry([
      syncSideAggregate({ sides: { L: row(16), R: row(16, 0) } }),
      syncSideAggregate({ sides: { L: row(12, reps), R: row(10, 15) } }),
    ], { id, target: { side: true, dbLoad: 'each' } })]))
    const e = lift(ws)
    expect(e.points[0].index).toBeCloseTo(16.8613, 4)
    expect(e.change).toBeCloseTo(3.69891, 4)
    ws.push(workout('2024-03-10', [entry([row(12)], { id, target: { dbLoad: 'each' } })]))
    expect(lift(ws).points.map(p => p.d)).toEqual(['2024-03-10'])
  })
  it('cannot estimate both limbs from imported one-leg totals or a scalar logging choice', () => {
    const head = 'date,exercise,exercise_id,set,set_type,side,weight,unit,reps'
    const history = sides => parseWorkoutCSV([head, ...[10, 10, 15, 15].flatMap((r, i) => sides.map(side =>
      `2024-03-0${i + 1},One leg press,1425,1,normal,${side},60,kg,${r}`))].join('\n')).workouts
    const scalar = history([''])
    expect(scalar.map(w => w.entries[0].sets[0].r)).toEqual([10, 10, 15, 15])
    expect(lift(scalar)).toMatchObject({ points: [], change: null })
    const saved = scalar.map(w => buildCompletedWorkout({ ...w, entries: w.entries.map(e =>
      ({ ...e, target: { id: e.id, side: false } })) }, { end: +today }))
    expect(lift(saved)).toMatchObject({ points: [], change: null })
    expect(lift(history(['L']))).toMatchObject({ points: [], change: null })
    expect(lift(history(['L', 'R'])).change).toBeCloseTo(16.045857, 5)
  })
  it('keeps weighted pull-ups separate from the same exercise performed unweighted', () => {
    const ws = log([0, 0, 10, 10]).map(w => workout(w.d, [entry(w.entries[0].sets, { id: '0652' })], { bw: 90 }))
    expect(lift(ws).points.map(p => p.d)).toEqual(ws.slice(2).map(w => w.d))
    expect(lift(ws)).toMatchObject({ change: null, reasons: ['incomparable'] })
  })
  it('counts a drawing alias and its exercise once per session and once per muscle', () => {
    const slots = ['1066', '3359'].map(id => ({ id, sets: 1, weight: 40, reps: 15 }))
    const ws = loggedSlots(slots, [[40, 70], [40, 70], [44, 70], [44, 70]], 15)
    const before = structuredClone(ws)
    const chest = groups(ws).find(g => g.muscle === 'chest')
    expect(chest.rows.map(e => e.id)).toEqual(['3359'])
    expect(chest.rows[0].points).toHaveLength(4)
    expect(chest.rows[0].change).toBeCloseTo(10)
    expect(chest.valid).toBe(1)
    expect(chest.change).toBeNull()
    expect(ws).toEqual(before)
  })
  it('keeps a unique routine slot across combined workout order and omits the excluded routine', () => {
    const slot = { id: '0861', sets: 1, reps: 15, weight: 60 }
    const S = { routines: [{ id: 'A', excludeFromProgression: true, ex: [{ ...slot, id: '0025' }] },
      { id: 'B', prog: 'off', ex: [slot] }], workouts: [] }
    const ws = [1, 2, 3, 4].map(d => d < 3
      ? finishRoutine(S, ['B'], d, [60], 15) : finishRoutine(S, ['A', 'B'], d, [10, 65], 15))
    expect(ws.map(w => w.entries.at(-1).planned.first)).toEqual([true, true, false, false])
    expect(ws[2].entries[0].noProg).toBe(true)
    const rows = groups(ws).flatMap(g => g.rows)
    expect(rows.some(e => e.id === '0025')).toBe(false)
    const cable = rows.find(e => e.id === slot.id)
    expect(cable.points).toHaveLength(4)
    expect(cable.change).toBeCloseTo(8.3333)
  })
  it('keeps normal edits to a unique non-leading slot', () => {
    const lead = { id: '0025', sets: 1, reps: 10 }
    const slot = { id: '0861', sets: 2, reps: 15, weight: 60 }
    const edited = { ...slot, sets: 1, reps: 10, weight: 90 }
    const before = { id: 'C', prog: 'off', ex: [lead, slot] }, after = { ...before, ex: [lead, edited] }
    const ws = [1, 2, 3, 4].map(d => finishRoutine({ routines: [d < 3 ? before : after], workouts: [] },
      ['C'], d, [null, d < 3 ? 60 : 65], 15))
    expect(lift(ws, 3, { routines: [after] }).change).toBeCloseTo(8.3333)
  })
  it('keeps a unique exercise when a routine edit moves it off the first position', () => {
    const slot = { id: '0861', sets: 2, reps: 15, weight: 60 }
    const before = { id: 'C', prog: 'off', ex: [slot] }
    const after = { ...before, ex: [{ ...slot, id: '0025' }, { ...slot, reps: 10, weight: 65 }] }
    const routines = stampRoutines([before], [after], +new Date('2024-03-02T18:00:00'))
    const ws = [1, 2, 3, 4].map(d => d < 3 ? finishRoutine({ routines: [before] }, ['C'], d, [60], 15)
      : finishRoutine({ routines }, ['C'], d, [null, 65], 15))
    expect(lift(ws, 3, { routines }).change).toBeCloseTo(8.3333)
    expect(lift(ws).change).toBeCloseTo(8.3333)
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
  it('explains four assisted workouts without contemporaneous body weight', () => {
    const ws = log([20, 20, 20, 20]).map(w => buildCompletedWorkout({
      ...w, entries: [entry([row(20)], { id: '0017' })],
    }, { end: +today }))
    const result = lift(ws, 3, { bodyweight: [{ d: '2024-01-01', w: 80 }, { d: '2024-03-05', w: 85 }] })
    expect(result).toMatchObject({ points: [], change: null, reasons: ['missingBodyweight'] })
    const incomplete = syncSideAggregate({ sides: { L: row(20), R: row(20, 15, { done: false }) } })
    expect(lift([workout(day, [entry([incomplete], { id: '0017' })])]).reasons).toEqual(['incomparable'])
    const known = ws.map((w, i) => workout(`2024-03-0${i + 5}`, w.entries, { bw: 80, routineId: 'next-plan' }))
    expect(lift([...ws, known[0]]).reasons).toEqual(['missingBodyweight'])
    expect(lift([...ws, ...known])).toMatchObject({ change: 0, reasons: [] })
  })
  it.each([['0259', row(0)], ['0861', row(0)], ['0861', row(60, 100)], ['0017', row(-1)],
    ['0017', row(90)], ['0017', row(95)], ['0861', row(60, 15, { bands: ['red'] })],
    ['0861', { sides: { L: row(60), R: row(60, 15, { bands: ['red'] }) } }],
    ['0861', row(60), { bands: ['red'] }]])('omits unsupported load or capacity for %s', (id, value, target) => {
    expect(lift([workout('2024-03-01', [entry([value], { id, target })], { bw: 90 })]))
      .toMatchObject({ points: [], reasons: ['incomparable'] })
  })
  it('requires captured ADP load and explicit zero assistance', () => {
    const id = '0017', plans = [{ id: 'A', prog: 'adp', ex: [{ id, sets: 1, reps: 15, weight: 20 }] }]
    const ws = [{ w: 0, r: 15 }, { r: 15 }, { w: 0, r: 15, zeroEntered: true }].map((fields, i) => {
      const S = { routines: plans, workouts: [], unit: 'kg' }
      const { entries, routineIds } = buildCombinedEntries(S, ['A'])
      S.active = workout(`2024-03-0${i + 1}`, entries, { routineIds, adpBw: { value: 90, unit: 'kg' } })
      patchSetIn(S, { wid: S.active.id, exId: id, entryIdx: 0, setIdx: 0 }, { ...fields, done: true, unit: 'kg' })
      return buildCompletedWorkout(S.active, { end: +today })
    })
    expect(ws[0].entries[0].sets[0]).not.toHaveProperty('adpZero')
    expect(ws[1].entries[0].sets[0].adpUnverified).toBe(true)
    expect(ws[2].entries[0].sets[0].adpZero).toBe(true)
    const { points } = lift(ws)
    expect(points.map(p => p.d)).toEqual([ws[2].d])
    expect(points[0].index).toBeCloseTo(91.9708 * 90 / 60, 3)
  })
  it('bounds historical body mass by the real tick before a pause, without moving the session', () => {
    const active = workout(day, [entry([row(20, 15, { done: false })], { id: '0017' })], { start: at('10:00') })
    patchSetIn({ unit: 'kg', active }, { wid: active.id, exId: '0017', entryIdx: 0, setIdx: 0 },
      { done: true, w: 20, r: 15, unit: 'kg', at: at('10:05') })
    pauseWorkout(active, at('10:10'))
    resumeWorkout(active, at('10:40'))
    const saved = buildCompletedWorkout(active, { end: at('10:50') })
    const before = structuredClone(saved)
    expect(saved.start).toBe(at('10:30'))
    expect(saved.pausedMs).toBeUndefined()
    const [point] = lift([saved], 3, weighIns).points
    expect(point.index).toBeCloseTo(91.97080292, 7) // 80 kg at 09:00, less 20 kg help
    expect(point.at).toBe(saved.start)
    expect(saved).toEqual(before)
    const original = { workouts: [saved] }
    const edited = { workouts: setWorkoutDuration(original.workouts, saved, 25, at('12:00')) }
    stampChange(original, edited, at('12:00'))
    expect(edited.workouts[0]._f).toEqual({ end: at('12:00') })
    expect(lift(edited.workouts, 3, weighIns).points).toEqual([point])
  })
  it('uses the latest pre-workout reading, including exactly 30 elapsed days', () => {
    const w = workout(day, [entry([row(60)], { id: '0017' })], { start: at('10:00') })
    const S = { bwDaily: 'avg' }
    const weigh = (d, time, kg) => addWeighIn(S, { d, at: time, w: kg })
    const index = () => lift([w], 3, S).points[0]?.index
    weigh('2024-02-03', '09:59', 78)
    weigh(day, '10:01', 95)
    expect(index()).toBeUndefined()
    weigh('2024-02-03', '10:00', 80)
    expect(index()).toBeCloseTo(91.9708 * 20 / 60, 3)
    weigh(day, '08:00', 88)
    weigh(day, '10:00', 91)
    expect(index()).toBeCloseTo(91.9708 * 31 / 60, 3)
  })
  it('keeps real pause ticks after a note edit', () => {
    const active = workout(day, [entry([row(20, 15, { at: at('10:05') })], { id: '0017' })], { start: at('10:00') })
    pauseWorkout(active, at('10:10'))
    resumeWorkout(active, at('10:40'))
    const saved = buildCompletedWorkout(active, { end: at('10:50') })
    const state = { workouts: [saved] }
    editCompletedSession(state, saved).note = 'Corrected note'
    const edited = saveWorkoutEdit(state, at('12:00'))
    expect(edited.note).toBe('Corrected note')
    expect(lift([edited], 0, weighIns).points[0].index).toBeCloseTo(91.97080292, 7)
  })
  it.each([
    ['limb tick', at('10:45'), row(10, 8, { at: at('10:05') }), row(10, 8, { at: at('10:45') })],
    ['legacy row tick', at('10:05'), row(10), row(10, 8, { done: false, at: at('08:00') })],
    ['row tick with no positive limb time', at('10:05'), row(10, 8, { at: 0 }), row(10, 8, { done: false })],
  ])('uses the completed %s of another exercise, ignoring unchecked timestamps', (_, stamp, L, R) => {
    const pair = syncSideAggregate({ at: stamp, sides: { L, R } })
    const other = entry([pair, row(10, 8, { done: false, at: at('08:00') })], { noProg: true })
    const pull = entry([row(20, 15, { at: at('10:45') })], { id: '0017' })
    const w = workout(day, [pull, other], { start: at('10:30') })
    expect(lift([w], 3, weighIns).points[0].index).toBeCloseTo(91.97080292, 7)
    expect(lift([{ ...w, bw: 85, adpBw: null }], 3, weighIns).points).toEqual([])
  })
  it('does not use an old tick to fetch body mass after the workout date was corrected', () => {
    const saved = workout(day, [entry([row(20, 15, { at: at('10:05') })], { id: '0017' })], { start: at('10:00') })
    const moved = retimeWorkout(saved, '2024-05-04', '10:00')
    const result = strengthTrends({ workouts: [moved], ...weighIns }, 3, new Date(2024, 4, 5))
    expect(result[0].rows[0].points).toEqual([]) // The only weigh-ins are now over 30 days old.
  })
  it.each([90, null])('reads the prior mass (%s) at most once across exercises and limbs', mass => {
    const pair = syncSideAggregate({ sides: { L: row(10), R: row(20) } })
    const w = workout(day, [entry([pair], { id: '0017' }), entry([row(0)], { id: '0652' })])
    const bodyweight = [{ d: mass ? '2024-03-03' : '2024-03-05', w: 90 }]
    const scans = vi.spyOn(bodyweight, Symbol.iterator)
    expect(groups([w], 0, { bodyweight })).toEqual(groups([{ ...w, adpBw: mass }], 0))
    expect(scans.mock.calls.length).toBeLessThanOrEqual(1)
  })
  it('bounds weigh-in work across sessions and keeps the first reading at a tied time', () => {
    const workouts = log([20, 20, 20, 20])
    for (const w of workouts) w.entries[0].id = '0017'
    const distantDay = vi.fn(() => '2019-01-01')
    const bodyweight = [{ get d() { return distantDay() }, w: 70 }, { d: '2024-04-01', w: 100 },
      { d: '2024-02-29', w: 80 }, { d: '2024-02-29', w: 90 }]
    expect(groups(workouts, 0, { bodyweight })).toEqual(groups(workouts.map(w => ({ ...w, bw: 80 })), 0))
    expect(distantDay.mock.calls.length).toBeLessThanOrEqual(1)
  })
  it('weights distinct valid primary exercises equally and keeps incomplete and unassigned rows', () => {
    const custom = [1, 2, 3].map(i => ({ id: `cx${i}`, n: `Lift ${i}`, eq: 'barbell', primaries: ['pectorals', 'abs'], secondaries: ['triceps'] }))
    registerCustom([...custom, { id: 'other', n: 'Other lift', secondaries: ['lats'] }])
    try {
      const ws = log([100, 100, 108, 108, 108])
      ws.forEach((w, i) => {
        w.entries[0].id = 'cx1'
        if (i < 4) w.entries.push(entry([row(i < 2 ? 100 : 104)], { id: 'cx2' }))
      })
      ws[0].entries.push(entry([row(100)], { id: 'cx3' }), entry([row(10)], { id: 'other' }), entry([row(10)], { id: 'gone' }))
      const result = groups(ws)
      expect(result.map(g => g.muscle)).toEqual(['chest', 'abs', ''])
      for (const group of result.slice(0, 2)) {
        expect(group.valid).toBe(2)
        expect(group.rows.map(e => e.points.length)).toEqual([5, 4, 1])
        expect(group.change).toBeCloseTo(6)
      }
      expect(result[2].rows.map(e => e.id)).toEqual(['other'])
      expect(result[2].rows[0]).toMatchObject({ points: [], change: null })
      expect(primaryGroupsOf({ muscleSnapshot: { primaries: ['upper back', 'shoulders'] } })).toEqual(['front-delts', 'side-delts', 'rear-delts', 'lats', 'upper-back'])
      expect(primaryGroupsOf({ tg: 'triceps', secondaries: ['triceps'] })).toEqual([])
    } finally { registerCustom([]) }
  })
  it.each([[-2, 'Falling'], [-1.99, 'Stable'], [1.99, 'Stable'], [2, 'Rising']])('classifies %f before rounding', (change, status) => {
    expect(trendStatus(change)).toBe(status)
  })
  it.each([[98, 'Falling'], [102, 'Rising'], [101.99, 'Stable'], [98.01, 'Stable']])('classifies actual endpoint loads at %s', (loadKg, status) => {
    expect(trendStatus(lift(log([100, 100, loadKg, loadKg])).change)).toBe(status)
  })
  it.each([
    [[49, 51, 48, 50], 15, 'Falling'],
    [[105, 107.5, 106.25, 110.5], 7, 'Rising'],
  ])('classifies unequal endpoint medians %j at the inclusive threshold', (weights, reps, status) => {
    const ws = log(weights)
    ws.forEach(w => { w.entries[0].sets[0].r = reps })
    expect(trendStatus(lift(ws).change)).toBe(status)
  })
  it.each([[75.1, 'Rising'], [74.9, 'Falling']])('classifies the assisted boundary at 75 → %s kg with 70 kg help', (recent, status) => {
    const ws = [75, 75, recent, recent].map((bw, i) => workout(`2024-03-0${i + 1}`,
      ['0015', '0017'].map(id => entry([row(70, 10)], { id })), { bw }))
    const group = groups(ws).find(g => g.valid === 2)
    expect(group.rows.map(e => trendStatus(e.change))).toEqual([status, status])
    expect(trendStatus(group.change)).toBe(status)
  })
})
