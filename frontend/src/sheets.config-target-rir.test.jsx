// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EXIDX } from './lib/exercises.js'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { exConfigSheet } from './sheets.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const slot = { sets: 3, reps: 10, weight: 50, mode: 'reps' }
const goal = { rirMin: 0, rirMax: 2 }
let root, host
beforeEach(() => {
  useUI.setState({ sheets: [] })
  useStore.setState({ S: { ...structuredClone(DEF), effort: 'none' }, user: null })
})
afterEach(() => {
  if (root) act(() => root.unmount())
  host?.remove()
  root = host = null
})
const open = (cfg = slot, opts = {}) => {
  const saved = vi.fn()
  exConfigSheet(EXIDX['0025'], cfg, saved, null, null, null, null, undefined, opts)
  const sheet = useUI.getState().sheets.at(-1)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return saved
}
const toggle = () => host.querySelector('[role="switch"][aria-label="Target RIR"]')
const save = () => act(() => [...host.querySelectorAll('button')].find(b => ['Save', 'Done'].includes(b.textContent.trim())).click())

describe('Target RIR exercise settings', () => {
  it('hides optional settings by default but keeps a saved pair during an unrelated save', () => {
    const saved = open({ ...slot, ...goal })
    expect(toggle()).toBeNull()
    save()
    expect(saved.mock.calls[0][0]).toMatchObject(goal)
  })
  it.each([false, true])('preserves the saved target when the global switch is disabled before saving (initial %s)', configured => {
    useStore.setState(s => ({ S: { ...s.S, targetRirEnabled: true } }))
    const original = configured ? { ...slot, rirMin: 1, rirMax: 3 } : slot
    const saved = open(original)
    act(() => toggle().click())
    act(() => useStore.setState(s => ({ S: { ...s.S, targetRirEnabled: false } })))
    expect(toggle()).toBeNull()
    save()
    const result = saved.mock.calls[0][0]
    if (configured) expect(result).toMatchObject({ rirMin: 1, rirMax: 3 })
    else {
      expect(result).not.toHaveProperty('rirMin')
      expect(result).not.toHaveProperty('rirMax')
    }
  })
  it('does not commit a hidden target-only draft during a workout', () => {
    useStore.setState(s => ({ S: { ...s.S, targetRirEnabled: true } }))
    const saved = open(slot, { keepOnClose: true, freestyle: 'edit' })
    act(() => toggle().click())
    act(() => useStore.setState(s => ({ S: { ...s.S, targetRirEnabled: false } })))
    save()
    expect(saved).not.toHaveBeenCalled()
  })
  it('can configure a target with actual effort logging disabled', () => {
    useStore.setState(s => ({ S: { ...s.S, targetRirEnabled: true, effort: 'none', modules: { effort: false } } }))
    const saved = open()
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    act(() => toggle().click())
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    save()
    expect(saved.mock.calls[0][0]).toMatchObject(goal)
    expect(useStore.getState().S.effort).toBe('none')
  })
  it.each([
    ['From', '', 1, 3],
    ['To', '', 1, 3],
    ['From', '0', 0, 3],
    ['From', '5', 3, 3],
    ['To', '11', 1, 10],
  ])('saves Target RIR %s typed as "%s" as %i–%i', (bound, text, rirMin, rirMax) => {
    useStore.setState(s => ({ S: { ...s.S, targetRirEnabled: true } }))
    const saved = open({ ...slot, rirMin: 1, rirMax: 3 })
    const input = host.querySelector(`input[aria-label="Target RIR: ${bound}"]`)
    const type = value => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => input.focus())
    type('')
    if (text) type(input.value + text)
    save()
    expect(saved.mock.calls[0][0]).toMatchObject({ rirMin, rirMax })
  })
  it('keeps the existing explicit Done save when the live draft was not edited', () => {
    const saved = open(slot, { keepOnClose: true, freestyle: 'edit' })
    save()
    expect(saved).toHaveBeenCalledTimes(1)
    expect(saved).toHaveBeenCalledWith(expect.objectContaining(slot))
  })
  it('identifies an effort-only edit in the active settings sheet', () => {
    useStore.setState(s => ({ S: { ...s.S, targetRirEnabled: true } }))
    const saved = open(slot, { keepOnClose: true, freestyle: 'edit' })
    act(() => toggle().click())
    save()
    expect(saved).toHaveBeenCalledWith(expect.objectContaining(goal), { targetRirOnly: true })
  })
  it.each([slot, { ...slot, ...goal }, { ...slot, rirMin: 1, rirMax: 3 }])('does not save a live draft when a target toggle is undone', cfg => {
    useStore.setState(s => ({ S: { ...s.S, targetRirEnabled: true } }))
    const saved = open(cfg, { keepOnClose: true, freestyle: 'edit' })
    act(() => toggle().click())
    act(() => toggle().click())
    save()
    expect(saved).not.toHaveBeenCalled()
  })
  it('clears both fields when the slot target is turned off', () => {
    useStore.setState(s => ({ S: { ...s.S, targetRirEnabled: true } }))
    const saved = open({ ...slot, ...goal })
    act(() => toggle().click())
    save()
    expect(saved.mock.calls[0][0]).not.toHaveProperty('rirMin')
    expect(saved.mock.calls[0][0]).not.toHaveProperty('rirMax')
  })
})
