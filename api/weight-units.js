// Pure weight conversion shared by the profile unit switch and ADP sync admission.
export const LB_PER_KG = 2.2046226218
export const isWeightUnit = unit => unit === 'kg' || unit === 'lb'

export function convertWeight(value, from, to) {
  if (from === to || value == null || value === '' || !Number.isFinite(Number(value))) return value
  const v = Number(value)
  if (to === 'lb') return Math.round(v * LB_PER_KG * 2) / 2
  return Math.round(v / LB_PER_KG * 4) / 4
}

// Pinned loads use four places in storage and three on screen (45 lb = 20.4117 kg).
export const LB_KG = 0.45359237
export const EXACT_STORE = 4
export const EXACT_VIEW = 3
export function convertExact(value, from, to, places = EXACT_STORE) {
  if (from === to || value == null || value === '' || !Number.isFinite(Number(value))) return value
  const v = Number(value)
  const p = 10 ** places
  return Math.round((to === 'lb' ? v / LB_KG : v * LB_KG) * p) / p
}

// Usual load steps are paired, including microplates; a custom step converts exactly.
const STEP_PAIRS = [[0.1, 0.25], [0.25, 0.5], [0.5, 1], [1, 2], [1.25, 2.5], [2.5, 5], [5, 10], [10, 20]]
export function convertStep(value, from, to, places = EXACT_STORE) {
  if (from === to || !(Number(value) > 0)) return value
  const v = Number(value)
  const pair = STEP_PAIRS.find(p => Math.abs(p[from === 'kg' ? 0 : 1] - v) < 1e-6)
  return pair ? pair[to === 'kg' ? 0 : 1] : convertExact(v, from, to, places)
}

export function exUnitPin(S, exId) {
  const v = S?.exUnit?.[exId]
  const u = v && typeof v === 'object' ? v.unit : v
  return isWeightUnit(u) ? u : null
}

export function convertStoredLoad(S, id, value, from, to = S.unit || 'kg') {
  const pin = exUnitPin(S, id)
  return pin ? convertExact(value, from, to, pin === to ? EXACT_VIEW : EXACT_STORE)
    : convertWeight(value, from, to)
}

// Weigh-ins are stored at a tenth, independently of the plate grid (QA C15).
export function convertBodyWeight(value, from, to) {
  if (from === to || value == null || value === '' || !Number.isFinite(Number(value))) return value
  const v = Number(value)
  return Math.round((to === 'lb' ? v * LB_PER_KG : v / LB_PER_KG) * 10) / 10
}

const positive = value => (typeof value === 'number' || typeof value === 'string') && value > 0
export const mapTargetWeights = (cfg, c, prev, cInc = c) => {
  if (!cfg || typeof cfg !== 'object') return cfg
  const p = prev && typeof prev === 'object' ? prev : {}
  const out = { ...cfg }
  if (out.weight != null) out.weight = c(out.weight, p.weight)
  // A per-exercise increment is a load too — 2.5 kg is 5 lb, not 2.5 lb.
  if (positive(out.inc) && (out.mode == null || out.mode === 'reps')) out.inc = cInc(out.inc, p.inc)
  // The step a session's back-off sets were built with is that same increment.
  if (positive(out.backoffStep)) out.backoffStep = cInc(out.backoffStep, p.backoffStep)
  if (Array.isArray(out.warmup)) out.warmup = out.warmup.map((w, i) => (w && w.weight != null ? { ...w, weight: c(w.weight, p.warmup?.[i]?.weight) } : w))
  // A pyramid's own weight per set; 0 ("no plan for this set") stays 0.
  if (Array.isArray(out.pyramidWeight)) out.pyramidWeight = out.pyramidWeight.map((w, i) => (positive(w) ? c(w, p.pyramidWeight?.[i]) : w))
  return out
}

export const storedIncrement = (S, id, v, from, to) => convertStep(v, from, to, exUnitPin(S, id) ? EXACT_STORE : 2)

export const taggedAdpBw = bw => isWeightUnit(bw?.unit) && Number.isFinite(bw.value)
export const frozenAdpValue = (bw, unit) => taggedAdpBw(bw) ? convertBodyWeight(bw.value, bw.unit, unit) : bw

// A legacy client can echo these fields verbatim through a profile conversion. The source
// travels inside the fields that win sync together; never assign a unit to untagged history.
export function deferredInUnit(e, S, to, convert = true) {
  const from = e?.adpUnit
  if (!isWeightUnit(from) || from === to) return e
  // A deferred occurrence carries a plan and blank row identities, not performed loads.
  if (!convert) return { ...e, adpUnit: to }
  const id = typeof e.id === 'string' || typeof e.id === 'number' ? e.id : undefined
  const load = v => typeof v === 'number' || typeof v === 'string' ? convertStoredLoad(S, id, v, from, to) : v
  const inc = v => storedIncrement(S, id, v, from, to)
  return { ...e, adpUnit: to,
    ...(e.target ? { target: mapTargetWeights(e.target, load, null, inc) } : {}),
    ...(e.planned ? { planned: mapTargetWeights(e.planned, load, null, inc) } : {}) }
}

export function adpEvidenceInUnit(w, S, to, convert = true) {
  let adpBw = w?.adpBw, adpDeferred = w?.adpDeferred
  if (taggedAdpBw(adpBw) && adpBw.unit !== to) {
    adpBw = { ...adpBw, unit: to, value: convert ? frozenAdpValue(adpBw, to) : adpBw.value }
  }
  if (Array.isArray(adpDeferred) && adpDeferred.some(e => isWeightUnit(e?.adpUnit) && e.adpUnit !== to))
    adpDeferred = adpDeferred.map(e => deferredInUnit(e, S, to, convert))
  if (adpBw === w?.adpBw && adpDeferred === w?.adpDeferred) return w
  return { ...w, ...(adpBw !== undefined ? { adpBw } : {}), ...(adpDeferred !== undefined ? { adpDeferred } : {}) }
}
