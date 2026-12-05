// The Zepp OS watch's session logic (lib/session.js): the Wear OS SessionCoreTest and CodecTest
// cases on this port, and the same contract files the Wear OS watch reads
// (frontend/android/wear/src/test/resources): the phone's snapshot parses here, and the events
// built here are exactly the ones the phone's page applies (frontend/src/lib/watch-sync.wear.test.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as C from '../lib/session.js'

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend', 'android', 'wear', 'src', 'test', 'resources')
const resource = name => readFileSync(join(fixtures, name), 'utf8')

const set = (w, r, { done = false, at, warmup = false } = {}) => ({ w, r, sec: null, done, warmup, ...(at != null ? { at } : {}) })
const workout = (id, ...entries) => ({ id, name: 'Legs', unit: 'kg', entries })
const snapOf = o => C.parseSnapshot(o)
const squat = () => ({ id: 'sq', name: 'Squat', sets: [set(100, 5), set(100, 5)], best: { w: 100, r: 5 } })
const lunge = () => ({ id: 'lu', name: 'Lunge', sets: [{ w: 20, r: 8, done: false, sides: { L: {}, R: {} } }], perSide: true })
const started = (...e) => C.applySnapshot(C.emptyState(), snapOf({ active: workout('w1', ...e) }))

test('reads the phone\'s snapshot', () => {
  const snap = C.parseSnapshot(resource('snapshot.json'))
  assert.ok(snap)
  assert.equal(snap.unit, 'kg')
  const a = snap.active
  assert.equal(a.id, 'w-1')
  assert.equal(a.name, 'Push day')
  assert.equal(a.rest.endsAt, 1761743000000)
  assert.equal(a.start, 1761742800000)
  assert.equal(a.activeAt, 1761742950000)
  assert.equal(a.entries.length, 2)
  const bench = a.entries[0]
  assert.equal(bench.id, '0025')
  assert.equal(bench.name, 'Barbell Bench Press')
  assert.equal(bench.restSec, 120)
  assert.match(bench.last, /55/)
  assert.deepEqual(bench.sets.map(s => s.done), [true, false])
  assert.equal(bench.sets[1].w, 60)
  assert.equal(bench.sets[0].sec, null)
  assert.equal(snap.ready, null)
  assert.equal(a.entries[1].sets[0].warmup, true)
  assert.equal(snap.settings.lang, 'de')
  assert.equal(snap.streak.weeks, 1)
})

test('ignores what it does not know', () => {
  const snap = C.parseSnapshot('{"v":9,"unit":"lb","active":null,"future":{"x":1}}')
  assert.equal(snap.unit, 'lb')
  assert.equal(snap.active, null)
  assert.equal(C.parseSnapshot('not json'), null)
  assert.equal(C.parseSnapshot('[]'), null)
  // an entry without an id is left out, not the whole workout with it
  assert.equal(C.parseSnapshot({ active: { id: 'w', entries: [{ name: 'x' }, { id: 7 }] } }).active.entries[0].id, '7')
})

test('a hidden side logs zero through the outbox and stays on its set after reload and reorder', () => {
  const row = { sid: 'row-a', w: 25, r: 13, sides: { L: { w: 20, r: 5, done: true }, R: { w: 25, r: 8, hideR: true } } }
  const e = { ...lunge(), sets: [row, { ...set(25, 13), sid: 'row-b' }] }
  const s = started(e)
  assert.equal(s.workout.entries[0].sets[0].sides.R.r, 8)
  assert.equal(C.hidesReps(s.workout.entries[0].sets[0].sides.R), true)
  const [next, ev] = C.tick(s, { ei: 0, si: 0, side: 'R', w: 25, at: 1, id: 'ev' })
  assert.equal(ev.r, 0)
  assert.equal(ev.blankR, true)
  assert.equal(ev.sid, 'row-a')
  const reordered = C.applySnapshot(C.stateOf(JSON.parse(JSON.stringify(next))), snapOf({ active: workout('w1', { ...e, sets: e.sets.toReversed() }) }))
  assert.equal(reordered.workout.entries[0].sets[0].done, false)
  assert.equal(reordered.workout.entries[0].sets[1].sides.R.r, 0)
  assert.equal(C.tick(s, { ei: 0, si: 0, side: 'R', r: 8, at: 1, id: 'entry' })[1].blankR, undefined)
})

