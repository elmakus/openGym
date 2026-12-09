// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from './Settings.jsx'
import { bindUI } from '../components/ui.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => {
  const state = { S: null }
  state.snapshot = () => ({
    S: state.S,
    user: null,
    update: mut => {
      const next = structuredClone(state.S)
      mut(next)
      state.S = next
    },
    replaceState: vi.fn(), setUser: vi.fn(), pullState: vi.fn(), pushState: vi.fn(),
    signOut: vi.fn(), signOutAll: vi.fn(), resetDemo: vi.fn(), disconnectServer: vi.fn(),
  })
  return state
})
vi.mock('../store/useStore.js', () => {
  const useStore = selector => selector ? selector(mocks.snapshot()) : mocks.snapshot()
  useStore.getState = mocks.snapshot
  return { useStore, DEF: { reminder: { time: '17:30' } }, hasData: () => false }
})
vi.mock('../store/useUI.js', () => {
  const snap = () => ({ toast: vi.fn(), openSheet: vi.fn() })
  const useUI = selector => selector ? selector(snap()) : snap()
  useUI.getState = snap
  return { useUI }
})
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
vi.mock('../lib/api.js', () => ({
  api: vi.fn(), webauthnOK: () => false, passkeyLogin: vi.fn(), passkeyRegister: vi.fn(), IS_ANDROID: false,
}))
vi.mock('../lib/push.js', () => ({ pushSupported: () => false, enablePush: vi.fn(), disablePush: vi.fn(), sendTestPush: vi.fn() }))
vi.mock('../lib/wakelock.js', () => ({ wakeLockSupported: () => false }))
vi.mock('../lib/mobile.js', () => ({ MOBILE: false, isAndroid: () => Promise.resolve(false), shareExport: vi.fn(), syncReminder: vi.fn() }))
vi.mock('./MobileOnboarding.jsx', () => ({ ConnectSheet: () => null }))
vi.mock('../sheets.jsx', () => ({
  loadStarterPlan: vi.fn(), starterPlanSheet: vi.fn(), confirmSheet: vi.fn(), importFromApp: vi.fn(),
  importFromHevy: vi.fn(), equipmentProfileSheet: vi.fn(),
}))

// The Settings view reads the build-time version constant at render time.
globalThis.__APP_VERSION__ ??= 'test'

// SelectRow opens its choices through the bound UI store; capture the sheet to render it here.
let sheet = null
bindUI({ getState: () => ({ openSheet: render => { sheet = render; return { close: () => {} } } }) })

