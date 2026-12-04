// The watch's own set page decides what counts as proof that a zero load was a failure. Kotlin and
// Swift cannot run on every machine, so the rules the real producers follow are read from the
// sources too: only a weight the lifter moved from positive to zero, or typed as zero, travels
// with the tick; a default zero, a no-op clamped step and a blank keypad do not.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = p => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
const android = '../../android/wear/src/main/java/ch/duartesantos/opengym/wear/'
const ios = '../../ios/App/'
const watchLogic = read(android + 'WatchLogic.kt')
const sessionCoreKt = read(android + 'SessionCore.kt')
const wearStore = read(android + 'WearStore.kt')
const screens = read(android + 'ui/Screens.kt')
const modelKt = read(android + 'Model.kt')
const sessionCoreSwift = read(ios + 'WatchCore/Sources/WatchCore/SessionCore.swift')
const setNav = read(ios + 'WatchCore/Sources/WatchCore/SetNav.swift')
const modelSwift = read(ios + 'WatchCore/Sources/WatchCore/Model.swift')
const sessionStore = read(ios + 'Watch/SessionStore.swift')
const setPage = read(ios + 'Watch/SetPage.swift')
const between = (src, a, b) => {
  const at = src.indexOf(a)
  return at < 0 ? '' : src.slice(at, src.indexOf(b, at + a.length))
}