test('forecast is bound to current hidden row, side, load and unit', () => {
  const e = { ...lunge(), sets: [{ sid: 'row-a', w: 25, r: 13, sides: {
    L: { w: 20, r: 5, done: true }, R: { w: 25, r: 8, hideR: true, forecastR: 14 },
  } }] }
  const w = started(e).workout
  const d = { wid: w.id, ei: 0, si: 0, sid: 'row-a', side: 'R', w: 25, unit: 'kg', r: 8 }
  assert.equal(C.revealReps(w, d), 14)
  for (const change of [{ w: 30 }, { unit: 'lb' }, { sid: 'old' }, { wid: 'old' }, { side: 'L' }]) {
    assert.equal(C.revealReps(w, { ...d, ...change }), 8)
  }
  const [next, ev] = C.tick(started(e), { ei: 0, si: 0, side: 'R', w: 25, r: C.revealReps(w, d), at: 1, id: 'ev' })
  assert.equal(ev.r, 14)
  assert.equal(ev.blankR, undefined)
  assert.equal(next.workout.entries[0].sets[0].sides.R.r, 14)
})

test('sends the events the page applies', () => {
  const snap = C.parseSnapshot(resource('snapshot.json'))
  let s = C.applySnapshot(C.emptyState(), snap)
  const out = []
  let ev
  ;[s, ev] = C.tick(s, { ei: 0, si: 1, w: 62.5, r: 7, at: 1761743100000, id: 'ev-1', hr: { avg: 128, max: 141 } }); out.push(ev)
  ;[s, ev] = C.tick(s, { ei: 1, si: 1, w: 30, r: 10, at: 1761743200000, id: 'ev-2' }); out.push(ev)
  ;[s, ev] = C.finish(s, { at: 1761743300000, id: 'ev-3' }); out.push(ev)
  const push = { routineIds: ['r-push'], name: 'Push day', entries: snap.active.entries }
  ;[s, ev] = C.start(s, push, { wid: 'watch-test', at: 1761743400000, id: 'ev-4' }); out.push(ev)
  assert.deepEqual(out, JSON.parse(resource('events.json')))
})

test('a tick carries the unit its weight was shown in', () => {
  const pounds = { ...squat(), unit: 'lb' }
  let s = started(pounds)
  let ev
  ;[s, ev] = C.tick(s, { ei: 0, si: 0, w: 100, r: 5, at: 1, id: 'u', unit: 'lb' })
  assert.equal(ev.unit, 'lb')
  assert.equal(s.pending['sq#0'].unit, 'lb')
  // a later snapshot unit does not relabel a draft's old unit
  s = C.applySnapshot(s, snapOf({ unit: 'kg', active: workout('w1', squat()) }))
  assert.ok(Math.abs(s.workout.entries[0].sets[0].w - 45.359237) < 0.001)
  ;[, ev] = C.tick(s, { ei: 0, si: 0, w: 100, r: 5, at: 2, id: 'old', unit: 'lb' })
  assert.equal(ev.unit, 'lb')
  // an exercise with a unit of its own shows it without an explicit one
  ;[, ev] = C.tick(started(pounds), { ei: 0, si: 0, w: 100, r: 5, at: 3, id: 'own' })
  assert.equal(ev.unit, 'lb')
  // the core also knows the displayed workout unit when no override is passed
  ;[, ev] = C.tick(started(squat()), { ei: 0, si: 0, w: 100, r: 5, at: 4, id: 'plain' })
  assert.equal(ev.unit, 'kg')
})

