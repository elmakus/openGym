// @vitest-environment happy-dom
import { describe, expect, it, beforeEach } from 'vitest'
import { convertWeight } from './units.js'

// ADP facts captured by the phone's own live surfaces (the Lock Screen, Android's notification):
// the card carries the numbers it shows and the set's stable id, and a late tap applies those
// facts, never today's recommendation. A legacy tap with no evidence stays conservative.
const L = await import('./live-activity.js')

const set = (over = {}) => ({ w: 60, r: 8, done: false, ...over })
const entry = (id, sets, over = {}) => ({ id, target: { mode: 'reps', restSec: 120 }, planned: { policy: 'adp' }, sets, ...over })
const S = (active, over = {}) => ({ unit: 'kg', restSec: 90, accent: 'lime', effort: 'rir', active, ...over })

describe('ADP live snapshot', () => {
  it('carries the stored numbers, explicit zero and stable sid only for ADP sets', () => {
    const A = { id: 'w1', cur: 0, entries: [entry('0017', [
      set({ sid: 's1', w: 30 }),
      set({ sid: 's2', w: 0, r: 8, adpZero: true, weightOrigin: 'manual' }),
      set({ sid: 's3', w: 20 }),
    ])] }
    const live = L.buildLiveActivity(S(A))
    expect(live.state.cur).toMatchObject({ sid: 's1', adp: { w: 30, r: 8, u: 'kg', e: true } })
    expect(live.state.cur.adp).not.toHaveProperty('z')
    expect(live.state.ahead[0]).toMatchObject({ sid: 's2', adp: { w: 0, r: 8, u: 'kg', e: true, z: true } })
    // The third carried set has no − + list, but still has the numbers Log set needs.
    expect(live.state.ahead[1]).toMatchObject({ sid: 's3', adp: { w: 20, r: 8 } })
    expect(live.state.ahead[1].adj).toBeUndefined()

    const plain = { ...A, entries: [{ ...A.entries[0], planned: { policy: 'double' } }] }
    expect(L.buildLiveActivity(S(plain)).state.cur.adp).toBeUndefined()
  })

  it('does not invent the other limb of a per-side set', () => {
    const side = (over = {}) => ({ w: 20, r: 4, done: false, ...over })
    const paired = set({ sid: 'p', w: 20, r: 8, sides: { L: side(), R: side() } })
    const A = { id: 'w1', cur: 0, entries: [entry('0190', [paired], { target: { mode: 'reps', side: true } })] }
    expect(L.buildLiveActivity(S(A)).state.cur.adp).toMatchObject({
      u: 'kg', e: true, side: 'L',
      L: { w: 20, r: 4 }, R: { w: 20, r: 4 },
    })
    const missing = { ...paired, sides: { L: side(), R: { w: 20, done: false } } }
    const B = { ...A, entries: [entry('0190', [missing], { target: { mode: 'reps', side: true } })] }
    expect(L.buildLiveActivity(S(B)).state.cur.adp).toMatchObject({L:{w:20,r:4},R:{w:20}})
    expect(L.buildLiveActivity(S(B)).state.cur.adp.R).not.toHaveProperty('r')
  })

  it('stays inside the 4 KB budget with a full ADP card', () => {
    const long = 'ท่าบริหารกล้ามเนื้อที่ยาวมากเป็นพิเศษ'.repeat(3)
    const A = { id: 'w3', cur: 0, entries: Array.from({ length: 10 }, (_, k) => entry('x' + k, Array.from({ length: 4 }, (_, i) => set({ sid: `s${k}-${i}`, w: 123.4567, r: 12 })), { target: { name: long + k, mode: 'reps' } })) }
    const live = L.buildLiveActivity(S(A))
    expect(new TextEncoder().encode(JSON.stringify(live)).length).toBeLessThanOrEqual(3600)
  })
})

