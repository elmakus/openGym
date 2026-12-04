// @vitest-environment happy-dom
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { EXDB } from './lib/exercises.js'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { exConfigSheet } from './sheets.jsx'
import { bindUI } from './components/ui.jsx'

const mounted = []
const bench = EXDB.find(e => e.id === '0025')
const bodyweight = EXDB.find(e => e.id === '0001')

function render(sheet) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push([root, host])
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return host
}
const open = (ex, cfg, onSave) => {
  exConfigSheet(ex, { sets: 3, reps: 5, weight: 40, mode: 'reps', ...cfg }, onSave)
  return render(useUI.getState().sheets.at(-1))
}
const rowNamed = (host, title) => [...host.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-t')?.textContent === title)
const save = host => act(() => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save').click())

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  bindUI(useUI)
  useUI.setState({ sheets: [] })
  useStore.setState(s => ({ S: { ...s.S, unit: 'kg', targetRirEnabled: true } }))
  document.body.innerHTML = ''
})
afterEach(() => { act(() => { mounted.splice(0).forEach(([root, host]) => { root.unmount(); host.remove() }) }) })

describe('ADP in the exercise progression fields', () => {
  it('offers the loaded rep rule with its range, and no deload or back-off controls', () => {
    const onSave = vi.fn()
    const host = open(bench, {}, onSave)
    act(() => rowNamed(host, 'Rule').click())
    const picker = render(useUI.getState().sheets.at(-1))
    const option = [...picker.querySelectorAll('button.lrow')].find(el => el.querySelector('.lrow-t')?.textContent === 'Autoregulated double progression')
    expect(option).toBeTruthy()
    act(() => option.click())
    expect(host.textContent).toContain('Reps from')
    expect(host.textContent).toContain('Reps up to')
    expect(host.textContent).not.toContain('Deload 1RM (%)')
    expect(rowNamed(host, 'Back-off sets')).toBeUndefined()
    save(host)
    expect(onSave.mock.calls[0][0]).toMatchObject({ prog: 'adp', reps: 5, repsMin: 3 })
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('rirMin')
  })

  it('reopens an ADP slot with both zero Target RIR bounds and saves them unchanged', () => {
    const onSave = vi.fn()
    const host = open(bench, { prog: 'adp', reps: 12, repsMin: 8, rirMin: 0, rirMax: 0 }, onSave)
    expect(host.textContent).toContain('Target RIR')
    expect(rowNamed(host, 'Target RIR').querySelector('[role="switch"]').getAttribute('aria-checked')).toBe('true')
    save(host)
    expect(onSave.mock.calls[0][0]).toMatchObject({ prog: 'adp', reps: 12, repsMin: 8, rirMin: 0, rirMax: 0 })
  })

  it('does not offer ADP where there is no external load', () => {
    const host = open(bodyweight, { weight: 0 }, vi.fn())
    act(() => rowNamed(host, 'Rule').click())
    const picker = render(useUI.getState().sheets.at(-1))
    const labels = [...picker.querySelectorAll('button.lrow .lrow-t')].map(el => el.textContent)
    expect(labels).not.toContain('Autoregulated double progression')
  })
})
