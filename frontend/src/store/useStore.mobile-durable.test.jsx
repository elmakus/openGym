// @vitest-environment happy-dom

/* Data safety on the phone (owner, 2026-10-14: "make sure data is never ever lost"). A phone in
   local mode has no server: the file mirror in the app's data directory is the copy that survives
   a WebView whose storage iOS evicted, or localStorage the WebView had not written to disk yet when
   the app was killed. Real modules: store/useStore.js, lib/mobile.js. Mocked: the Capacitor
   plugins, with an in-memory Directory.Data. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  vi.stubEnv('VITE_MOBILE', '1')
  return { files: new Map() }
})
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'DATA', Documents: 'DOCUMENTS', Cache: 'CACHE' },
  Encoding: { UTF8: 'utf8' },
  Filesystem: {
    readFile: async ({ path, directory }) => {
      const k = directory + '/' + path
      if (!h.files.has(k)) throw new Error('File does not exist')
      return { data: h.files.get(k) }
    },
    writeFile: async ({ path, directory, data }) => { h.files.set(directory + '/' + path, data); return { uri: 'file://' + path } },
    rename: async ({ from, to, directory }) => { h.files.set(directory + '/' + to, h.files.get(directory + '/' + from)); h.files.delete(directory + '/' + from) },
  },
}))
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: { cancel: async () => {}, checkPermissions: async () => ({ display: 'granted' }), requestPermissions: async () => ({ display: 'granted' }), schedule: async () => {} },
}))
vi.mock('@capacitor/app', () => ({ App: { addListener: () => ({ remove() {} }) } }))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'ios', isNativePlatform: () => true }, registerPlugin: name => name === 'AppleHealth' ? { setEnabled: async () => {} } : ({}) }))
vi.mock('./useUI.js', () => ({ useUI: { getState: () => ({ toast: () => {} }) } }))

const readFile = name => { const v = h.files.get('DATA/' + name); return v == null ? null : JSON.parse(v) }
const tick = () => new Promise(r => setTimeout(r, 20))
const workout = id => ({ id, d: '2026-10-10', start: 1, end: 2, entries: [] })

let stores = []
async function freshStore() {
  vi.resetModules()
  const { useStore } = await import('./useStore.js')
  stores.push(useStore)
  return useStore
}
// A phone in local mode with a history and a workout running, in localStorage and in the file.
async function localPhone() {
  const { DEF } = await import('./useStore.js')
  const S = { ...JSON.parse(JSON.stringify(DEF)), _ts: 5000, workouts: [workout('w1'), workout('w2')],
    active: { id: 'run', d: '2026-10-14', start: 4000, cur: 0, entries: [{ id: '0025', target: { mode: 'reps' }, sets: [{ w: 60, r: 8, done: false }, { w: 60, r: 8, done: false }] }] } }
  h.files.clear()
  localStorage.clear()
  h.files.set('DATA/opengym-remote.json', JSON.stringify({ mode: 'local' }))
  h.files.set('DATA/opengym-state.json', JSON.stringify(S))
  localStorage.setItem('gym_state_v1', JSON.stringify(S))
  localStorage.setItem('gym_guest', '1')
  return S
}

const loggedReps = S => S.workouts[0].entries[0].sets[0].r
const repsOnDisk = () => [loggedReps(JSON.parse(localStorage.getItem('gym_state_v1'))), loggedReps(readFile('opengym-state.json'))]
const loggedTick = { id: 'late', type: 'setDone', wid: 'w1', exId: '0025', sid: 'logged', entryIdx: 0, setIdx: 0,
  w: 60, r: 7, unit: 'kg', at: 6000 }

async function phoneWithLoggedSet() {
  await localPhone()
  const store = await freshStore()
  await store.getState().boot()
  store.getState().update(s => {
    s.workouts[0].entries = [{ id: '0025', sets: [{ sid: 'logged', w: 60, r: 10, done: true }] }]
  })
  await store.getState().saveNow()
  localStorage.setItem('gym_watch_applied', JSON.stringify(['previous']))
  return store
}

function recordingWrist() {
  let queue = []
  const wrist = {
    snapshots: [], queueAcks: [], patches: 0,
    deliver() { queue = [loggedTick] },
    async connect(store) {
      const watch = await import('../lib/watch-sync.js')
      const { Capacitor } = await import('@capacitor/core')
      vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android')
      watch._setWatchPluginForTest({
        status: async () => ({ paired: true, installed: true, garmin: true }),
        addListener: async () => ({ remove() {} }),
        drain: async () => ({ events: queue }),
        ack: async ({ ids }) => { wrist.queueAcks.push({ ids, copies: repsOnDisk() }); queue = [] },
        sendSnapshot: async ({ json, garmin }) => {
          wrist.snapshots.push({ full: JSON.parse(json).acked, wrist: JSON.parse(garmin).acked, copies: repsOnDisk() })
          return { sent: true }
        },
      })
      const off = watch.bindWatchAppActions({ patchSet: (where, fields, opts) => {
        wrist.patches++
        store.getState().update(s => watch.patchSetIn(s, where, fields, null, opts))
      } })
      const stop = await watch.startWatchSync({ useStore: store, useUI: { subscribe: () => () => {}, getState: () => ({ timer: null }) } })
      return { drain: watch.drainWatchEvents, close: () => { stop(); off(); watch._resetWatchSync() } }
    },
  }
  return wrist
}

afterEach(async () => {
  vi.restoreAllMocks()
  window.dispatchEvent(new Event('pagehide'))
  await tick()
  for (const s of stores) s.setState({ user: null, ready: false })
  stores = []
  localStorage.clear()
})

// Each test loads the store afresh: slow on a busy machine, so a longer limit than the default.
describe('a phone with no server', { timeout: 30000 }, () => {
  beforeEach(() => { h.files.clear() })

  it('a ticked set is in the file at once, not after the usual wait', async () => {
    await localPhone()
    const useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.active.entries[0].sets[0].done = true })
    await tick()                                    // far less than the 800 ms of other changes
    expect(readFile('opengym-state.json').active.entries[0].sets.map(x => x.done)).toEqual([true, false])
    expect(h.files.has('DATA/opengym-state.next.json')).toBe(false)
  })

  // #1089: a value typed into a set is not a move. Typing "102.5" used to write the whole
  // profile to the file five times; it waits the usual 800 ms like any other change.
  it('a typed weight waits the usual 800 ms, and goes once', async () => {
    await localPhone()
    const useStore = await freshStore()
    await useStore.getState().boot()
    const fs = (await import('@capacitor/filesystem')).Filesystem
    const writes = vi.spyOn(fs, 'writeFile')
    for (const w of [1, 10, 102, 102.5]) useStore.getState().update(s => { s.active.entries[0].sets[0].w = w })
    await tick()
    expect(readFile('opengym-state.json').active.entries[0].sets[0].w).toBe(60)
    await new Promise(r => setTimeout(r, 850))
    expect(readFile('opengym-state.json').active.entries[0].sets[0].w).toBe(102.5)
    expect(writes.mock.calls.filter(([o]) => o.path === 'opengym-state.next.json')).toHaveLength(1)   // the whole copy, once
  })

  it('an added set and a ticked side are in the file at once', async () => {
    await localPhone()
    const useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.active.entries[0].sets.push({ w: 60, r: 8, done: false }) })
    await tick()
    expect(readFile('opengym-state.json').active.entries[0].sets).toHaveLength(3)
    useStore.getState().update(s => { s.active.entries[0].sets[2] = { w: 60, r: 8, done: false, sides: { L: { w: 60, r: 4, done: true }, R: { w: 60, r: 4, done: false } } } })
    await tick()
    expect(readFile('opengym-state.json').active.entries[0].sets[2].sides.L.done).toBe(true)
  })

  it('a finished workout is in the file at once too', async () => {
    await localPhone()
    const useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.workouts.push({ ...s.active, end: 9000 }); s.active = null })
    await tick()
    const file = readFile('opengym-state.json')
    expect(file.active).toBeNull()
    expect(file.workouts.map(w => w.id)).toEqual(['w1', 'w2', 'run'])
  })

  it('storage evicted: the file brings everything back, and the store says ready only then', async () => {
    await localPhone()
    localStorage.clear()
    const useStore = await freshStore()
    expect(useStore.getState().ready).toBe(false)
    expect(useStore.getState().S.workouts).toEqual([])
    await useStore.getState().boot()
    expect(useStore.getState().ready).toBe(true)
    expect(useStore.getState().S.workouts.map(w => w.id)).toEqual(['w1', 'w2'])
    expect(useStore.getState().S.active.id).toBe('run')
  })

  it('saveNow writes the copy to the file without waiting', async () => {
    await localPhone()
    const useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.restSec = 75 })
    expect(readFile('opengym-state.json').restSec).not.toBe(75)
    await useStore.getState().saveNow()
    expect(readFile('opengym-state.json').restSec).toBe(75)
  })

  it('boots with the explicit session choice from the file after WebView storage eviction', async () => {
    await localPhone()
    let store = await freshStore()
    await store.getState().boot()
    for (const unlocked of [true, false]) {
      store.getState().update(s => { s.active.routineIds = ['r']; s.active.structureUnlocked = unlocked })
      await store.getState().saveNow()
      localStorage.clear()
      store = await freshStore()
      await store.getState().boot()
      expect(store.getState().S.active).toMatchObject({ id: 'run', structureUnlocked: unlocked })
    }
  })

  it('the first wrist snapshot acknowledging a saved set waits for the native mirror', async () => {
    const store = await phoneWithLoggedSet()
    const { Filesystem } = await import('@capacitor/filesystem')
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    const rename = Filesystem.rename
    vi.spyOn(Filesystem, 'rename').mockImplementation(async args => {
      entered.resolve()
      await release.promise
      return rename(args)
    })
    vi.useFakeTimers()
    const wrist = recordingWrist()
    wrist.deliver()
    const link = await wrist.connect(store)
    try {
      await entered.promise
      await vi.advanceTimersByTimeAsync(1000)
      expect(wrist.snapshots[0]).toEqual({ full: ['previous'], wrist: ['previous'], copies: [7, 10] })
      expect(wrist.queueAcks).toEqual([])
      release.resolve()
      await link.drain()
      await vi.advanceTimersByTimeAsync(1000)
      expect(wrist.queueAcks[0]).toEqual({ ids: [loggedTick.id], copies: [7, 7] })
      expect(wrist.snapshots.find(s => s.full.includes(loggedTick.id) || s.wrist.includes(loggedTick.id))).toEqual({
        full: ['previous', loggedTick.id], wrist: ['previous', loggedTick.id], copies: [7, 7],
      })
    } finally {
      release.resolve()
      await link.drain()
      link.close(); vi.useRealTimers()
    }
  })

  it.each(['opengym-state.json', 'opengym-state-owner.json'])('a failed %s write retries on reopen without reapplying the tick', async path => {
    await localPhone()
    const event = { id: 'retry', type: 'setDone', wid: 'w1', exId: '0025', sid: 'logged', entryIdx: 0, setIdx: 0,
      w: 60, unit: 'kg', r: 7, at: Date.now() }
    const ack = vi.fn()
    let patches = 0
    const deliver = async () => {
      const store = await freshStore()
      await store.getState().boot()
      const watch = await import('../lib/watch-sync.js')
      watch._setWatchPluginForTest({ drain: async () => ({ events: [event] }), ack }, store.getState)
      const off = watch.bindWatchAppActions({ patchSet: (where, fields, opts) => {
        patches++
        store.getState().update(s => watch.patchSetIn(s, where, fields, null, opts))
      } })
      try {
        await watch.drainWatchEvents()
        return watch.ackedIds()
      } finally { off(); watch._setWatchPluginForTest(null) }
    }
    const { Filesystem } = await import('@capacitor/filesystem')
    const failedMove = path === 'opengym-state.json'
      ? vi.spyOn(Filesystem, 'rename').mockRejectedValue(Error('move failed')) : null
    const write = Filesystem.writeFile
    const refused = vi.spyOn(Filesystem, 'writeFile').mockImplementation(async args => {
      if (args.path === path) throw Error('write failed')
      return write(args)
    })
    try {
      expect(await deliver()).toEqual([])
      expect(ack).not.toHaveBeenCalled()
      expect(JSON.parse(localStorage.getItem('gym_state_v1')).workouts[0].entries[0].sets[0].r).toBe(7)
      if (failedMove) {
        const next = readFile('opengym-state.next.json')
        expect(next.workouts[0].entries[0].sets[0].r).toBe(7)
        expect(readFile('opengym-state-owner.json')).toMatchObject({ ts: next._ts })
      }
    } finally { refused.mockRestore(); failedMove?.mockRestore() }
    expect(await deliver()).toEqual([event.id])
    expect(ack).toHaveBeenCalledWith({ ids: [event.id] })
    expect(readFile('opengym-state.json').workouts[0].entries[0].sets[0].r).toBe(7)
    expect(patches).toBe(1)
  })

  it.each([true, false])('a tick held only in memory is acknowledged with its durable result (reopen: %s)', async reopen => {
    let store = await phoneWithLoggedSet()
    const { Filesystem } = await import('@capacitor/filesystem')
    const write = Filesystem.writeFile, setItem = localStorage.setItem.bind(localStorage)
    vi.useFakeTimers()
    const wrist = recordingWrist()
    let link = await wrist.connect(store)
    const webWrite = vi.spyOn(localStorage, 'setItem')
    try {
      await link.drain()
      webWrite.mockImplementation((key, value) => {
        if (key === 'gym_state_v1') throw new DOMException('quota', 'QuotaExceededError')
        setItem(key, value)
      })
      const diskFull = vi.spyOn(Filesystem, 'writeFile').mockImplementation(async args => {
        if (['opengym-state.next.json', 'opengym-state.json'].includes(args.path)) throw Error('disk full')
        return write(args)
      })
      wrist.deliver()
      await link.drain()
      await link.drain()
      await vi.advanceTimersByTimeAsync(1000)
      expect(loggedReps(store.getState().S)).toBe(7)
      expect(wrist.patches).toBe(1)
      expect(wrist.queueAcks).toEqual([])
      expect(wrist.snapshots).toContainEqual({ full: ['previous'], wrist: ['previous'], copies: [10, 10] })
      expect(readFile('opengym-state.next.json')).toBeNull()
      diskFull.mockRestore()
      if (reopen) {
        link.close()
        webWrite.mockRestore()
        store = await freshStore()
        await store.getState().boot()
        expect(loggedReps(store.getState().S)).toBe(10)
        link = await wrist.connect(store)
      }
      await link.drain()
      await vi.advanceTimersByTimeAsync(1000)
      const durable = [reopen ? 7 : 10, 7]
      expect(wrist.queueAcks).toEqual([{ ids: [loggedTick.id], copies: durable }])
      expect(wrist.snapshots.find(s => s.full.includes(loggedTick.id) || s.wrist.includes(loggedTick.id))).toEqual({
        full: ['previous', loggedTick.id], wrist: ['previous', loggedTick.id], copies: durable,
      })
      wrist.deliver()
      await link.drain()
      expect(wrist.patches).toBe(reopen ? 2 : 1)
      expect(repsOnDisk()).toEqual(durable)
    } finally { webWrite.mockRestore(); link.close(); vi.useRealTimers() }
  })

  it('going to the background (Capacitor\'s pause) writes a change still waiting', async () => {
    await localPhone()
    const useStore = await freshStore()
    await useStore.getState().boot()
    useStore.getState().update(s => { s.restSec = 80 })
    document.dispatchEvent(new Event('pause'))
    await tick()
    expect(readFile('opengym-state.json').restSec).toBe(80)
  })
})