for (const load of [70, 0]) test('a rep-only tick does not relabel a legacy unitless pending load: ' + load, () => {
  let s = started(squat())
  s = { ...s, pending: { 'sq#0': { w: load, r: 5, at: 1 } } }
  s = C.applySnapshot(s, snapOf({ unit: 'lb', active: workout('w1', squat()) }))
  assert.equal(s.workout.entries[0].sets[0].w, load)
  let ev
  ;[s, ev] = C.tick(s, { ei: 0, si: 0, w: load, r: 6, at: 2, id: 'c', unit: 'lb' })
  assert.equal(ev.w, undefined)
  assert.equal(ev.unit, undefined)
  assert.equal(ev.r, 6)
  assert.equal(s.workout.entries[0].sets[0].w, load)
  assert.equal(s.pending['sq#0'].w, load)
  assert.equal(s.pending['sq#0'].unit, undefined)
  // the same snapshot, with no unit change, cannot label it either
  let same = started(squat())
  same = { ...same, pending: { 'sq#0': { w: load, r: 5, at: 1 } } }
  same = C.applySnapshot(same, snapOf({ unit: 'kg', active: workout('w1', squat()) }))
  ;[, ev] = C.tick(same, { ei: 0, si: 0, w: load, r: 6, at: 2, id: 's', unit: 'kg' })
  assert.equal(ev.w, undefined)
  assert.equal(ev.unit, undefined)
  ;[s, ev] = C.tick(s, { ei: 0, si: 0, w: 75, r: 6, at: 3, id: 'd', unit: 'lb' })
  assert.equal(ev.w, 75)
  assert.equal(ev.unit, 'lb')
  assert.equal(s.pending['sq#0'].unit, 'lb')
})

test('a tick stays until the phone shows it', () => {
  let s = started(squat())
  ;[s] = C.tick(s, { ei: 0, si: 0, w: 105, r: 5, at: 1000, id: 'e1' })
  s = C.applySnapshot(s, snapOf({ active: workout('w1', squat()) }))
  assert.equal(s.workout.entries[0].sets[0].done, true)
  assert.equal(s.workout.entries[0].sets[0].w, 105)
  const phone = { ...squat(), sets: [set(105, 5, { done: true, at: 1000 }), set(100, 5)] }
  s = C.applySnapshot(s, snapOf({ active: workout('w1', phone) }))
  assert.deepEqual(s.pending, {})
})

test('finished here stays finished', () => {
  let s = started(squat())
  ;[s] = C.finish(s, { at: 2000, id: 'f' })
  assert.equal(s.workout, null)
  s = C.applySnapshot(s, snapOf({ active: workout('w1', squat()) }))
  assert.equal(s.workout, null)
})

test('started here stays until the phone has it', () => {
  const s0 = C.applySnapshot(C.emptyState(), snapOf({ ready: { today: { routineIds: ['r'], name: 'Legs', entries: [squat()] } } }))
  const [s1, ev] = C.start(s0, s0.ready.today, { wid: 'watch-1', at: 10, id: 'st' })
  assert.equal(ev.type, 'start')
  let s = C.applySnapshot(s1, snapOf({ active: null }))
  assert.equal(s.workout.id, 'watch-1')
  s = C.applySnapshot(s, snapOf({ active: workout('watch-1', squat()) }))
  assert.equal(s.startedHere, null)
  const s2 = C.applySnapshot(s1, snapOf({ active: null, discarded: ['watch-1'] }))
  assert.equal(s2.workout, null)
})

test('ended on the phone', () => {
  assert.equal(C.applySnapshot(started(squat()), snapOf({ active: null })).workout, null)
})

test('per-side sets tick one side at a time', () => {
  let s = started(lunge())
  const [s1, ev] = C.tick(s, { ei: 0, si: 0, side: 'L', w: 20, r: 8, at: 5, id: 'l' })
  assert.equal(ev.side, 'L')
  assert.equal(s1.workout.entries[0].sets[0].done, false)
  assert.equal(C.sideUp(s1.workout.entries[0].sets[0]), 'R')
  assert.deepEqual(C.next(s1, 0, 0), [0, false])
  ;[s] = C.tick(s1, { ei: 0, si: 0, side: 'R', w: 20, r: 7, at: 6, id: 'r' })
  const row = s.workout.entries[0].sets[0]
  assert.equal(row.done, true)
  assert.equal(row.r, 15)
})

test('next goes through sets, then exercises, then the finish', () => {
  let s = started(squat(), { ...lunge(), perSide: undefined, sets: [set(20, 8)] })
  assert.deepEqual(C.next(s, 0, 0), [0, true])
  ;[s] = C.tick(s, { ei: 0, si: 0, w: 100, r: 5, at: 1, id: 'a' })
  ;[s] = C.tick(s, { ei: 0, si: 1, w: 100, r: 5, at: 2, id: 'b' })
  assert.deepEqual(C.next(s, 0, 1), [1, true])
  ;[s] = C.tick(s, { ei: 1, si: 0, w: 20, r: 8, at: 3, id: 'c' })
  assert.deepEqual(C.next(s, 1, 0), [2, true])
})