let host, root
beforeEach(() => {
  sheet = null
  mocks.S = {
    unit: 'kg', restSec: 90, restPauseSec: 15, sound: false, effort: 'none',
    gifSize: 'full', workouts: [], routines: [], exWeights: {},
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mount = () => act(() => root.render(<Settings page="advanced" />))
const row = () => [...host.querySelectorAll('.lrow')].find(r => r.textContent.includes('Planned sessions start from'))
const choose = (label, beforeClick) => {
  act(() => { row().click() })
  expect(sheet).toBeTypeOf('function')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const sheetRoot = createRoot(box)
  act(() => sheetRoot.render(sheet(() => {})))
  const option = [...box.querySelectorAll('button.lrow')].find(b => b.querySelector('.lrow-t')?.textContent === label)
  expect(option).toBeTruthy()
  beforeClick?.()
  act(() => { option.click() })
  act(() => sheetRoot.unmount())
  box.remove()
}

describe('Settings — planned sessions start from', () => {
  it('reads an older profile without the setting as the plan', () => {
    mount()
    expect(row()).toBeTruthy()
    expect(row().textContent).toContain('Your plan')
  })

  it('switches to the last session and back, writing startFrom to the store', () => {
    mount()
    choose('Your last session')
    expect(mocks.S.startFrom).toBe('last')
    mount()
    expect(row().textContent).toContain('Your last session')
    choose('Your plan')
    expect(mocks.S.startFrom).toBe('plan')
  })

  it('blocks an already-open progression choice during a live workout and permits a timer setting', () => {
    mount()
    choose('Your last session', () => { mocks.S.active = { id: 'live', entries: [] } })
    expect(mocks.S.startFrom).toBeUndefined()
    mount()
    expect(row().tagName).not.toBe('BUTTON')
    const overtime = host.querySelector('[aria-label="Keep timing after target"]')
    act(() => overtime.click())
    expect(mocks.S.timedSetOvertime).toBe(true)
  })

  it('shows the warm-up carry-over subtitle', () => {
    mount()
    act(() => { row().click() })
    const box = document.createElement('div')
    document.body.appendChild(box)
    const sheetRoot = createRoot(box)
    act(() => sheetRoot.render(sheet(() => {})))
    const option = [...box.querySelectorAll('button.lrow')].find(button => button.querySelector('.lrow-t')?.textContent === 'Your last session')
    expect(option?.querySelector('.lrow-s')?.textContent).toBe('The reps you logged last time in that routine, carried over, and any warm-ups you set up yourself. With progression off, the weight too.')
    act(() => sheetRoot.unmount())
    box.remove()
  })

  it('adds the new subtitle to every locale and removes the old key', () => {
    const locales = import.meta.glob('../locales/*.js', { eager: true })
    const oldKey = 'The reps you logged last time in that routine, carried over. With progression off, the weight too.'
    const newKey = 'The reps you logged last time in that routine, carried over, and any warm-ups you set up yourself. With progression off, the weight too.'
    for (const module of Object.values(locales)) {
      expect(module.default[newKey]).toBeTypeOf('string')
      expect(module.default[newKey].trim()).not.toBe('')
      expect(module.default[oldKey]).toBeUndefined()
    }
    expect(locales['../locales/tr.js'].default[newKey]).toBe('O rutinde geçen sefer kaydettiğin tekrarlar ve kendin ayarladığın ısınma setleri aktarılır. İlerleme kapalıysa ağırlık da.')
  })
})

describe('Settings: last time means (#770)', () => {
  const lastRow = () => [...host.querySelectorAll('.lrow')].find(r => r.textContent.includes('Last time means'))
  const pick = label => {
    act(() => { lastRow().click() })
    const box = document.createElement('div')
    document.body.appendChild(box)
    const sheetRoot = createRoot(box)
    act(() => sheetRoot.render(sheet(() => {})))
    const option = [...box.querySelectorAll('button.lrow')].find(b => b.querySelector('.lrow-t')?.textContent === label)
    expect(option).toBeTruthy()
    const subtitle = option.querySelector('.lrow-s')?.textContent
    act(() => { option.click() })
    act(() => sheetRoot.unmount())
    box.remove()
    return subtitle
  }

  it('reads an older profile without the setting as this routine', () => {
    mount()
    expect(lastRow().textContent).toContain('This routine')
  })

  it('switches to any workout and back, writing lastFrom to the store', () => {
    mount()
    pick('Any workout')
    expect(mocks.S.lastFrom).toBe('any')
    mount()
    expect(lastRow().textContent).toContain('Any workout')
    expect(pick('Compatible workouts')).toBe('Autoregulated double progression: same exercise, prescribed rep range and planned position (first or later). Other rules use their usual history.')
    expect(mocks.S.lastFrom).toBe('compatible')
    mount()
    expect(lastRow().textContent).toContain('Compatible workouts')
    pick('This routine')
    expect(mocks.S.lastFrom).toBe('routine')
  })
})


it('changes only this profile’s Hide suggested reps switch, leaving old surface choices inert', () => {
  const first = mocks.S
  first.wc = { hideSuggestedReps: true, hideSuggestedRepsWidgets: false, steppers: false }
  const second = { ...first, wc: { hideSuggestedRepsWatches: true } }
  const toggle = () => host.querySelector('button[role="switch"][aria-label="Hide suggested reps"]')
  mount()
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  act(() => toggle().click())
  const saved = mocks.S
  expect(saved.wc).toMatchObject({ hideSuggestedReps: false, hideSuggestedRepsWidgets: false, steppers: false })
  mocks.S = second
  mount()
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  act(() => toggle().click())
  expect(mocks.S.wc).toMatchObject({ hideSuggestedReps: true, hideSuggestedRepsWatches: true })
  mocks.S = saved
  mount()
  expect(toggle().getAttribute('aria-checked')).toBe('false')
})
