// Converting a profile between kg and lb. Until now the unit switch only relabelled the numbers
// (60 kg became "60 lb", issue #22); this walks every stored weight once. Rounded to what a gym
// can load: lb to the nearest 0.5, kg to the nearest 0.25 — enough that a value converted there
// and back lands where it started for any plate-loadable number.
import { isSideSet, syncSideAggregate } from './workout-model.js'
import { workoutVolume } from './history.js'
import { EXIDX } from './exercises.js'
import { defaultBarWeight, barTypeWeight } from './bar.js'
import { adpEvidenceInUnit, isWeightUnit, taggedAdpBw, convertBodyWeight, convertStoredLoad,
  convertWeight, mapTargetWeights, storedIncrement, LB_PER_KG } from '../../../api/weight-units.js'
export { convertBodyWeight, convertStoredLoad, convertWeight, mapTargetWeights,
  convertExact, convertStep, exUnitPin, LB_KG, EXACT_STORE, EXACT_VIEW } from '../../../api/weight-units.js'

// Every weight in a set, a target or an entry, walked through `c`. The kg ↔ lb switch below
// passes the plate-grid rounding; a per-exercise unit (lib/ex-unit.js) passes an exact one, and
// hands `c` the same field of `prev` (the copy the value was made from) so a number that was not
// touched can be kept as it was stored. `cInc` is the converter for an increment, which a
// per-exercise unit snaps to the other unit's usual step rather than converting to the gram.
export const mapSetWeights = (set, c, prev) => {
  if (!set || typeof set !== 'object') return set
  const p = prev && typeof prev === 'object' ? prev : null
  const out = { ...set }
  if (isSideSet(set)) return syncSideAggregate({ ...set, sides: {
    L: mapSetWeights(set.sides.L, c, p?.sides?.L), R: mapSetWeights(set.sides.R, c, p?.sides?.R),
  } })
  if (out.w != null) out.w = c(out.w, p?.w)
  if (out.adpWeight) out.adpWeight = {
    ...out.adpWeight,
    before: c(out.adpWeight.before, p?.adpWeight?.before),
    after: c(out.adpWeight.after, p?.adpWeight?.after),
  }
  if (Array.isArray(out.drops)) out.drops = out.drops.map((d, i) => ({ ...d, w: c(d.w, p?.drops?.[i]?.w) }))
  return out
}
export const mapEntryWeights = (e, c, prev, cInc = c) => {
  if (!e || typeof e !== 'object') return e
  const p = prev && typeof prev === 'object' ? prev : {}
  return {
    ...e,
    ...(e.topW != null ? { topW: c(e.topW, p.topW) } : {}),
    ...(e.target ? { target: mapTargetWeights(e.target, c, p.target, cInc) } : {}),
    // The plan the entry was built from (lib/session-start.js) carries the routine's weight too.
    ...(e.planned ? { planned: mapTargetWeights(e.planned, c, p.planned, cInc) } : {}),
    ...(Array.isArray(e.sets) ? { sets: e.sets.map((s, i) => mapSetWeights(s, c, p.sets?.[i])) } : {}),
  }
}
// A bar is a stamped object, not a number: the 45 lb bar IS the 20 kg bar (44.1 lb), so an
// override that equals the old unit's default for that bar type drops out and the new unit's
// default takes over — 45 lb → 20 kg, not 20.5, which with a kg plate set would leave every row
// "1 kg short". An explicit 0 ("no bar", lib/bar.js) stays 0. A custom bar converts like any
// other weight (a 33 lb women's bar → 15 kg), and drops out too if it lands on the new default.
// Your own bars (S.barDefaults, kept per unit) count as the new unit's default: an override that
// lands on the bar you set for the type there drops out, and a standard bar stays a standard bar
// (20 kg → 45 lb) even when your lb default for the type is something else.
const convBarWeights = (bw, from, to, own, convOf = () => v => convertWeight(v, from, to)) => {
  const out = {}
  for (const [id, v] of Object.entries(bw || {})) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) continue
    if (v === 0) { out[id] = 0; continue }
    const eq = EXIDX[id]?.eq
    const c = eq && v === defaultBarWeight(eq, from) ? defaultBarWeight(eq, to) : convOf(id)(v)
    if (eq && c === barTypeWeight({ unit: to, barDefaults: own }, eq)) continue
    out[id] = c
  }
  return out
}