test('supersets take turns', () => {
  const a = { ...squat(), group: 'g' }
  const b = { id: 'pu', name: 'Pull-up', sets: [set(0, 8), set(0, 8)], group: 'g' }
  let s = started(a, b)
  ;[s] = C.tick(s, { ei: 0, si: 0, w: 100, r: 5, at: 1, id: 'a' })
  assert.deepEqual(C.next(s, 0, 0), [1, false])
  ;[s] = C.tick(s, { ei: 1, si: 0, w: 0, r: 8, at: 2, id: 'b' })
  assert.deepEqual(C.next(s, 1, 0), [0, true])
})

test('skipped sets are jumped', () => {
  const s = C.skip(started(squat()), 0, 0)
  assert.equal(C.setIndex(s, 0), 1)
})

test('the summary counts work sets, volume and records', () => {
  let s = started({ ...squat(), sets: [set(60, 10, { warmup: true }), set(100, 5), set(100, 5)] })
  ;[s] = C.tick(s, { ei: 0, si: 1, w: 102.5, r: 5, at: 1, id: 'a' })
  const sum = C.summary({ ...s.workout, start: 0 }, 60000)
  assert.equal(sum.sets, 1)
  assert.equal(sum.volume, 512.5)
  assert.deepEqual(sum.prs, ['Squat'])
  // duration: no start means none (start 0 is "unknown" on the wire)
  assert.equal(C.summary({ ...s.workout, start: 1 }, 60001).duration, 60)
  assert.deepEqual(C.progress(s), [1, 2])
})

test('weight steps stay on the grid', () => {
  assert.equal(C.stepWeight(60, 2.5, 1), 62.5)
  assert.equal(C.stepWeight(61, 2.5, 1), 62.5)
  assert.equal(C.stepWeight(61, 2.5, -1), 60)
  assert.equal(C.stepWeight(1, 2.5, -3), 0)
  assert.equal(C.stepReps(0, -1), 0)
  assert.equal(C.stepReps(998, 5), 999)
})

test('mixed units count in the workout\'s unit', () => {
  const lb = { id: 'x', name: 'Curl', sets: [set(100, 1, { done: true })], unit: 'lb' }
  const sum = C.summary(C.parseSnapshot({ active: { id: 'w', entries: [lb] } }).active, 0)
  assert.ok(Math.abs(sum.volume - 45.359237) < 1e-6)
})

test('the saved state round-trips through JSON', () => {
  const [s] = C.tick(started(squat()), { ei: 0, si: 0, w: 100, r: 5, at: 1, id: 'a' })
  assert.deepEqual(C.stateOf(JSON.parse(JSON.stringify(s))), s)
  assert.deepEqual(C.stateOf(null), C.emptyState())
  assert.deepEqual(C.stateOf({ pending: 'x' }).pending, {})
})

test('heart rate of a set: average and peak of what holds up', () => {
  assert.deepEqual(C.hrOf([120, 130, 0, 250, 140]), { avg: 130, max: 140 })
  assert.equal(C.hrOf([]), null)
  assert.equal(C.hrOf([0, 0]), null)
  // no reading: the event carries none
  const [, ev] = C.tick(started(squat()), { ei: 0, si: 0, w: 100, r: 5, at: 1, id: 'a', hr: null })
  assert.equal('hr' in ev, false)
})

test('the outbox keeps events until the server took them, in order', () => {
  let box = []
  box = C.enqueue(box, { id: 'a' })
  box = C.enqueue(box, null)
  box = C.enqueue(box, { id: 'b' })
  assert.deepEqual(C.settle(box, ['a']).map(e => e.id), ['b'])
  for (let i = 0; i < C.OUTBOX_MAX + 5; i++) box = C.enqueue(box, { id: 'x' + i })
  assert.equal(box.length, C.OUTBOX_MAX)
  assert.equal(box.at(-1).id, 'x' + (C.OUTBOX_MAX + 4))
  assert.match(C.makeId('ev', 1761743100000, () => 0.5), /^ev-[0-9a-z]+-[0-9a-z]+$/)
})

