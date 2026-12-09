// The gym that switches itself (#808): a place of the gym reminder linked to an equipment profile
// ("Equipment here", views/GymReminder.jsx) makes that profile the active gym when you arrive and
// tap the reminder, tap a check-in sticker, or start a workout inside its radius. Phone app only,
// since the places live on the phone; and only with location allowed already: nothing here ever
// asks for it. A toast says what happened, so a switch is never silent.
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from './i18n-core.js'
import { MOBILE } from './mobile.js'
import { PERSONAL_BUILD } from './personal-build.ts'
import { hasCompletedWork, isSideSet, isWarmupRow, stampAdpZero, syncSideAggregate, WEIGHT_ORIGIN_MANUAL } from './workout-model.js'
import { buildPlannedEntry, plannedConfigOf } from './session-start.js'
import { barFloor, liveReramp } from './history.js'
import { dropGrid } from './plates.js'
import { snapDown } from './warmup-snap.js'
import { isAssisted } from './exercises.js'
import { exView, inEntryUnit } from './ex-unit.js'
import { loadGymConfig, gymPermissions, currentPosition, equipAt } from './gym-reminder.js'
import { gymsOf, gymLabel, switchGym, reRoundOpenSets } from './gym-inventory.js'

const hasAdpOpening = e => e?.planned?.policy === 'adp' && !e.noProg && !e.sessionTarget
  && ['first', 'up', 'hold'].includes(e.plan?.kind)

// Location can arrive after Start. Rebuild the prescription on this rack; only loads still
// inherited from the old opening follow it. Reps, edited warm-ups and row IDs stay on the draft.
function rebuildAdpOpening(S, e) {
  const cfg = { ...plannedConfigOf(e), id: e.id, weight: e.planned.weight, prog: 'adp' }
  const routine = S.routines?.find(r => r.id === e.rid)
  const { plan, target } = buildPlannedEntry(S, cfg, routine, { first: e.planned.first })
  const grid = dropGrid(S, cfg)
  // The builder rounds up/hold on this gym's inventory, but a first load may still be off its plates.
  if (plan.kind === 'first' && typeof grid === 'function') {
    const weight = snapDown(plan.weight, grid)
    if (Number.isFinite(weight) && weight > 0) {
      plan.weight = weight
      target.weight = weight
    }
  }
  const inherit = row => {
    if (row.weightOrigin === WEIGHT_ORIGIN_MANUAL || row.adpWeight) return row
    if (row.w !== e.target.weight || row.w === target.weight) return row
    return stampAdpZero({ ...row, w: target.weight }, row.w, true, plan.weight === 0)
  }
  const rows = e.sets.map(row => {
    if (isWarmupRow(row)) return row
    if (!isSideSet(row)) return inherit(row)
    const L = inherit(row.sides.L), R = inherit(row.sides.R)
    return L === row.sides.L && R === row.sides.R ? row : syncSideAggregate({ ...row, sides: { L, R } })
  })
  e.sets = liveReramp(rows, grid, barFloor(S, e.id), isAssisted(cfg))
  e.target.weight = target.weight
  e.plan = plan
}

/**
 * Makes gym `id` active because the phone is there. A running session with a set done already is
 * left alone: switching that one is the workout header's, with a question first. The sets not done
 * yet of a session just started move onto the new gym's plates. True when it switched.
 */
export function applyAutoGym(id, { store = useStore, toast = m => useUI.getState().toast(m) } = {}) {
  const S = store.getState().S
  const g = gymsOf(S).find(p => p.id === id)
  if (!g || S.activeEquipId === id) return false
  const a = S.active
  if (a && !a.editingWorkoutId && !a.backfill && (a.entries || []).some(e => (e?.sets || []).some(hasCompletedWork))) return false
  store.getState().update(s => {
    switchGym(s, id)
    if (s.active && !s.active.editingWorkoutId && !s.active.backfill) {
      reRoundOpenSets(s, hasAdpOpening)
      s.active.entries?.forEach((e, i) => {
        if (hasAdpOpening(e) && e.plan.weight != null) inEntryUnit(s, i, draft => rebuildAdpOpening(exView(s, e.id), draft))
      })
    }
  })
  toast(t('Using {0} equipment', gymLabel(g)))
  return true
}

/**
 * Where the phone is, if it may say so without asking, and the gym linked to the place there.
 * `deps` are for tests. Resolves true when it switched.
 */
export async function autoGymHere(deps = {}) {
  if (PERSONAL_BUILD) return false
  const {
    mobile = MOBILE, store = useStore, load = loadGymConfig, permissions = gymPermissions, locate = currentPosition, toast,
  } = deps
  try {
    if (!mobile || !gymsOf(store.getState().S).length) return false
    const { config } = await load()
    if (!(config?.gyms || []).some(g => g && g.equip)) return false
    const p = await permissions()
    if (p?.location !== 'granted') return false
    const pos = await locate()
    const id = pos ? equipAt(config, pos, store.getState().S) : null
    return id ? applyAutoGym(id, { store, ...(toast ? { toast } : {}) }) : false
  } catch {
    return false
  }
}
