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
    expect(EV_KEYS[19]).toBe('zeroEntered')
    expect(EV_KEYS[20]).toBe('unit')
    // the fields before it keep their places (PLACES and the pair encoding in Core.mc)
    expect(EV_KEYS.slice(0, 9)).toEqual(['id', 'type', 'at', 'wid', 'exId', 'entryIdx', 'setIdx', 'w', 'r'])
    expect(EV_KEYS[16]).toBe('restEnd')
  })

  it('tickAt writes the proof only when it was passed and the weight is numeric zero', () => {
    expect(core).toMatch(/function tickZero\(s, pos, si, side, w, r, sec, hr\) \{\s*return tickAt\(s, pos, si, side, w, r, sec, hr, \[nowMs\(\), null, true\]\);/)
    expect(core).toMatch(/var zeroEntered = when\.size\(\) > 2 && isTrue\(when\[2\]\) && isNum\(w\) && w == 0\.0;/)
    expect(core).toMatch(/if \(zeroEntered\) \{ ev\["zeroEntered"\] = true; \}/)
    // a pending tick keeps the proof too (the full outbox's set waits there, Core.refill)
    expect(core).toMatch(/s\["p"\]\[pk\] = zeroEntered \? \[w, r, pat, sec, false, true\] : \[w, r, pat, sec\];/)
    expect(core).toMatch(/"zeroEntered" => \(t\.size\(\) > 5 && isTrue\(t\[5\]\) && isNum\(t\[0\]\) && t\[0\] == 0\.0\) \? true : null/)
    expect(core).toMatch(/had != null && \(had\.size\(\) == 4 \|\| !isTrue\(had\[4\]\)\)/)
    expect(core).toMatch(/pv\[k\]\.size\(\) == 4 \|\| !isTrue\(pv\[k\]\[4\]\)/)
  })

  it('tracks a changed draft step, resets it on a new row or side, and clears it on a positive weight', () => {
    expect(views).toMatch(/var zeroEntered = false;/)
    // load is the draft's lifecycle: a new key is a new row/side (keys carry the side)
    expect(views).toMatch(/key = k;\s*stableKey = null;\s*w = ww;\s*r = hideReps && rr == null \? 0\.0 : rr;\s*blankR = hideReps;\s*repsEdited = false;\s*zeroEntered = false;/)
    // only a real change of the weight can set the proof; a clamped no-op keeps what it had
    expect(views).toMatch(/var next = Core\.stepWeight\(w, Core\.stepOf\(G\.state, e\), steps\);\s*if \(next != w\) \{ zeroEntered = w != null && w > 0 && next != null && next == 0\.0; \}\s*w = next;/)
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
    expect(stepped.s.p['e0:0017#0']).toEqual([0, 8, 1000, null, false, true, 'kg'])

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
  expect(watch.s.p[k][4]).toBe(true)
  expect(watch.s.p[k][5]).toBeUndefined()
  expect(watch.fix(0, 0, 0, 9, { zero: true }).zeroEntered).toBe(true)
  expect(watch.s.p[k].slice(4)).toEqual([true, true, 'kg'])
  expect(watch.fix(0, 0, 0, 10).zeroEntered).toBe(true)
  expect(watch.fix(0, 0, 5, 10)).not.toHaveProperty('zeroEntered')
  expect(watch.s.p[k].slice(4)).toEqual([true, null, 'kg'])
  watch.tick(0, 0, 0, 8, { zero: true })
  expect(watch.fix(0, 0, 0, 9).zeroEntered).toBe(true)
  expect(watch.s.p[k].slice(4)).toEqual([false, true, 'kg'])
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