test('numbers as the watch shows them', async () => {
  const { fmt, clock, short } = await import('../lib/fmt.js')
  assert.equal(fmt(62.5), '62.5')
  assert.equal(fmt(60), '60')
  assert.equal(fmt(1.25), '1.25')
  assert.equal(fmt(null), '0')
  assert.equal(clock(3125), '52:05')
  assert.equal(clock(4000), '1:06:40')
  assert.equal(clock(-3), '0:00')
  assert.equal(short(12480), '12.5k')
  assert.equal(short(512.5), '513')
})

test('the watch speaks the app\'s language, close matches included', async () => {
  const { ours, setLang, t } = await import('../lib/i18n.js')
  assert.equal(ours('de-DE'), 'de')
  assert.equal(ours('pt_BR'), 'pt-BR')
  assert.equal(ours('zh-Hant'), 'zh-TW')
  assert.equal(ours('zh-CN'), 'zh')
  assert.equal(ours('ja-JP'), null)
  setLang('de')
  assert.equal(t('set_of', 2, 4), 'Satz 2 von 4')
  setLang('ja')
  assert.equal(t('done'), 'Fertig', 'an unknown language keeps the last one')
  setLang('en')
  assert.equal(t('set_of', 2, 4), 'Set 2 of 4')
  assert.equal(t('nope'), 'nope')
})

test('only an explicitly edited zero is sent as zero-load evidence', () => {
  const s = started(squat())
  assert.equal(C.tick(s, { ei: 0, si: 0, w: 0, r: 5, at: 1, id: 'a' })[1].zeroEntered, undefined)
  assert.equal(C.tick(s, { ei: 0, si: 0, w: 0, r: 5, at: 1, id: 'a', zeroEntered: true })[1].zeroEntered, true)
  assert.equal(C.tick(s, { ei: 0, si: 0, w: 5, r: 5, at: 1, id: 'a', zeroEntered: true })[1].zeroEntered, undefined)
})

test('an ADP tick names its row by sid and survives a reorder before delivery', () => {
  const bench = sid => ({ id: 'bench', name: 'Bench', adp: true, sets: [{ ...set(50, 8), sid }] })
  const e1 = bench('first')
  const e2 = bench('second')
  const s = started(e1, e2)
  const [next, ev] = C.tick(s, { ei: 1, si: 0, w: 50, r: 12, at: 1, id: 'a' })
  assert.equal(ev.sid, 'second')
  assert.equal(ev.exId, 'bench')
  assert.ok(next.pending['second|set'])
  const reordered = C.applySnapshot(next, snapOf({ active: workout('w1', e2, e1) }))
  assert.equal(reordered.workout.entries[0].sets[0].done, true)
  assert.equal(reordered.workout.entries[0].sets[0].r, 12)
  assert.equal(reordered.workout.entries[1].sets[0].done, false)
})

test('a visible non-ADP tick keeps its legacy positional shape', () => {
  const s = started({ ...squat(), sets: [{ ...set(100, 5), sid: 'x' }] })
  const [next, ev] = C.tick(s, { ei: 0, si: 0, w: 100, r: 5, at: 1, id: 'a' })
  assert.equal(ev.sid, undefined)
  assert.ok(next.pending['sq#0'])
})

test('an ADP tick carries a captured verified zero, nothing else', () => {
  const row = o => ({ ...set(0, 8), sid: 'z1', ...o })
  const adpEntry = sets => ({ id: 'pu', name: 'Pull-up', adp: true, sets })
  assert.equal(C.tick(started(adpEntry([row({ zeroIntent: true })])), { ei: 0, si: 0, w: 0, r: 8, at: 1, id: 'a' })[1].zeroEntered, true)
  assert.equal(C.tick(started(adpEntry([row()])), { ei: 0, si: 0, w: 0, r: 8, at: 1, id: 'b' })[1].zeroEntered, undefined)
  assert.equal(C.tick(started(adpEntry([{ ...set(5, 8), sid: 'z2', zeroIntent: true }])), { ei: 0, si: 0, w: 5, r: 8, at: 1, id: 'c' })[1].zeroEntered, undefined)
  assert.equal(C.tick(started({ id: 'pu', name: 'Pull-up', sets: [row({ zeroIntent: true })] }), { ei: 0, si: 0, w: 0, r: 8, at: 1, id: 'd' })[1].zeroEntered, undefined)
  assert.equal(C.tick(started(adpEntry([{ ...set(0, 8), zeroIntent: true }])), { ei: 0, si: 0, w: 0, r: 8, at: 1, id: 'e' })[1].zeroEntered, undefined)
  assert.equal(C.tick(started(adpEntry([row()])), { ei: 0, si: 0, w: 0, r: 8, at: 1, id: 'f', zeroEntered: true })[1].zeroEntered, true)
})

