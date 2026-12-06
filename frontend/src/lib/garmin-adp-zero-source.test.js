// The Garmin watch's side of ADP's zero-load proof (zeroEntered): a weight the lifter stepped to
// numeric 0 on the set page, or a verified zero displayed for that exact open row.
// A default/missing 0 or a clamped no-op is not evidence. These are source and wire-model tests,
// while source/CoreTest.mc holds the native case for the simulator.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EV_KEYS, GarminWatch, pack, unpack } from '../../garmin/test/watch-model.mjs'

const frontend = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (...p) => readFileSync(join(frontend, ...p), 'utf8')
const mc = f => read('garmin', 'source', f).replace(/\/\/.*$/gm, '')
const core = mc('Core.mc')
const actions = mc('Actions.mc')
const views = mc('Views.mc')

describe('the Garmin watch sends zeroEntered only with actual zero evidence', () => {
  it('keeps existing event positions, so old outboxes and snapshots still read', () => {
    const m = core.match(/const EV_KEYS = \[([^\]]+)\]/)
    expect(m[1].split(',').map(s => s.trim().replace(/"/g, ''))).toEqual(EV_KEYS)
    // Personal22's blankR keeps the released 19th place; ADP's fields are appended after it
    expect(EV_KEYS[19]).toBe('blankR')
    expect(EV_KEYS.slice(20)).toEqual(['zeroEntered', 'unit'])
    // the fields before it keep their places (PLACES and the pair encoding in Core.mc)
    expect(EV_KEYS.slice(0, 9)).toEqual(['id', 'type', 'at', 'wid', 'exId', 'entryIdx', 'setIdx', 'w', 'r'])
    expect(EV_KEYS[16]).toBe('restEnd')
  })

  it('tickAt writes the proof only when it was passed and the weight is numeric zero', () => {
    expect(core).toMatch(/function tickZero\(s, pos, si, side, w, r, sec, hr\) \{\s*return tickAt\(s, pos, si, side, w, r, sec, hr, \[nowMs\(\), null, true\]\);/)
    expect(core).toMatch(/var zeroEntered = when\.size\(\) > 2 && isTrue\(when\[2\]\) && isNum\(w\) && w == 0\.0;/)
    expect(core).toMatch(/if \(zeroEntered\) \{ ev\["zeroEntered"\] = true; \}/)
    // a pending tick keeps the proof too (the full outbox's set waits there, Core.refill)
    expect(core).toMatch(/var pending = \[w, r, pat, sec\];\s*if \(blank\) \{ pending\.add\(true\); \} else if \(zeroEntered\) \{ pending\.add\(null\); \}\s*if \(zeroEntered\) \{ pending\.add\(true\); \}/)
    expect(core).toMatch(/"zeroEntered" => \(isTrue\(pAt\(t, 5\)\) && isNum\(pAt\(t, 0\)\) && pAt\(t, 0\) == 0\.0\) \? true : null/)
    expect(core).toMatch(/var newTick = had != null && !pendingCorrection\(e, had\);/)
    expect(core).toMatch(/if \(!pendingCorrection\(null, pv\[k\]\)\) \{ ticks \+= 1; \}/)
  })

  it('tracks a changed draft step, resets it on a new row, side or unit, and clears it on a positive weight', () => {
    expect(views).toMatch(/var zeroEntered = false;/)
    expect(views).toMatch(/if \(k\.equals\(key\) && Core\.same\(unit, shown\)\) \{/)
    expect(views).toMatch(/\} else \{\s*repsEdited = false;\s*key = k;\s*stableKey = null;\s*w = ww;\s*weightEdited = false;\s*zeroEntered = false;\s*unit = shown;/)
    expect(views).toMatch(/if \(!repsEdited\) \{\s*r = hideReps && rr == null \? 0\.0 : rr;\s*blankR = hideReps;/)
    // only a real change of the weight can set the proof; a clamped no-op keeps what it had
    expect(views).toMatch(/var next = Core\.stepWeight\(w, Core\.stepOf\(G\.state, e\), steps\);\s*if \(next != w\) \{\s*zeroEntered = w != null && w > 0 && next != null && next == 0\.0;\s*weightEdited = zeroEntered \|\| next > 0;\s*\}\s*w = next;/)
    // and Done hands it to the real tick only while the draft is still a numeric zero
    expect(views).toMatch(/Actions\.tick\(c\[0\], c\[1\], c\[4\], w, blankR \? null : r, null, Core\.toF\(e\["restSec"\]\), zeroEntered && w != null && w == 0\.0\);/)
  })

  it.each([
    [{ w: 0, r: 8, zeroIntent: true }, 0, true],
    [{ w: 0, r: 8 }, 0, false],
    [{ w: 0, r: 8, zeroIntent: true, done: true }, 0, false],
    [{ w: 0, r: 8, zeroIntent: true }, 5, false],
  ])('requires numeric zero and evidence from the exact open row (%j, %s)', (row, weight, expected) => {
    const watch = new GarminWatch({ radio: { transmit () {} }, now: () => 1000 })
    watch.s.w = { id: 'w', unit: 'kg', count: 1, cur: 0, entries: [{ id: '0017', i: 0, name: 'x', sets: [
      { sid: 'other', w: 0, r: 8, zeroIntent: true },
      { sid: 'actual', ...row },
    ] }] }
    const ev = watch.tick(0, 1, weight, 8)
    expect(ev.sid).toBe('actual')
    expect(ev.zeroEntered === true).toBe(expected)
    expect(unpack(pack(ev)).zeroEntered === true).toBe(expected)
  })

  it('threads the proof through Actions.tick into the event, with the old fields intact', () => {
    expect(actions).toMatch(/function tick\(pos, si, side, w, r, sec, restSec, zeroEntered\)/)
    expect(actions).toMatch(/var hr = Workout\.hrForSet\(\);/)
    expect(actions).toMatch(/var ev = zeroEntered \? Core\.tickZero\(s, pos, si, side, w, r, sec, hr\) : Core\.tick\(s, pos, si, side, w, r, sec, hr\);/)
    // a hold logs its set without the proof; the other tick fields are untouched
    expect(actions).toMatch(/tick\(pos, si, at\[2\], w != null && w > 0 \? w : null, null, sec\.toFloat\(\), Core\.toF\(e\["restSec"\]\), false\);/)
    expect(core).toMatch(/ev\["w"\] = w;/)
    expect(core).toMatch(/ev\["r"\] = r;/)
    expect(core).toMatch(/ev\["sec"\] = sec;/)
    expect(core).toMatch(/ev\["side"\] = oneSide;/)
  })

  it('carries the proof through the packed outbox and the pending tick, and never invents it', () => {
    const ev = { id: 'e', type: 'setDone', at: 1000, wid: 'w', exId: '0017', entryIdx: 0, setIdx: 0, w: 0, r: 8, zeroEntered: true }
    expect(unpack(pack(ev))).toMatchObject({ w: 0, r: 8, zeroEntered: true })
    const plain = { ...ev }
    delete plain.zeroEntered
    expect(unpack(pack(plain))).not.toHaveProperty('zeroEntered')

    const stepped = new GarminWatch({ radio: { transmit () {} }, now: () => 1000 })
    stepped.s.w = { id: 'w', unit: 'kg', count: 1, cur: 0, entries: [{ id: '0017', i: 0, name: 'x', sets: [{ w: 0, r: 8 }] }] }
    expect(stepped.tick(0, 0, 0, 8, { zero: true })).toMatchObject({ w: 0, r: 8, zeroEntered: true })
    expect(stepped.s.p['e0:0017#0']).toEqual([0, 8, 1000, null, null, true, 'kg'])

    const ordinary = new GarminWatch({ radio: { transmit () {} }, now: () => 1000 })
    ordinary.s.w = { id: 'w', unit: 'kg', count: 1, cur: 0, entries: [{ id: '0017', i: 0, name: 'x', sets: [{ w: 0, r: 8 }] }] }
    expect(ordinary.tick(0, 0, 0, 8)).not.toHaveProperty('zeroEntered')
    expect(ordinary.s.p['e0:0017#0']).toEqual([0, 8, 1000, null, null, null, 'kg'])
  })
})

it('does not treat old corrections as new ticks or invent proof; keeps proof across corrections', () => {
  const watch = new GarminWatch({ radio: { transmit () {} }, now: () => 1000 })
  watch.s.w = { id: 'w', unit: 'kg', count: 1, cur: 0, entries: [{ id: '0017', i: 0, name: 'x', sets: [{ w: 0, r: 8, done: true }] }] }
  const k = 'e0:0017#0'
  watch.s.p[k] = [0, 8, 999, null, true]
  const legacy = watch.fix(0, 0, 0, 9)
  expect(legacy).not.toHaveProperty('zeroEntered')
  expect(legacy).not.toHaveProperty('w')
  expect(legacy).not.toHaveProperty('unit')
  // the legacy correction at [4] is not a blank; the appended [7] marks it as a correction
  expect(watch.s.p[k][4]).toBeNull()
  expect(watch.s.p[k][7]).toBe(true)
  expect(watch.fix(0, 0, 0, 9, { zero: true }).zeroEntered).toBe(true)
  expect(watch.s.p[k].slice(4)).toEqual([null, true, 'kg', true])
  expect(watch.fix(0, 0, 0, 10).zeroEntered).toBe(true)
  expect(watch.fix(0, 0, 5, 10)).not.toHaveProperty('zeroEntered')
  expect(watch.s.p[k].slice(4)).toEqual([null, null, 'kg', true])
  watch.tick(0, 0, 0, 8, { zero: true })
  expect(watch.fix(0, 0, 0, 9).zeroEntered).toBe(true)
  expect(watch.s.p[k].slice(4)).toEqual([null, true, 'kg'])
})

it('reads released Personal22 blank and upstream correction pending tuples apart', () => {
  const watch = new GarminWatch({ radio: { transmit () {} }, now: () => 1000 })
  watch.s.w = { id: 'w', unit: 'kg', count: 1, cur: 0, entries: [{ id: '0017', i: 0, name: 'x', sets: [{ w: 60, r: 0, done: true }] }] }
  const k = 'e0:0017#0'
  // Personal22: blank at [4], r=0. It is still a new tick, not a correction.
  watch.s.p[k] = [60, 0, 999, null, true]
  expect(watch.fix(0, 0, 65, 0, { repsEdited: false })).toMatchObject({ w: 65, r: 0, blankR: true, unit: 'kg' })
  expect(watch.fix(0, 0, 60, 8)).not.toHaveProperty('blankR')
  expect(watch.s.p[k][7]).toBeUndefined()
  // upstream: correction at [4] with its reps. The appended [7] keeps it out of the count.
  watch.s.p[k] = [70, 6, 999, null, true]
  expect(watch.fix(0, 0, 70, 7)).not.toHaveProperty('blankR')
  expect(watch.s.p[k][7]).toBe(true)
})

it('keeps the shown zero when the phone first gives a corrected row its SID', () => {
  const watch = new GarminWatch({ radio: { transmit () {} }, now: () => 1000 })
  const snapshot = row => ({ active: { id: 'w', unit: 'kg', entries: [{ id: 'lift', sets: [row] }] } })
  watch.applySnapshot(snapshot({ w: 60, r: 0, done: true, at: 900 }))
  expect(watch.fix(0, 0, 65, 0, { repsEdited: false })).not.toHaveProperty('r')
  watch.applySnapshot(snapshot({ sid: 'row', w: 60, r: 8, hideR: true }))
  expect(watch.entryAt(0).sets[0]).toMatchObject({ sid: 'row', w: 65, r: 0, done: true })
  expect(watch.fix(0, 0, 67.5, 0, { repsEdited: false })).not.toHaveProperty('r')
})

it('reads released Personal22 and upstream packed outboxes at their old places, then the appended fields', () => {
  const base = ['d', 'setDone', 7, 'w', 'x', 0, 1, 50, 5]
  expect(unpack(base)).toMatchObject({ exId: 'x', w: 50, r: 5 })
  const personal = [...base, null, null, null, null, null, null, null, null, null, null, true]
  expect(unpack(personal)).toMatchObject({ blankR: true })
  expect(unpack(personal)).not.toHaveProperty('zeroEntered')
  const sparse = [...base, -19, true]
  expect(unpack(sparse)).toMatchObject({ blankR: true })
  const newer = [...base, -19, true, -20, true, -21, 'kg', -22, false]
  expect(unpack(newer)).toMatchObject({ blankR: true, zeroEntered: true, unit: 'kg' })
})

it('preserves the captured load when a newer snapshot changes the display unit', () => {
  const watch = new GarminWatch({ radio: { transmit () {} }, now: () => 1000 })
  const snap = unit => ({ unit, active: { id: 'w', unit, count: 1, cur: 0,
    entries: [{ id: '0017', i: 0, name: 'x', sets: [{ w: 50, r: 8, done: false }] }] } })
  watch.applySnapshot(snap('kg'))
  const ev = watch.tick(0, 0, 100, 8)
  expect(ev.unit).toBe('kg')
  watch.applySnapshot(snap('lb'))
  expect(watch.entryAt(0).sets[0].w).toBeCloseTo(100 / 0.45359237, 6)
  expect(watch.s.p['e0:0017#0'][6]).toBe('kg')
  expect(watch.fix(0, 0, 225, 8).unit).toBe('lb')
})

it.each([70, 0])('does not relabel a legacy unitless pending load on a rep-only correction: %i', load => {
  const watch = new GarminWatch({ radio: { transmit () {} }, now: () => 1000 })
  const snap = unit => ({ unit, active: { id: 'w', unit, count: 1, cur: 0,
    entries: [{ id: '0017', i: 0, name: 'x', sets: [{ w: 50, r: 8, done: false }] }] } })
  watch.applySnapshot(snap('kg'))
  watch.s.p['e0:0017#0'] = [load, 5, 900, null]
  watch.applySnapshot(snap('lb'))
  expect(watch.entryAt(0).sets[0].w).toBe(load)
  const ev = watch.fix(0, 0, load, 6)
  expect(ev).not.toHaveProperty('w')
  expect(ev).not.toHaveProperty('unit')
  expect(ev.r).toBe(6)
  expect(watch.entryAt(0).sets[0].w).toBe(load)
  expect(watch.s.p['e0:0017#0'][0]).toBe(load)
  expect(watch.s.p['e0:0017#0'].length <= 6 || watch.s.p['e0:0017#0'][6] == null).toBe(true)
  const typed = watch.fix(0, 0, 75, 6)
  expect(typed.w).toBe(75)
  expect(typed.unit).toBe('lb')
  expect(watch.entryAt(0).sets[0].w).toBe(75)
  expect(watch.s.p['e0:0017#0'][6]).toBe('lb')
})