describe('ADP live event identity', () => {
  const A = () => ({ id: 'w1', cur: 0, entries: [entry('0025', [
    set({ sid: 'a', w: 60 }), set({ sid: 'b', w: 62.5 }),
  ])] })
  let state, calls, unbind
  const getState = () => ({ S: state })
  beforeEach(() => {
    localStorage.clear(); L._resetLiveActivity(); state = S(A()); calls = []
    unbind = L.bindLiveActions({ setDone: (idx, i, opts) => { calls.push([idx, i, opts]) } })
  })

  it('acknowledges but does not tick an intentionally unticked set from an older card', () => {
    Object.assign(state.active.entries[0].sets[0], { at: 60, eat: 100 })
    const event = { id: 'old', type: 'setDone', wid: 'w1', sid: 'a', at: 50 }
    expect(L.applyLiveEvents([event], getState)).toEqual(['old'])
    expect(calls).toEqual([])
    L.applyLiveEvents([{ ...event, id: 'new', at: 101 }], getState)
    expect(calls).toHaveLength(1)
  })

  it('ticks only the non-stale open limb of a captured ADP pair', () => {
    state.active.entries[0].sets[0] = set({ sid: 'a', sides: {
      L: { w: 20, r: 8, done: false, eat: 100 },
      R: { w: 20, r: 8, done: false },
    } })
    L.applyLiveEvents([{ id: 'pair', type: 'setDone', wid: 'w1', sid: 'a', at: 50,
      adp: { L: { w: 20, r: 8 }, R: { w: 20, r: 8 } } }], getState)
    expect(calls).toHaveLength(1)
    expect(calls[0][2].sides).toEqual(['R'])
  })

  it('finds a set by sid after the rows moved, not by the old position', () => {
    state.active.entries[0].sets.reverse()
    L.applyLiveEvents([{ id: 'e1', type: 'setDone', wid: 'w1', sid: 'b', entryIdx: 0, setIdx: 1, at: 5 }], getState)
    expect(calls).toHaveLength(1)
    expect(calls[0].slice(0, 2)).toEqual([0, 0])
    expect(calls[0][2].at).toBe(5)
  })

  it('drops a removed sid instead of ticking the row now at that position', () => {
    L.applyLiveEvents([{ id: 'e1', type: 'setDone', wid: 'w1', sid: 'gone', entryIdx: 0, setIdx: 0, at: 5 }], getState)
    expect(calls).toEqual([])
  })

  it('drops a sid that belongs to another exercise or occurs twice', () => {
    state.active.entries.push(entry('0017', [set({ sid: 'other' })]))
    L.applyLiveEvents([{ id: 'e1', type: 'setDone', wid: 'w1', sid: 'a', exId: '0017', entryIdx: 1, setIdx: 0, at: 5 }], getState)
    expect(calls).toEqual([])
    state.active.entries[1].sets[0].sid = 'a'
    L.applyLiveEvents([{ id: 'e2', type: 'setDone', wid: 'w1', sid: 'a', exId: '0025', entryIdx: 0, setIdx: 0, at: 6 }], getState)
    expect(calls).toEqual([])
  })

  it('finds the set to adjust by sid after the rows moved', () => {
    state.active.entries[0].sets.reverse()
    const withStore = () => ({ S: state, update: fn => fn(state) })
    L.applyLiveEvents([{ id: 'e1', type: 'adjust', wid: 'w1', sid: 'a', entryIdx: 0, setIdx: 0, field: 'w', value: 70 }], withStore)
    expect(state.active.entries[0].sets[1]).toMatchObject({ w: 70, weightOrigin: 'manual' })
    expect(state.active.entries[0].sets[0]).toMatchObject({ w: 62.5 })
  })

  it('still takes a legacy event with no sid at its position', () => {
    L.applyLiveEvents([{ id: 'e1', type: 'setDone', wid: 'w1', exId: '0025', entryIdx: 0, setIdx: 1, at: 5 }], getState)
    expect(calls.map(c => c.slice(0, 2))).toEqual([[0, 1]])
  })

  it('the in-app card log carries the same stable facts', () => {
    expect(L.liveActionEvent('log', state)).toMatchObject({
      type: 'setDone', sid: 'a', effort: true, adp: { w: 60, r: 8, u: 'kg', e: true },
    })
  })

  it('hands a captured snapshot to the screen atomically, with logging-time Effort', () => {
    const adp = { w: 62.5, r: 8, u: 'kg', e: false }
    L.applyLiveEvents([{ id: 'e1', type: 'setDone', wid: 'w1', sid: 'b', at: 5, effort: false, adp }], getState)
    expect(calls[0][2].effort).toBe(false)
    expect(calls[0][2].beforeTick).toBeTypeOf('function')
    calls[0][2].beforeTick(state, undefined)
    expect(state.active.entries[0].sets[1]).toMatchObject({ w: 62.5, r: 8, adpReps: { manual: true } })
  })
})

