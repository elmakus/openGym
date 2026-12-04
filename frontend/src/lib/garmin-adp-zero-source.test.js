// The Garmin watch's side of ADP's zero-load proof (zeroEntered): a weight the lifter stepped to
// numeric 0 on the set page, not a default/missing 0 and not a clamped no-op. Nobody here can run
// Monkey C (no Connect IQ SDK), so the event path is read from the sources and the wire model,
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

describe('the Garmin watch sends zeroEntered only for a stepped zero', () => {
  it('keeps the new event field last, so old outboxes and snapshots still read', () => {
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
    expect(core).toMatch(/s\["p"\]\[pkey\(e, pos, si, oneSide\)\] = zeroEntered \? \[w, r, pat, sec, false, true\] : \[w, r, pat, sec\];/)
    expect(core).toMatch(/"zeroEntered" => \(t\.size\(\) > 5 && isTrue\(t\[5\]\) && isNum\(t\[0\]\) && t\[0\] == 0\.0\) \? true : null/)
    expect(core).toMatch(/had != null && \(had\.size\(\) == 4 \|\| !isTrue\(had\[4\]\)\)/)
    expect(core).toMatch(/pv\[k\]\.size\(\) == 4 \|\| !isTrue\(pv\[k\]\[4\]\)/)
  })

  it('tracks a changed draft step, resets it on a new row or side, and clears it on a positive weight', () => {
    expect(views).toMatch(/var zeroEntered = false;/)
    // load is the draft's lifecycle: a new key is a new row/side (keys carry the side)
    expect(views).toMatch(/key = k;\s*w = ww;\s*r = rr;\s*zeroEntered = false;/)
    // only a real change of the weight can set the proof; a clamped no-op keeps what it had
    expect(views).toMatch(/var next = Core\.stepWeight\(w, Core\.stepOf\(G\.state, e\), steps\);\s*if \(next != w\) \{ zeroEntered = w != null && w > 0 && next != null && next == 0\.0; \}\s*w = next;/)
    // and Done hands it to the real tick only while the draft is still a numeric zero
    expect(views).toMatch(/Actions\.tick\(c\[0\], c\[1\], c\[4\], w, r, null, Core\.toF\(e\["restSec"\]\), zeroEntered && w != null && w == 0\.0\);/)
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
  expect(watch.fix(0, 0, 0, 9)).not.toHaveProperty('zeroEntered')
  expect(watch.s.p[k][4]).toBe(true)
  expect(watch.s.p[k][5]).toBeNull()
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