/** A new state object with every weight expressed in `to`, and `unit` set to it. */
export function convertStateUnit(S, to, convert = true) {
  const from = S.unit || 'kg'
  if (from === to) return S
  if (!convert) {
    const relabel = w => adpEvidenceInUnit(adpEvidenceInUnit(w, S, from), S, to, false)
    return { ...S, unit: to,
      ...(Array.isArray(S.workouts) ? { workouts: S.workouts.map(relabel) } : {}),
      ...(S.active ? { active: relabel(S.active) } : {}) }
  }
  // A pinned exercise (#657) converts exactly, so its own unit still reads the numbers it showed:
  // a 35 kg dumbbell on a profile switched to lb is 77.1618, not 77 (which reads 34.9 kg). One
  // pinned to the unit the profile is switching to lands back on that unit's own numbers.
  const convOf = id => v => convertStoredLoad(S, id, v, from, to)
  // A step is not a load on the bar: its usual counterpart, else exact to the hundredth. The plate
  // grid made a 0.1 kg step 0 lb (and so the default again) and a 2.5 kg one 5.5 lb.
  const incOf = id => v => storedIncrement(S, id, v, from, to)
  const convEntry = e => mapEntryWeights(e, convOf(e?.id), null, incOf(e?.id))
  const convTarget = cfg => mapTargetWeights(cfg, convOf(cfg?.id), null, incOf(cfg?.id))
  const bw = v => convertBodyWeight(v, from, to)
  // A session carries its body weight of the day and a cached total volume; History rows, the
  // detail header, the month calendar and the heatmap tooltips read those rather than summing
  // sets, so they must move with the sets or show kg totals under an lb label (QA C11). The
  // volume is re-added from the converted sets, so it agrees with the set list to the number.
  const convSession = s => {
    const out = { ...adpEvidenceInUnit(s, S, to), entries: (s.entries || []).map(convEntry) }
    if (Array.isArray(out.adpDeferred)) out.adpDeferred = out.adpDeferred.map(e => isWeightUnit(e?.adpUnit) ? e : convEntry(e))
    if (Array.isArray(s.editBase?.entries)) out.editBase = { ...s.editBase,
      entries: s.editBase.entries.map(convEntry), bw: s.editBase.bw == null ? s.editBase.bw : bw(s.editBase.bw) }
    if (out.bw != null) out.bw = bw(out.bw)
    if (out.adpBw != null && !taggedAdpBw(out.adpBw)) out.adpBw = bw(out.adpBw)
    if (Number.isFinite(out.vol)) out.vol = workoutVolume({ entries: out.entries.filter(e => Array.isArray(e?.sets)) })
    return out
  }
  const out = { ...S, unit: to }
  // A day's readings (lib/weigh-ins.js) move with it; `w` stays their daily value.
  if (Array.isArray(S.bodyweight)) out.bodyweight = S.bodyweight.map(b => ({ ...b, w: bw(b.w), ...(Array.isArray(b?.ins) ? { ins: b.ins.map(r => (r && r.w != null ? { ...r, w: bw(r.w) } : r)) } : {}) }))
  if (S.targetW != null) out.targetW = bw(S.targetW)
  // A weekly-rate corridor in the profile's unit (#759) moves with it, to the hundredth: 0.25 kg a
  // week is 0.55 lb, and a tenth would make it 0.6. One in percent of body weight holds no weight.
  if (S.rateGoal && S.rateGoal.by === 'w') {
    const r = v => Math.round((to === 'lb' ? Number(v) * LB_PER_KG : Number(v) / LB_PER_KG) * 100) / 100
    out.rateGoal = { ...S.rateGoal, lo: r(S.rateGoal.lo || 0), hi: r(S.rateGoal.hi || 0) }
  }
  if (S.exWeights) out.exWeights = Object.fromEntries(Object.entries(S.exWeights).map(([k, v]) => [k, v && typeof v === 'object' ? { ...v, w: convOf(k)(v.w) } : convOf(k)(v)]))
  if (S.barWeights) out.barWeights = convBarWeights(S.barWeights, from, to, S.barDefaults, convOf)
  // The plate inventory (S.plates) is carried over as it is, not converted: it is kept per unit
  // (lib/plates.js), because a 45 lb plate does not become a 20.4 kg one. After the switch the
  // rows load from the new unit's own list, or the standard set until you count yours, and
  // switching back finds the old list as you left it. The dumbbell list (S.dumbbells) and your
  // bars (S.barDefaults) are kept per unit the same way. The load kinds (S.loadKind) and what a
  // dumbbell weight means (S.dbLoad) hold no weight.
  if (Array.isArray(S.routines)) out.routines = S.routines.map(r => ({ ...r, ex: (r.ex || []).map(convTarget) }))
  if (Array.isArray(S.workouts)) out.workouts = S.workouts.map(convSession)
  if (S.active) out.active = convSession(S.active)
  return out
}