describe('applying ADP live facts', () => {
  const active = (row, over = {}) => ({ active: { id: 'w1', entries: [entry('0017', [row], over)] } })

  it('writes the captured zero as proof only when it was explicit', () => {
    const s = active({ sid: 's', w: 20, r: 8, done: false, adpWeight: { before: 20, after: 0 } })
    L.applyLiveSnapshot(s, 0, 0, { w: 0, r: 8, u: 'kg', e: true, z: true })
    expect(s.active.entries[0].sets[0]).toMatchObject({ w: 0, r: 8, adpZero: true })
    const t = active({ sid: 's', w: 20, r: 8, done: false, adpWeight: { before: 20, after: 0 } })
    L.applyLiveSnapshot(t, 0, 0, { w: 0, r: 8, u: 'kg', e: true })
    expect(t.active.entries[0].sets[0]).toMatchObject({ w: 0, r: 8 })
    expect(t.active.entries[0].sets[0]).not.toHaveProperty('adpZero')
  })

  it('a missing weight proves nothing and invents no reps or effort', () => {
    const s = active({ sid: 's', w: 0, r: 8, done: false, adpZero: true })
    L.applyLiveSnapshot(s, 0, 0, null)
    const row = s.active.entries[0].sets[0]
    expect(row).toMatchObject({ w: 0, r: 8, adpUnverified: true })
    expect(row).not.toHaveProperty('adpZero')
    expect(row).not.toHaveProperty('adpReps')
    expect(row).not.toHaveProperty('adpEffort')
  })

  it('writes each factual side separately and leaves a completed limb alone', () => {
    const s = active({
      sid: 'p', w: 20, r: 8, done: false,
      sides: { L: { w: 20, r: 4, done: true }, R: { w: 20, r: 4, done: false, adpZero: true } },
    }, { target: { mode: 'reps', side: true } })
    L.applyLiveSnapshot(s, 0, 0, { u: 'kg', e: true, side: 'R', L: { w: 20, r: 4 }, R: { w: 0, r: 4, z: true } }, 'R')
    const row = s.active.entries[0].sets[0]
    expect(row.sides.L).toEqual({ w: 20, r: 4, done: true })
    expect(row.sides.R).toMatchObject({ w: 0, r: 4, adpZero: true })
    expect(row).toMatchObject({ w: 20, r: 8 })
  })

  it('converts a captured profile-unit weight if the profile switched meanwhile', () => {
    const s = { unit: 'lb', active: { id: 'w1', entries: [entry('0017', [{ sid: 's', w: 220.5, r: 8, done: false }])] } }
    L.applyLiveSnapshot(s, 0, 0, { w: 100, r: 8, u: 'kg' })
    expect(s.active.entries[0].sets[0].w).toBe(convertWeight(100, 'kg', 'lb'))
  })

  it('converts a per-side limb from the snapshot root unit', () => {
    const side = w => ({ w, r: 4, done: false })
    const s = { unit: 'lb', active: { id: 'w1', entries: [entry('0017', [{ sid: 'p', w: 100, r: 8, done: false, sides: { L: side(100), R: side(100) } }], { target: { mode: 'reps', side: true } })] } }
    L.applyLiveSnapshot(s, 0, 0, { u: 'kg', e: true, side: 'R', L: { w: 100, r: 4 }, R: { w: 100, r: 4 } }, 'R')
    expect(s.active.entries[0].sets[0].sides.L.w).toBe(100)
    expect(s.active.entries[0].sets[0].sides.R.w).toBe(convertWeight(100, 'kg', 'lb'))
  })

  it('leaves a completed row untouched', () => {
    const done = { sid: 's', w: 60, r: 8, done: true, adpZero: false }
    const s = active(done)
    L.applyLiveSnapshot(s, 0, 0, { w: 0, r: 10, u: 'kg', z: true })
    expect(s.active.entries[0].sets[0]).toEqual(done)
  })
})

it('captures deliberate zero prescriptions and excludes incomplete positive legacy facts', () => {
  const a = { id: 'w', entries: [entry('0017', [set({sid: 'z', w: 0, adpZero: true})])] }
  expect(L.adpLiveSnapshot(S(a), a, 0, 0)).toMatchObject({ w: 0, z: true })
  const s = S({ id: 'w', entries: [entry('0017', [set({sid: 'p', w: 30})])] })
  L.applyLiveSnapshot(s, 0, 0, null)
  expect(s.active.entries[0].sets[0]).toMatchObject({w: 30, adpUnverified: true})
  L.applyLiveSnapshot(s, 0, 0, {w: 25, r: 8, u: 'kg'})
  expect(s.active.entries[0].sets[0]).not.toHaveProperty('adpUnverified')
})

