import { describe, expect, it, vi } from 'vitest'
import { strengthTrends, trendStatus } from './strength-trends.ts'
import { exerciseMuscleSnapshot, primaryGroupsOf } from './muscles.js'
import { convertStateUnit } from './units.js'
import { registerCustom } from './exercises.js'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'
import { buildCombinedEntries } from './session-merge.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { parseWorkoutCSV } from './import-csv.js'
import { buildLoggedWorkout } from './log-workout.js'
import { stampChange, stampCustomEx, stampEdits, stampRoutines } from './sync-merge.js'
import { brandAt, isGymSplit, withExGym } from './gym-split.js'
import { withMeaning } from './dumbbells.js'
import { setBandsOf, toggleSetBand, usesBands, withBandEx } from './bands.js'
import { addDrop, deferActiveAdpEntry, ensureSetIds, syncSideAggregate } from './workout-model.js'
import { pauseWorkout, resumeWorkout } from './workout-pause.js'
import { patchSetIn } from './watch-sync.js'
import { legacySyncKey, moveWorkout, retimeWorkout, setWorkoutDuration } from './workout-date.js'
import { addWeighIn } from './weigh-ins.js'
import { bodyweightForAdp } from './bw-load.js'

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
  it('keeps the pyramid position of an unchecked drop set before a completed Max set', () => {
    const slot = { id: '0861', sets: 2, reps: 12, weight: 50, pyramid: [12, 'max'] }
    const S = { routines: [{ id: 'P', ex: [slot], prog: 'off' }], workouts: [] }
    const save = (i, max, drop) => {
      const { entries, routineIds } = buildCombinedEntries(S, ['P'])
      const sets = entries[0].sets
      if (drop) sets[0] = addDrop(sets[0], { w: 40, r: 8 })
      expect(sets[1].max).toBe(true)
      Object.assign(sets[max ? 1 : 0], row(max ? 60 : 50, 12))
      return buildCompletedWorkout(workout(`2024-03-0${i}`, entries, { routineIds }), { end: +today })
    }
    const first = [1, 2].map(i => save(i, false, false))
    const straight = [1, 2].map(i => save(i, true, false))
    const drop = [3, 4].map(i => save(i, true, true))
    expect(drop[0].entries[0].sets[0]).toMatchObject({ done: false, type: 'dropset' })
    expect(lift([...first, ...drop]).points.map(p => new Date(p.at).getDate())).toEqual([3, 4])
    expect(lift([...first, ...drop]).change).toBeNull()
    expect(lift([...straight, ...drop]).change).toBe(0)
  })
  it('compares a back-off set only with the same work ordinal', () => {
    const routine = { id: 'B', prog: 'off', ex: [{ id: '0861', sets: 2, reps: 15, weight: 50, inc: 5, backoff: true }] }
    const ws = log([50, 50, 50, 50]).map((w, i) => {
      const { entries, routineIds } = buildCombinedEntries({ routines: [routine], workouts: [], unit: 'kg' }, ['B'])
      const [top, back] = entries[0].sets
      expect([top.w, back.w]).toEqual([50, 45])
      top.done = i < 2
      back.done = true
      return buildCompletedWorkout({ ...w, entries, routineIds }, { end: +today })
    })
    expect(lift(ws).points.map(p => new Date(p.at).getDate())).toEqual([3, 4])
    expect(lift(ws).change).toBeNull()
    for (const w of ws) w.entries[0].sets[0].done = false
    expect(lift(ws).change).toBeCloseTo(0)
  })
  it('keeps straight sets preceded by rest-pause separate from straight-only sessions', () => {
    const ws = log([60, 60, 65, 65])
    for (const w of ws.slice(2)) w.entries[0].sets.unshift(row(50, 12, { type: 'restpause' }))
    const result = lift(ws)
    expect(result.points.map(p => new Date(p.at).getDate())).toEqual([3, 4])
    expect(result.change).toBeNull()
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
  it('does not use a rest-pause planned only on an unfinished limb as a performed prefix', () => {
    const ws = log([60, 60, 65, 65])
    const sides = { L: row(10, 5, { type: 'restpause', done: false }), R: row(10, 5) }
    for (const w of ws.slice(0, 2)) w.entries[0].sets.unshift(syncSideAggregate({ sides }))
    expect(lift(ws).change).toBeCloseTo(8.3333)
    sides.L.done = true
    for (const w of ws.slice(0, 2)) w.entries[0].sets[0] = syncSideAggregate({ sides })
    expect(lift(ws).points).toHaveLength(2)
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
    const latest = lift(ws)
    expect(latest.points).toHaveLength(1)
    expect(latest.reasons).toEqual(['incomparable'])
    const split = { exGym: { '0861': { split: true } } }
    expect(lift(ws, 3, split).points).toHaveLength(5)
    ws[4].entries[0].brand = 'Other'
    expect(lift(ws, 3, split).change).toBeNull()
    ws[4].entries[0].sets[0].w = 0
    expect(lift(ws, 3, split).points).toHaveLength(0)
  })
  it('uses the gym of a completed zero-rep work set, even without a measurable point', () => {
    const ws = log([60, 60, 65, 65, 70]).map((w, i) => {
      if (i === 4) w.entries[0].sets[0].r = 0
      return buildCompletedWorkout({ ...w, gym: { id: i === 4 ? 'B' : 'N' } }, { end: +today })
    })
    expect(lift(ws)).toMatchObject({ gym: 'B', points: [], change: null })
    ws[4].gym.id = 'N'
    expect(lift(ws).change).toBeCloseTo(8.3333)
  })
  it('does not switch gyms for unperformed, warm-up, timed, special-only or excluded work', () => {
    const ws = log([60, 60, 65, 65]).map(w => ({ ...w, gym: { id: 'N' } }))
    for (const last of [entry([row(70, 15, { done: false })]), entry([row(70, 15, { phase: 'warmup' })]),
      entry([{ sec: 10, done: true }]), entry([row(70, 15, { type: 'dropset' })]), entry([row(70)], { noProg: true })]) {
      const saved = buildCompletedWorkout(workout('2024-03-05', [last], { gym: { id: 'B' } }), { end: +today })
      expect(lift([...ws, saved]).change).toBeCloseTo(8.3333)
    }
  })
  it('normalizes each/total in the stored unit; as-entered remains separate', () => {
    const ws = log([30, 30, 65, 65])
    ws.forEach((w, i) => Object.assign(w.entries[0], { id: '0294', target: { dbLoad: i < 2 ? 'each' : 'total' } }))
    expect(lift(ws).change).toBeCloseTo(8.3333)
    expect(strengthTrends(convertStateUnit({ workouts: ws, unit: 'kg', exUnit: { '0294': { unit: 'lb' } } }, 'lb'), 3, today)[0].rows[0].change).toBeCloseTo(8.3333, 1)
    delete ws[3].entries[0].target
    expect(lift(ws).points).toHaveLength(1)
  })
  it('leaves bare scalar resistance unknown under a band override but retains logged weighted sets', () => {
    const enabled = { bandEx: withBandEx({}, '0861', true) }
    const bare = log([60, 60, 65, 65]).map(w => buildCompletedWorkout(w, { end: +today }))
    expect(usesBands(enabled, '0861')).toBe(true)
    expect(lift(bare, 3, enabled)).toMatchObject({ points: [], change: null })
    const weighted = loggedSlots([{ id: '0861', sets: 1, reps: 15, weight: 60 }], [[60], [60], [65], [65]], 15)
    expect(lift(weighted, 3, enabled).change).toBeCloseTo(8.3333)
  })
  it('does not apply a later band switch to previously logged cable weights', () => {
    const S = { unit: 'kg', bandEx: {} }
    const ws = [60, 60, 65, 65].map((weight, i) => buildLoggedWorkout(S, {
      date: `2024-03-0${i + 1}`, exercises: [{ exercise: '0861', sets: [{ weight, reps: 15 }] }],
    }, { now: +today }).workout)
    const on = stampEdits(S, { ...S, bandEx: withBandEx(S.bandEx, '0861', true) }, +today)
    expect(on.edited['bandEx.0861']).toBe(+today)
    expect(lift(ws, 3, on).change).toBeCloseTo(8.3333)
  })
  it('reads the bands actually selected on a weighted row after the chips are disabled', () => {
    const slot = { id: '0861', sets: 1, reps: 15, weight: 60, bands: ['red'] }
    const saved = cleared => log([60, 60, 65, 65]).map(w => {
      const routine = { id: 'B', prog: 'off', ex: [slot] }
      const { entries, routineIds } = buildCombinedEntries({ routines: [routine], workouts: [], unit: 'kg' }, ['B'])
      const set = entries[0].sets[0]
      expect(setBandsOf(set)).toEqual(['red'])
      entries[0].sets[0] = { ...(cleared ? toggleSetBand(set, 'red') : set), ...w.entries[0].sets[0] }
      return buildCompletedWorkout({ ...w, entries, routineIds }, { end: +today })
    })
    const disabled = { bandEx: { '0861': false } }
    expect(lift(saved(false), 3, disabled)).toMatchObject({ points: [], change: null })
    expect(lift(saved(true), 3, disabled).change).toBeCloseTo(8.3333)
  })
  it('does not let an unbranded split session join two known machines', () => {
    const S = {}
    const brands = ['Alpha', 'Alpha', 'Beta', '']
    const ws = log([30, 30, 60, 60]).map((w, i) => {
      S.exGym = withExGym(S.exGym, '0861', { split: true, gymId: 'N', brand: brands[i] })
      return buildCompletedWorkout({ ...w, gym: { id: 'N' } }, { end: +today, brandFor: id => brandAt(S, id, 'N') })
    })
    const result = lift(ws, 3, S)
    expect(result.points.map(p => new Date(p.at).getDate())).toEqual([3, 4])
    expect(result.change).toBeNull()
    expect(result.place.brand).toBe('')
  })
  it('keeps the same gym across omitted brand labels after split is disabled', () => {
    const S = {}
    const save = brands => log([60, 60, 65, 65]).map((w, i) => {
      S.exGym = withExGym(S.exGym, '0861', { split: i < 2, gymId: 'N', brand: brands[i] })
      return buildCompletedWorkout({ ...w, gym: { id: 'N' } }, { end: +today,
        brandFor: id => isGymSplit(S, id) ? brandAt(S, id, 'N') : '' })
    })
    const same = save(['M', 'M', 'M', 'M'])
    expect(same.map(w => w.entries[0].brand)).toEqual(['M', 'M', undefined, undefined])
    expect(lift(same, 3, S).change).toBeCloseTo(8.3333)
    const conflict = lift(save(['X', 'Y', 'Y', 'Y']), 3, S)
    expect(conflict.points.map(p => new Date(p.at).getDate())).toEqual([2, 3, 4])
    expect(conflict.change).toBeNull()
  })
  it.each([['each', 'cable'], ['total', 'barbell']])('does not read historical %s bells as a custom %s', (meaning, equipment) => {
    const custom = { id: 'garage', n: 'Garage curl', eq: 'dumbbell', primaries: ['biceps'] }
    const ws = log([20, 20, 40, 40])
    const save = (w, ex, cfg) => buildCompletedWorkout(workout(w.d, [entry(w.entries[0].sets, { id: ex.id, target: cfg })]),
      { end: +today, snapshotFor: () => exerciseMuscleSnapshot(ex) })
    registerCustom([custom])
    try {
      const bells = ws.slice(0, 2).map(w => save(w, custom, withMeaning({ dbLoad: { garage: meaning } }, { id: custom.id })))
      const edited = { ...custom, eq: equipment }
      registerCustom([edited])
      const result = lift([...bells, ...ws.slice(2).map(w => save(w, edited, { id: edited.id }))])
      expect(result.eq).toBe(equipment)
      expect(result.points.map(p => new Date(p.at).getDate())).toEqual([3, 4])
      expect(result.change).toBeNull()
      expect(lift(bells)).toMatchObject({ eq: undefined, points: [], change: null })
    } finally { registerCustom([]) }
  })
  it('uses a custom equipment field stamp only for workouts known to follow that edit', () => {
    const cable = { id: 'garage', n: 'Garage press', eq: 'cable', primaries: ['chest'] }
    const save = (ex, day, weight) => buildLoggedWorkout({ customEx: [ex], unit: 'kg' }, {
      date: `2024-03-0${day}`, start: '12:00', exercises: [{ exercise: ex.id, sets: [{ weight, reps: 15 }] }],
    }, { now: +today }).workout
    registerCustom([cable])
    try {
      const old = [1, 2].map(d => save(cable, d, 30))
      expect(old[0].entries[0].muscleSnapshot).not.toHaveProperty('eq')
      const [renamed] = stampCustomEx([cable], [{ ...cable, n: 'Home press' }], 1709424000000)
      registerCustom([renamed])
      expect(renamed._f).toEqual({ n: 1709424000000 })
      expect(lift([...old, save(renamed, 3, 30), save(renamed, 4, 30)]).change).toBe(0)
      const [bar] = stampCustomEx([cable], [{ ...cable, eq: 'barbell' }], 1709424000000)
      registerCustom([bar])
      expect(bar._f).toEqual({ eq: 1709424000000 })
      const ws = [...old, save(bar, 3, 60), save(bar, 4, 60)]
      const result = lift(ws)
      expect(result.points.map(p => p.at)).toEqual(ws.slice(2).map(w => w.start))
      expect(result).toMatchObject({ eq: 'barbell', change: null, reasons: ['incomparable'] })
      expect(lift(old)).toMatchObject({ eq: undefined, name: cable.n, muscles: ['chest'], points: [], change: null })
      const [midday] = stampCustomEx([cable], [{ ...bar }], at('10:00'))
      registerCustom([midday])
      expect(lift([{ ...ws[3], start: undefined }]).points).toEqual([]) // No clock on the edit day.
      expect(lift([{ ...ws[3], start: at('10:00') }]).points).toHaveLength(1)
    } finally { registerCustom([]) }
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
  it('selects the earliest comparable occurrence rather than a different slot in the same session', () => {
    const ws = log([60, 60, 65, 65])
    ws.forEach(w => { w.entries[0].rid = 'A' })
    ws[0].entries.unshift(entry([row(200)], { rid: 'B' }))
    ws[1].entries.unshift(entry([row(100)], { rid: 'A', noProg: true }))
    ws[2].entries.push(entry([row(200)], { rid: 'A' }))
    expect(lift(ws).change).toBeCloseTo(8.3333)
    expect(lift(ws.slice(0, 3)).reasons).toEqual([])
    ws[3].entries[0].sets[0].bands = ['red']
    expect(lift(ws).points).toHaveLength(0)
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
  it('keeps a drawing separate when a custom shadows its catalogue destination', () => {
    registerCustom([{ id: '3359', n: 'My cable press', eq: 'cable', primaries: ['chest'] }])
    try {
      const entries = ['1066', '3359'].map(id => entry([row(40)], { id }))
      const chest = groups([workout('2024-03-01', entries)]).find(g => g.muscle === 'chest')
      expect(chest.rows.map(e => e.id)).toEqual(['1066', '3359'])
    } finally { registerCustom([]) }
  })
  it('uses the recorded first or later routine slot even when finish drops the skipped one', () => {
    const slots = [{ id: '0861', sets: 1, weight: 60, reps: 8 }, { id: '0861', sets: 1, weight: 80, reps: 6 }]
    const ws = loggedSlots(slots, [[60, null], [60, null], [null, 80], [null, 80], [60, null]], 10)
    const result = lift(ws)
    expect(result.points.map(p => new Date(p.at).getDate())).toEqual([1, 2, 5])
    expect(result.change).toBeNull()
    // An otherwise compatible legacy entry has no first/later marker.
    const legacy = workout('2024-03-06', [entry([row(60, 10)], { rid: 'two-slots' })])
    const withLegacy = lift([...ws, legacy])
    expect(withLegacy.points.map(p => new Date(p.at).getDate())).toEqual([1, 2, 5, 6])
    expect(withLegacy.change).toBeCloseTo(0)
  })
  it('keeps a unique routine slot across combined workout order', () => {
    const slot = { id: '0861', sets: 1, reps: 15, weight: 60 }
    const S = { routines: [{ id: 'A', prog: 'off', ex: [{ ...slot, id: '0025' }] }, { id: 'B', prog: 'off', ex: [slot] }], workouts: [] }
    const ws = [1, 2, 3, 4].map(d => d < 3
      ? finishRoutine(S, ['B'], d, [60], 15) : finishRoutine(S, ['A', 'B'], d, [10, 65], 15))
    expect(ws.map(w => w.entries.at(-1).planned.first)).toEqual([true, true, false, false])
    const cable = groups(ws).flatMap(g => g.rows).find(e => e.id === slot.id)
    expect(cable.points).toHaveLength(4)
    expect(cable.change).toBeCloseTo(8.3333)
  })
  it.each([['0861', '0861', false], ['0861', '0861', true], ['1066', '3359', false]])(
    'compares only distinguishable non-leading routine slots (%s, %s; identical plans: %s)', (id, otherId, identical) => {
      const slot = { id, sets: 2, reps: 15, weight: 60 }
      const other = identical ? { ...slot } : { id: otherId, sets: 1, reps: 10, weight: 90 }
      const C = { id: 'C', prog: 'off', ex: [{ ...slot, id: '0025' }, slot, other] }
      const routines = stampRoutines([], [C], +new Date('2024-02-20T12:00:00'))
      const ws = [1, 2, 3, 4].map(d => finishRoutine({ routines, workouts: [] }, ['C'], d,
        d < 3 ? [null, 60, null] : [null, null, 90], 15))
      expect(ws.map(w => w.entries.map(e => e.planned.first))).toEqual([[false], [false], [false], [false]])
      const result = lift(ws, 3, { routines })
      expect(result.points.map(p => new Date(p.at).getDate())).toEqual(identical ? [] : [3, 4])
      expect(result.change).toBeNull()
    },
  )
  it.each(['off', 'adp'])('distinguishes repeated saved plans without a surviving routine (%s)', prog => {
    const slot = { id: '0861', sets: 2, reps: 15, weight: 60 }
    const C = { id: 'C', prog, ex: [{ ...slot, id: '0025' }, slot, { ...slot, sets: 1, reps: 10, weight: 90 }] }
    const ws = log([60, 60, 90, 90]).map((w, i) => {
      const { entries, routineIds } = buildCombinedEntries({ unit: 'kg', workouts: [], routines: [C] }, ['C'])
      Object.assign(entries[i < 2 ? 1 : 2].sets[0], w.entries[0].sets[0])
      // Finish retains a warm-up-only entry, or the unticked ADP occurrence for late watch ticks.
      if (prog === 'off') entries[i < 2 ? 2 : 1].sets.unshift(row(10, 5, { phase: 'warmup' }))
      const active = { ...w, entries, routineIds }
      ensureSetIds(active)
      const saved = buildCompletedWorkout(active, { end: +today, unit: 'kg' })
      expect([saved.entries.length, saved.adpDeferred?.length || 0]).toEqual(prog === 'off' ? [2, 0] : [1, 2])
      return saved
    })
    expect(lift(ws).points.map(p => new Date(p.at).getDate())).toEqual([3, 4])
    expect(lift(ws).change).toBeNull()
  })
  it('keeps the same saved slot when Finish sometimes drops its neighbour', () => {
    const slot = { id: '0861', sets: 1, reps: 15, weight: 60 }
    const slots = [{ ...slot, id: '0025' }, slot, { ...slot, reps: 8, weight: 90 }]
    const ws = loggedSlots(slots,
      [[null, 60, 90], [null, 60, null], [null, 65, 90], [null, 65, null]], 15)
    expect(lift(ws).change).toBeCloseTo(8.3333)
    const compacted = loggedSlots(slots, [[null, 60, 90], [null, 60, null], [null, null, 90], [null, null, 90]], 15)
    expect(lift(compacted).points.map(p => new Date(p.at).getDate())).toEqual([1, 3, 4])
  })
  it('takes the earliest of equal non-leading requests in retained order, never a compacted substitute', () => {
    const slot = { id: '0861', sets: 1, reps: 15, weight: 60 }
    const slots = [{ ...slot, id: '0025' }, slot, { ...slot }]
    const routines = stampRoutines([], [{ id: 'two-slots', prog: 'off', ex: slots }], +new Date(2024, 1, 20))
    const ws = loggedSlots(slots, [[null, 60, 90], [10, 60, 90], [null, 66, 90], [10, 66, 90]], 15)
    const cable = (ws, routines) => groups(ws, 3, { routines }).flatMap(g => g.rows).find(e => e.id === slot.id)
    expect(ws[0].entries.map(e => e.planned.first)).toEqual([false, false])
    for (const snapshot of [routines, []]) {
      const result = cable(ws, snapshot)
      expect(result.points).toHaveLength(4)
      expect(result.change).toBeCloseTo(10, 10)
      // Only the later occurrence was measurable in an older session, with or without its neighbour.
      for (const first of [null, 0]) {
        const [partial] = loggedSlots(slots, [[null, first, 90]], 15)
        expect(cable([partial, ...ws.slice(1)], snapshot).points.map(p => new Date(p.at).getDate())).toEqual([2, 3, 4])
      }
    }
    const three = stampRoutines([], [{ ...routines[0], ex: [...slots, { ...slot }] }], +new Date(2024, 1, 20))
    expect(cable(ws, three)).toMatchObject({ points: [], change: null })
    const compacted = loggedSlots(slots, [[null, 60, 90], [null, 60, null], [null, null, 90], [null, 66, null], [null, null, 90]], 15)
    expect(cable(compacted, [])).toMatchObject({ points: [], change: null })
  })
  it('uses the native gap position when one of two equal requests survives only in ADP context', () => {
    const slot = { id: '0861', sets: 1, reps: 15, weight: 60 }
    const routines = [{ id: 'C', prog: 'adp', ex: [{ ...slot, id: '0025' }, slot, { ...slot }] }]
    const save = (d, removeFirst = false) => {
      const { entries, routineIds } = buildCombinedEntries({ routines, workouts: [] }, ['C'])
      Object.assign(entries[d <= 2 ? 1 : 2].sets[0], row(d <= 2 ? 60 : 90))
      const active = workout(`2024-03-0${d}`, entries, { routineIds })
      ensureSetIds(active)
      if (removeFirst) {
        Object.assign(entries[1].sets[0], row(60))
        deferActiveAdpEntry(active, entries.splice(1, 1)[0], 'kg')
      }
      return buildCompletedWorkout(active, { end: +today, unit: 'kg' })
    }
    const ws = [1, 2, 3, 4].map(d => save(d))
    expect(ws.map(w => w.adpDeferred.at(-1).position)).toEqual([2, 2, 1, 1])
    expect(lift(ws).points.map(p => new Date(p.at).getDate())).toEqual([3, 4])
    const removed = save(5, true)
    expect(removed.adpDeferred.at(-1).removed).toBe(true)
    expect(lift([removed])).toMatchObject({ points: [], change: null })
  })
  it('does not borrow the other equal request when the first slot performed a different work shape', () => {
    const slot = { id: '0861', sets: 2, reps: 15, weight: 60 }
    const routine = { id: 'C', prog: 'off', ex: [{ ...slot, id: '0025' }, slot, { ...slot }] }
    const save = (day, shapes) => {
      const { entries, routineIds } = buildCombinedEntries({ routines: [routine], workouts: [] }, ['C'])
      for (const [i, shape] of shapes.entries()) {
        if (!shape) continue
        const sets = entries[i + 1].sets, weight = i ? 90 : 60
        Object.assign(sets[0], row(weight))
        if (shape === 'drop') {
          sets[0] = addDrop(sets[0], { w: 40, r: 8 })
          Object.assign(sets[1], row(weight))
        }
      }
      return buildCompletedWorkout(workout(`2024-03-0${day}`, entries, { routineIds }), { end: +today })
    }
    const ws = [1, 2, 3, 4].map(d => save(d, [d <= 2 ? 'drop' : 'straight', 'straight']))
    expect(lift(ws).points.map(p => p.d)).toEqual(['2024-03-03', '2024-03-04'])
    const compacted = [save(1, ['drop', 'drop']), save(2, ['straight']), save(3, ['straight']),
      save(4, [null, 'straight']), save(5, [null, 'straight'])]
    expect(lift(compacted)).toMatchObject({ points: [], change: null })
  })
  it.each([
    ['side', {}, { side: true }],
    ['pyramid', { pyramid: [12, 8] }, { pyramid: [12, 'max'] }],
  ])('uses the saved %s setup to identify otherwise equal compacted requests', (_, a, b) => {
    const slot = { id: '0861', sets: 2, weight: 30, reps: 12 }
    const ex = [{ ...slot, id: '0025' }, { ...slot, ...a }, { ...slot, ...b }]
    const routines = stampRoutines([], [{ id: 'C', prog: 'off', ex }], +new Date(2024, 1, 20))
    const ws = [1, 2, 3, 4, 5, 6].map(d => {
      const { entries, routineIds } = buildCombinedEntries({ workouts: [], routines }, ['C'])
      const e = entries[d <= 2 ? 1 : 2]
      const set = e.sets[0]
      if (set.sides) {
        for (const v of Object.values(set.sides)) Object.assign(v, row(30, 12))
        e.sets[0] = syncSideAggregate(set)
      } else Object.assign(set, row(30, 12))
      return buildCompletedWorkout(workout(`2024-03-0${d}`, entries, { routineIds }), { end: +today })
    })
    const result = lift(ws, 3, { routines })
    expect(result.points.map(p => new Date(p.at).getDate())).toEqual([3, 4, 5, 6])
    expect(result.change).toBe(0)
  })
  it('keeps normal edits to a unique non-leading slot and ignores a future duplicate', () => {
    const lead = { id: '0025', sets: 1, reps: 10 }
    const slot = { id: '0861', sets: 2, reps: 15, weight: 60 }
    const edited = { ...slot, sets: 1, reps: 10, weight: 90 }
    const before = { id: 'C', prog: 'off', ex: [lead, slot] }, after = { ...before, ex: [lead, edited] }
    const ws = [1, 2, 3, 4].map(d => finishRoutine({ routines: [d < 3 ? before : after], workouts: [] },
      ['C'], d, [null, d < 3 ? 60 : 65], 15))
    const routines = stampRoutines([after], [{ ...after, ex: [lead, slot, edited] }], +today)
    // Finish writes the same history for a genuine edit and two slots when the unticked one always drops out.
    const compacted = [1, 2, 3, 4].map(d => finishRoutine({ routines }, ['C'], d,
      d < 3 ? [null, 60, null] : [null, null, 65], 15))
    expect(compacted).toEqual(ws)
    expect(lift(ws, 3, { routines }).change).toBeCloseTo(8.3333)
  })
  it('keeps a unique exercise when a routine edit moves it off the first position', () => {
    const slot = { id: '0861', sets: 2, reps: 15, weight: 60 }
    const before = { id: 'C', prog: 'off', ex: [slot] }
    const after = { ...before, ex: [{ ...slot, id: '0025' }, { ...slot, reps: 10, weight: 65 }] }
    const routines = stampRoutines([before], [after], +new Date('2024-03-02T18:00:00'))
    const ws = [1, 2, 3, 4].map(d => d < 3 ? finishRoutine({ routines: [before] }, ['C'], d, [60], 15)
      : finishRoutine({ routines }, ['C'], d, [null, 65], 15))
    expect(lift(ws, 3, { routines }).change).toBeCloseTo(8.3333)
  })
  it('keeps a deleted snapshot’s primary assignments without guessing at lost equipment', () => {
    const gone = entry([row(60)], { id: 'gone', muscleSnapshot: { n: 'Custom press', primaries: ['chest'], secondaries: ['triceps'] } })
    const result = groups([workout('2024-03-01', [gone])])
    expect(result.map(g => g.muscle)).toEqual(['chest'])
    expect(result[0].rows[0]).toMatchObject({ name: 'Custom press', change: null, points: [] })
  })
  it('keeps a logged custom snapshot distinct from a catalogue exercise reusing its id', () => {
    const custom = { id: '0025', n: 'Archive curl', eq: 'cable', primaries: ['biceps'] }
    const save = (day, weight, customEx) => buildLoggedWorkout({ customEx, unit: 'kg' }, {
      date: `2024-03-0${day}`, exercises: [{ exercise: '0025', sets: [{ weight, reps: 10 }] }],
    }, { now: +today }).workout
    registerCustom([custom])
    let old, live
    try {
      old = [1, 2].map(day => save(day, 30, [custom]))
      live = lift(old)
      expect(live).toMatchObject({ eq: 'cable', name: 'Archive curl' })
    } finally { registerCustom([]) }
    const archive = lift(old)
    expect(archive).toMatchObject({ key: live.key, name: 'Archive curl', eq: undefined, muscles: ['biceps'], points: [], change: null })
    const bench = [3, 4, 5, 6].map(day => save(day, 60, []))
    const mixed = groups([...old, ...bench.slice(0, 2)])
    const chest = mixed.find(g => g.muscle === 'chest')
    expect(chest.rows).toHaveLength(1)
    expect(chest.rows[0]).toMatchObject({ id: '0025', eq: 'barbell', change: null })
    expect(chest.rows[0].key).not.toBe(archive.key)
    expect(chest.rows[0].points).toHaveLength(2)
    expect(mixed.find(g => g.muscle === 'biceps').rows).toEqual([archive])
    expect(groups([...old, ...bench]).find(g => g.muscle === 'chest')).toMatchObject({ valid: 1, change: null })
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
    const known = ws.map((w, i) => workout(`2024-03-0${i + 5}`, w.entries, { bw: 80 }))
    expect(lift([...ws, ...known])).toMatchObject({ change: 0, reasons: [] })
  })
  it('attributes a missing weigh-in only to a comparable routine slot', () => {
    const slot = { id: '0017', sets: 1, reps: 15, weight: 20 }
    const ws = loggedSlots([{ ...slot, id: '0025' }, slot, { ...slot, reps: 8, weight: 40 }],
      [[null, 20, 40], [null, null, 40], [null, 20, null]], 10)
    ws[0].bw = ws[2].bw = 80
    // Only the oldest workout retained both slots. Without it the changed plan could be an edit.
    expect(lift(ws.slice(1)).reasons).toEqual(['missingBodyweight'])
    expect(lift(ws).reasons).toEqual(['incomparable'])
  })
  it.each([['0259', row(0)], ['0861', row(0)], ['0861', row(60, 100)], ['0017', row(-1)],
    ['0017', row(95)], ['0861', row(60, 15, { bands: ['red'] })]])('omits unsupported load or capacity for %s', (id, value) => {
    expect(lift([workout('2024-03-01', [entry([value], { id })], { bw: 90 })]))
      .toMatchObject({ points: [], reasons: ['incomparable'] })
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
  it.each([[day, 90], ['2024-02-03', 0]])('uses the corrected start for a prior weigh-in on %s', (d, mass) => {
    const active = workout(day, [entry([row(20, 15, { done: false })], { id: '0017' })], { start: at('09:00') })
    patchSetIn({ unit: 'kg', active }, { wid: active.id, exId: '0017', entryIdx: 0, setIdx: 0 },
      { done: true, w: 20, r: 15, unit: 'kg', at: at('09:05') })
    const saved = buildCompletedWorkout(active, { end: at('09:15') })
    const original = { workouts: [saved] }
    addWeighIn(original, { d, at: '09:30', w: 90, t: +new Date(`${d}T09:30:00`) })
    addWeighIn(original, { d: day, at: '10:01', w: 100, t: at('10:01') })
    const moved = { ...original, workouts: moveWorkout(original.workouts, saved, day, '10:00', at('12:00')) }
    stampChange(original, moved, at('12:00'))
    const w = moved.workouts[0]
    expect(w._f).toMatchObject({ start: at('12:00'), end: at('12:00') })
    expect(w.entries[0].sets[0].at).toBe(at('09:05'))
    expect(bodyweightForAdp(w, moved)).toBe(mass)
    const points = lift(moved.workouts, 3, moved).points
    expect(points.map(p => p.at)).toEqual(mass ? [at('10:00')] : [])
    if (mass) expect(points[0].index).toBeCloseTo(107.29927007, 7)
  })
  it('uses the saved start after an id-less move and later retimes of its frozen key', () => {
    const active = workout(day, [entry([row(20, 15, { at: at('09:05') })], { id: '0017' })], { start: at('09:00') })
    const saved = buildCompletedWorkout(active, { end: at('09:15') })
    delete saved.id
    const original = { workouts: [saved] }
    for (const [time, w] of [['08:30', 80], ['09:30', 90], ['10:01', 100]]) addWeighIn(original, { d: day, at: time, w, t: at(time) })
    const move = (S, time, now) => {
      const next = { ...S, workouts: moveWorkout(S.workouts, S.workouts[0], day, time, at(now)) }
      stampChange(S, next, at(now))
      return next
    }
    const moved = move(original, '10:00', '12:00'), w = moved.workouts[0]
    expect(w.id).toBe(legacySyncKey(saved))
    expect(w._f?.start).toBeUndefined()
    expect(w.entries[0].sets[0].at).toBe(at('09:05'))
    expect(lift([w], 0, moved).points[0].index).toBeCloseTo(107.299270073, 8)
    expect(lift([w], 0, { bodyweight: [{ d: '2024-02-03', ins: [{ id: 'limit', at: '10:00', w: 90 }] }] }).points).toHaveLength(1)
    expect(lift([w], 0, { bodyweight: [{ d: '2024-02-03', ins: [{ id: 'old', at: '09:30', w: 80 }] }] }).points).toEqual([])
    expect(lift([{ ...w, adpBw: null, bw: 90 }], 0, { bodyweight: original.bodyweight }).points).toEqual([])
    const later = move(moved, '11:00', '13:00')
    expect(later.workouts[0].id).toBe(w.id)
    expect(lift(later.workouts, 0, later).points[0].index).toBeCloseTo(122.62773723, 7)
  })
  it('keeps real pause ticks when a note edit freezes the unchanged day and start', () => {
    const active = workout(day, [entry([row(20, 15, { at: at('10:05') })], { id: '0017' })], { start: at('10:00') })
    pauseWorkout(active, at('10:10'))
    resumeWorkout(active, at('10:40'))
    const saved = buildCompletedWorkout(active, { end: at('10:50') })
    delete saved.id
    const state = { workouts: [saved] }
    editCompletedSession(state, saved).note = 'Corrected note'
    const edited = saveWorkoutEdit(state, at('12:00'))
    expect(edited.id).toBe(legacySyncKey(edited))
    for (const id of [edited.id, 'note|123', `${day}|0${at('09:00')}`, `${day}|${at('09:00')}|copy`,
      `2024-02-31|${at('09:00')}`, `${day}|8640000000000001`]) {
      expect(lift([{ ...edited, id }], 0, weighIns).points[0].index).toBeCloseTo(91.97080292, 7)
    }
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
  it.each([[98, 'Falling'], [102, 'Rising'], [101.99, 'Stable'], [101.999999999999, 'Stable'],
    [98.000000000001, 'Stable']])('classifies actual endpoint loads at %s', (loadKg, status) => {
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
  it.each([
    [70, 75, 75.1, 'kg', 'Rising'], [70, 75, 74.9, 'kg', 'Falling'],
    [150, 150.5, 150.51, 'lb', 'Rising'], [150, 150.5, 150.49, 'lb', 'Falling'],
  ])('classifies the exact assisted boundary with %s help, %s → %s %s', (help, base, recent, unit, status) => {
    const ws = [base, base, recent, recent].map((bw, i) => workout(`2024-03-0${i + 1}`,
      ['0015', '0017'].map(id => entry([row(help, 10)], { id })), { bw }))
    const group = groups(ws, 3, { unit }).find(g => g.valid === 2)
    expect(group.rows.map(e => trendStatus(e.change))).toEqual([status, status])
    expect(trendStatus(group.change)).toBe(status)
  })
  it.each([
    [150.05, 150.051, 'Rising'], [150.05, 150.049, 'Falling'],
    [150.05, 150.05099999999996, 'Stable'], [150.05, 150.04900000000004, 'Stable'],
    [150.00065, 150.000663, 'Rising'],
  ])('keeps the saved precision of retained weigh-ins: %s → %s kg with 150 kg help', (base, recent, status) => {
    const ws = log([150, 150, 150, 150])
    const bodyweight = ws.map((w, i) => {
      w.start = +new Date(`${w.d}T10:00:00`)
      w.entries[0].id = '0017'
      return { d: w.d, ins: [{ id: w.d, at: '09:30', w: i < 2 ? base : recent }] }
    })
    expect(trendStatus(lift(ws, 3, { bodyweight }).change)).toBe(status)
  })
  it('classifies mixed assisted lb endpoints of 24,26 → 25,26 cents against an unchanged exercise', () => {
    const ws = log([119.96, 128.04, 119.75, 119.84])
    const state = { unit: 'lb' }
    ws.forEach((w, i) => {
      const mass = [120.2, 128.3, 120, 120.1][i]
      w.start = +new Date(`${w.d}T10:00:00`)
      addWeighIn(state, { d: w.d, at: '09:30', w: mass, t: +new Date(`${w.d}T09:30:00`) })
      w.entries[0].id = '0017'
      w.entries.push(entry([row(mass - 1)], { id: '0015' }))
    })
    const group = groups(ws, 3, state).find(g => g.valid === 2)
    expect(group.rows.map(e => trendStatus(e.change))).toEqual(['Rising', 'Stable'])
    expect(group.change).toBeCloseTo(1, 12)
    expect(trendStatus(group.change)).toBe('Stable')
  })
})