test('per-side captured zero is one limb only', () => {
  const entry = () => ({ id: 'lu', name: 'Lunge', adp: true, perSide: true, sets: [{ w: 0, r: 8, done: false, sid: 's1', sides: { L: { w: 0, r: 4, zeroIntent: true }, R: { w: 0, r: 4 } } }] })
  const s = started(entry())
  assert.equal(C.tick(s, { ei: 0, si: 0, side: 'L', w: 0, r: 4, at: 1, id: 'a' })[1].zeroEntered, true)
  assert.equal(C.tick(s, { ei: 0, si: 0, side: 'R', w: 0, r: 4, at: 1, id: 'b' })[1].zeroEntered, undefined)
  assert.equal(C.tick(s, { ei: 0, si: 0, w: 0, r: 8, at: 1, id: 'c' })[1].zeroEntered, undefined)
})

test('a wrist start copies its ready session ADP mode, false included', () => {
  for (const mode of [true, false]) {
    const s0 = C.applySnapshot(C.emptyState(), snapOf({ ready: { today: { routineIds: ['r'], name: 'Legs', entries: [squat()], adpTargetRirEnabled: mode } } }))
    assert.equal(s0.ready.today.adpTargetRirEnabled, mode)
    assert.equal(C.start(s0, s0.ready.today, { wid: 'watch-1', at: 10, id: 'st' })[1].adpTargetRirEnabled, mode)
  }
  const s0 = C.applySnapshot(C.emptyState(), snapOf({ ready: { today: null, others: [{ routineIds: ['o'], name: 'Other', entries: [squat()], adpTargetRirEnabled: false }] } }))
  assert.equal(s0.ready.others[0].adpTargetRirEnabled, false)
  assert.equal(C.start(s0, s0.ready.others[0], { wid: 'watch-2', at: 11, id: 'st-o' })[1].adpTargetRirEnabled, false)
})

test('a wrist start without ready ADP evidence omits the mode', () => {
  const s0 = C.applySnapshot(C.emptyState(), snapOf({ ready: { today: { routineIds: ['r'], name: 'Legs', entries: [squat()] } } }))
  assert.equal('adpTargetRirEnabled' in s0.ready.today, false)
  assert.equal('adpTargetRirEnabled' in C.start(s0, s0.ready.today, { wid: 'w', at: 10, id: 'st' })[1], false)
  for (const bad of [null, 0, 1, 'true', 'false', {}, []]) {
    const s = C.applySnapshot(C.emptyState(), snapOf({ ready: { today: { routineIds: ['r'], name: 'Legs', entries: [squat()], adpTargetRirEnabled: bad } } }))
    assert.equal('adpTargetRirEnabled' in s.ready.today, false)
    assert.equal('adpTargetRirEnabled' in C.start(s, s.ready.today, { wid: 'w', at: 10, id: 'st' })[1], false)
  }
  const [, legacy] = C.start(s0, { routineIds: ['r'], name: 'Legs', entries: s0.ready.today.entries }, { wid: 'w', at: 10, id: 'st2' })
  assert.equal('adpTargetRirEnabled' in legacy, false)
  // the queued start keeps its mode through a persisted reload and a failed retry
  const withMode = C.applySnapshot(C.emptyState(), snapOf({ ready: { today: { routineIds: ['r'], name: 'Legs', entries: [squat()], adpTargetRirEnabled: false } } }))
  let box = C.enqueue([], C.start(withMode, withMode.ready.today, { wid: 'watch-1', at: 10, id: 'st' })[1])
  box = JSON.parse(JSON.stringify(box))
  assert.equal(box[0].adpTargetRirEnabled, false)
  box = C.settle(C.enqueue(box, { id: 'later' }), ['nope'])
  assert.equal(box[0].adpTargetRirEnabled, false)
})