describe('delayed ADP adjustments retain the captured meaning', () => {
  const state = () => S({id:'w', entries:[entry('0017',[set({sid:'a',w:100,r:8})])]}, {unit:'lb',effort:'rir'})
  beforeEach(() => { localStorage.clear(); L._resetLiveActivity() })
  it('converts the stored weight from the source unit before applying it', () => {
    const s = state()
    const ev = {id:'w',type:'adjust',wid:'w',sid:'a',field:'w',value:50,unit:'kg'}
    L.applyLiveEvents([ev], () => ({S:s,update:fn=>fn(s)}))
    expect(s.active.entries[0].sets[0].w).toBe(convertWeight(50,'kg','lb'))
  })
  it('does not reinterpret an RPE step as RIR after a setting change', () => {
    const s = state()
    L.applyLiveEvents([{id:'e',type:'adjust',wid:'w',sid:'a',field:'e',value:8,scale:'rpe'}], () => ({S:s,update:fn=>fn(s)}))
    expect(s.active.entries[0].sets[0]).toMatchObject({rpe:8})
    expect(s.active.entries[0].sets[0]).not.toHaveProperty('rir')
  })
  it('does not adjust a different limb when the intended one was completed meanwhile', () => {
    const s = state()
    s.active.entries[0].sets[0].sides = {L:{w:100,r:4,done:true},R:{w:80,r:4,done:false}}
    L.applyLiveEvents([{id:'e',type:'adjust',wid:'w',sid:'a',field:'w',value:50,unit:'kg',side:'L'}], () => ({S:s,update:fn=>fn(s)}))
    expect(s.active.entries[0].sets[0].sides.R.w).toBe(80)
  })
  it('uses the rating captured on the card, including a cleared rating', () => {
    const s = state()
    const row = s.active.entries[0].sets[0]
    row.rir=3
    L.applyLiveSnapshot(s,0,0,{w:100,r:8,u:'lb',f:'rpe',v:8})
    expect(row).toMatchObject({rpe:8})
    expect(row).not.toHaveProperty('rir')
    L.applyLiveSnapshot(s,0,0,{w:100,r:8,u:'lb',v:-1})
    expect(s.active.entries[0].sets[0]).not.toHaveProperty('rpe')
  })
  it('rejects an explicitly malformed sid rather than silently using the old position', () => {
    const s = state()
    const calls = []
    L.bindLiveActions({setDone:(...args)=>calls.push(args)})
    L.applyLiveEvents([{id:'bad',type:'setDone',wid:'w',sid:'bad sid',exId:'0017',entryIdx:0,setIdx:0}],()=>({S:s}))
    expect(calls).toEqual([])
  })
})

it('does not re-complete a limb already done when the live card was drawn', () => {
  localStorage.clear(); L._resetLiveActivity()
  const row = { sid: 'side', w: 20, r: 8, done: false, sides: { L: { w: 20, r: 4, done: true }, R: { w: 15, r: 4, done: false } } }
  const s = S({ id: 'w', entries: [entry('0190', [row])] })
  const snapshot = L.adpLiveSnapshot(s, s.active, 0, 0)
  expect(snapshot.L.d).toBe(true)
  row.sides.L.done = false
  const calls = []
  const unbind = L.bindLiveActions({ setDone: (...args) => calls.push(args) })
  try {
    L.applyLiveEvents([{ id: 'side', type: 'setDone', wid: 'w', sid: 'side', adp: snapshot }], () => ({ S: s }))
    expect(calls[0][2].sides).toEqual(['R'])
  } finally { unbind() }
})

it('retains actual native-event RPE and rejects explicitly invalid source units', () => {
  localStorage.clear(); L._resetLiveActivity()
  const row = set({ sid: 'a', w: 60, rir: 3 })
  const s = S({ id: 'w', entries: [entry('0017', [row])] })
  const calls = []
  const unbind = L.bindLiveActions({ setDone: (...args) => calls.push(args) })
  try {
    L.applyLiveEvents([{ id: 'native', type: 'setDone', wid: 'w', sid: 'a', adp: { w: 50, r: 8, f: 'rpe', v: 8, e: false, u: 'kg' } }], () => ({ S: s }))
    calls[0][2].beforeTick(s)
    expect(row).toMatchObject({ w: 50, rpe: 8 })
    expect(row).not.toHaveProperty('rir')
    L.applyLiveEvents([{ id: 'invalid-unit', type: 'setDone', wid: 'w', sid: 'a', adp: { w: 80, r: 8, u: 'unknown' } }], () => ({ S: s }))
    calls[1][2].beforeTick(s)
    expect(s.active.entries[0].sets[0]).toMatchObject({ w: 50, adpUnverified: true })
  } finally { unbind() }
})

it('changes the ADP live action revision when the same row facts or effort settings change', () => {
  const a = { id: 'w', cur: 0, entries: [entry('0017', [set({ sid: 'stable', w: 30 })])] }
  const revision = (over = {}) => L.buildLiveActivity(S(a, over)).state.cur.adpRev
  const original = revision()
  expect(original).toBeTypeOf('string')
  expect(revision()).toBe(original)
  a.entries[0].sets[0].w = 35
  expect(revision()).not.toBe(original)
  const changed = revision()
  expect(revision({ effort: 'rpe' })).not.toBe(changed)
  expect(revision({ effort: 'none' })).not.toBe(changed)
  a.entries[0].planned.policy = 'double'
  expect(revision()).toBeUndefined()
})