describe('native watch ADP zero evidence producers', () => {
  it('Kotlin keeps the proof in the draft only for a real zero edit', () => {
    const helper = between(watchLogic, 'fun weightZeroEntered', '\n\n')
    expect(helper).toContain('next > 0 -> false')
    expect(helper).toContain('next == 0.0 && (explicit || previous > 0) -> true')
    expect(helper).toContain('else -> kept')
    expect(watchLogic).toMatch(/data class Draft\([\s\S]*?val zeroEntered: Boolean = false/)
    expect(watchLogic).toMatch(/fun withWeight\(v: Double, explicit: Boolean = false\): Draft =[\s\S]*?weightZeroEntered\(w, v, explicit, zeroEntered\)/)
    expect(wearStore).toMatch(/fun withWeight\(v: Double, explicit: Boolean = false\): Fix =[\s\S]*?weightZeroEntered\(w, v, explicit, zeroEntered\)/)
    // A fresh row, side or forced reload is the plan's zero, not the lifter's.
    expect(watchLogic).toMatch(/val fresh = Draft\(resolved, w, r, sec, plan, blankR = blankR, stableKey = stableKey\)/)
  })

  it('Kotlin marks typed zero, leaves a clamped no-op alone, and sends only numeric zero', () => {
    expect(screens).toContain('fun set(f: Field, v: Double, explicit: Boolean = false)')
    expect(screens).toContain('Field.W -> fx.withWeight(v, explicit)')
    expect(screens).toContain('Field.W -> d.withWeight(v, explicit)')
    expect(screens).toContain("if (latestUnit == unit && WearStore.shownRef() == ref) set(f, it, explicit = true)")
    expect(screens).toContain('pad.value?.let(onSave) ?: onClose()')
    expect(screens).toMatch(/Field.W -> nudge\(v, d, e\.stepOr\(w\.unit\), 0\.0, hi\)/)
    expect(sessionCoreKt).toContain('if (w == 0.0 && zeroEntered) put("zeroEntered", true)')
    expect(wearStore).toMatch(/SessionCore\.tick\(s0, ei, si, side, tw, tr, tsec, at\.toDouble\(\), UUID\.randomUUID\(\)\.toString\(\), hrOf\(from\), zeroEntered = d\.zeroEntered\)/)
    expect(wearStore).toMatch(/SetFix\.correct\([\s\S]*?zeroEntered = f\.zeroEntered\)/)
    expect(watchLogic).toMatch(/fun correct\([\s\S]*?zeroEntered: Boolean = false[\s\S]*?SessionCore\.tick\([\s\S]*?zeroEntered = zeroEntered\)/)
    // Done, Skip and Save move to the next set's plan, not the logged set's zero.
    expect(wearStore).toMatch(/fun completeSet[\s\S]*?loadTargets\(force = true\)/)
    expect(wearStore).toMatch(/fun skipSet[\s\S]*?loadTargets\(force = true\)/)
    expect(wearStore).toMatch(/fun saveFix[\s\S]*?loadTargets\(force = true\)/)
  })

  it('Swift keeps the draft proof across a same-row snapshot and resets it on a new row or side', () => {
    expect(sessionCoreSwift).toMatch(/static func weightZeroEntered\(previous: Double, next: Double, explicit: Bool, kept: Bool\) -> Bool \{/)
    expect(sessionStore).toMatch(/func editWeight\(_ v: Double, explicit: Bool = false\) \{/)
    expect(sessionStore).toMatch(/weightZeroEntered = SessionCore\.weightZeroEntered\(previous: was, next: v, explicit: explicit, kept: kept\)/)
    expect(sessionStore).toMatch(/private var weightKey: String\?/)
    expect(sessionStore).toMatch(/func loadTargets\(resetZero: Bool = false\)/)
    expect(sessionStore).toContain('if resetZero || key == nil || key != weightZeroKey || weight > 0 {')
    expect(sessionStore).toMatch(/func loadTargets\(resetZero: Bool = false\) \{[\s\S]*?let key = weightKey/)
    // Logging or skipping the set starts the next one without the old edit's proof.
    expect(sessionStore).toMatch(/if to != ei \{ state\.entryIndex = to \}\n\s+loadTargets\(resetZero: true\)/)
    expect(sessionStore).toMatch(/func skipSet\(\)[\s\S]*?loadTargets\(resetZero: true\)/)
    expect(sessionStore).toMatch(/func saveFix\(\)[\s\S]*?loadTargets\(resetZero: true\)/)
  })

  it('Swift marks typed zero, not the crown no-op, and sends it only with numeric zero', () => {
    expect(setPage).toMatch(/KeypadView\(field: field, unit: entry\.weightUnit\(w\.unit\),\s*start: field == \.reps && store\.viewing == nil && store\.repsBlank \? 0 : value\(field\)\) \{ number in[\s\S]*?set\(field, number, explicit: true\)/, 'keypad is a real text edit')
    expect(setPage).toContain('if let v = pad.value { save(v) }')
    expect(setPage).toContain('if fixing { store.editFixWeight(clean, explicit: explicit) } else { store.editWeight(clean, explicit: explicit) }')
    expect(sessionStore).toMatch(/func editFixWeight\(_ v: Double, explicit: Bool = false\) \{[\s\S]*?SessionCore\.weightZeroEntered\(previous: was, next: v, explicit: explicit, kept: kept\)/)
    expect(sessionCoreSwift).toContain('if let w = w, w == 0, zeroEntered { event["zeroEntered"] = true }')
    expect(sessionStore).toMatch(/SessionCore\.tick\(state,[\s\S]*?zeroEntered: weightZeroEntered && weightZeroKey == weightKey\)/)
    expect(sessionStore).toMatch(/SetFix\.correct\(state,[\s\S]*?zeroEntered: fixZeroEntered\)/)
    expect(setNav).toMatch(/zeroEntered: Bool = false[\s\S]*?SessionCore\.tick\([\s\S]*?zeroEntered: zeroEntered\)/)
  })

  it('adds no field to the snapshot models: the proof is only an event', () => {
    expect(modelKt).not.toContain('zeroEntered')
    expect(modelSwift).not.toContain('zeroEntered')
  })
})

it('retains explicit typed-zero intent and does not reuse it on replacement sets', () => {
  expect(watchLogic).toContain('val touched: Boolean get() = zeroEntered ||')
  expect(wearStore).toContain('val changed get() = zeroEntered ||')
  expect(wearStore).toContain('Drafts.key(s.workout?.id, e.id, entryIndex, si, side, row.sid, unit)')
  expect(sessionStore).toContain('return fixZeroEntered || fixW')
  expect(sessionStore).toContain('e.sets[si].sid')
  expect(sessionStore).toContain('zeroEntered: weightZeroEntered && weightZeroKey == weightKey')
})

it('invalidates the open weight keypad when its displayed unit changes', () => {
  expect(screens).toContain('remember(ref, fixing, unit)')
  expect(screens).toContain('latestUnit == unit && WearStore.shownRef() == ref')
  expect(setPage).toContain('.onChange(of: entry.weightUnit(w.unit)) { _ in keypad = nil }')
  expect(setPage).toContain('store.shownEntry?.weightUnit(latest.unit) == entry.weightUnit(w.unit)')
})
