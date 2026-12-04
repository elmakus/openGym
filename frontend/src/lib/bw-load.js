// Body weight in the volume of bodyweight lifts (#794), Settings → Units → "Count body weight
// in bodyweight lifts", off by default. A pull-up session otherwise reads 0 kg however many
// were done. Only volume follows the switch (lib/history.js sessionVolume): records, e1RM and
// progression keep reading the logged load, so a weigh-in never turns into a fake record and
// an old pull-up stays comparable with today's.
import { exerciseOf, isAssisted } from './exercises.js'
import { bodyweightAt } from './bodyweight.js'
import { readingsOf, readingAt, dayOf } from './weigh-ins.js'
import { frozenAdpValue } from '../../../api/weight-units.js'

export const countsBodyweight = S => S?.volumeBodyweight === true

// How much of your body weight a rep moves, by movement pattern. The catalogue has no field for
// it, so this is a short table matched on the name, and anything it does not know counts
// nothing extra rather than a guess.
//  - Hanging and dipping (pull-up, chin-up, muscle-up, bar and ring dips): your whole body hangs
//    from or sits on your hands, so 100 %, the convention Hevy and Strong use too.
//  - Push-ups: the share on the hands measured by Ebben et al. 2011, "Kinetic analysis of several
//    variations of push-ups" (J Strength Cond Res 25(10)): 64 % standard, 49 % on the knees,
//    41 % hands raised (incline), 74 % feet raised (decline).
// Left out on purpose: bench, floor and reverse dips (feet carry an unknown share), wall,
// handstand and pike push-ups, scapular pulls, stretches, form checks, holds, and every band or partner "assisted" variant,
// where nobody knows how much the band took.
const SKIP = /stretch|form check|scapular|\bhold\b|\bassist(ed)?\b|\bbench\b|\bfloor\b|\bwall\b|reverse (push|dip)|handstand|\bpike\b/i
const PATTERNS = [
  [/\b(pull[- ]?ups?|chin[- ]?ups?|muscle[- ]?ups?)\b/i, 1],
  [/\bdips?\b/i, 1],
  [/push[- ]?ups?.*\bknees?\b|\bknees?\b.*push[- ]?ups?/i, 0.49],
  [/\bincline\b.*push[- ]?ups?/i, 0.41],
  [/\bdecline\b.*push[- ]?ups?/i, 0.74],
  [/push[- ]?ups?/i, 0.64],
]
// Equipment where the logged weight is on top of you (a belt, a vest) or there is none: your body
// is the load. A dumbbell, ball or band variant has a load (or a wobble) of its own.
const BODY_EQ = new Set(['body weight', 'weighted', 'suspension trainer', 'rope'])

/**
 * The share of body weight one rep of this exercise moves, and how the logged weight combines
 * with it: `assisted` (an assistance machine, #232) takes the logged weight off, every other
 * exercise adds it (a dip belt). `null` for exercises that get nothing added.
 */
export function bodyLoadOf(idOrEx) {
  const ex = exerciseOf(idOrEx)
  if (!ex || ex.bp === 'cardio') return null
  const name = String(ex.n || '')
  const assisted = isAssisted(ex)
  if (!assisted && (!BODY_EQ.has(ex.eq) || SKIP.test(name))) return null
  // An assistance machine's name says "assisted"; only its pattern is read.
  const plain = assisted ? name.replace(/\bassist(ed)?\b/gi, '') : name
  if (assisted && SKIP.test(plain)) return null
  const hit = PATTERNS.find(([re]) => re.test(plain))
  return hit ? { share: hit[1], assisted } : null
}

/**
 * The body weight a session was done at: the one checked in for it (`w.bw`), else read off the
 * weigh-in log at its start (between two weigh-ins, the line between them; else the nearest one,
 * before or after, so a weigh-in synced late still lands on it). 0 with none.
 */
export function bodyweightFor(w, S) {
  const own = Number(w?.bw)
  if (own > 0) return own
  const log = Array.isArray(S?.bodyweight) ? S.bodyweight : []
  // When it started; a session with no start time sits at noon of its day, as workoutAt has it
  // (lib/history.js, which imports this file). Between two weigh-ins, the line between them; else
  // the nearest, however far (lib/bodyweight.js bodyweightAt): a pull-up always moves something.
  const at = Number.isFinite(w?.start) ? w.start : new Date(w?.d + 'T12:00:00').getTime()
  if (!Number.isFinite(at)) {
    const pts = log.filter(b => b?.d && Number(b.w) > 0)
    return pts.length ? Number(pts.reduce((a, b) => (String(b.d) >= String(a.d) ? b : a)).w) : 0
  }
  return bodyweightAt(log, at, Infinity) || 0
}

// ADP freezes the body weight an exposure is judged against. Unlike bodyweightFor, this never
// interpolates or reaches forward: a session uses the weight checked in for it, else the newest
// reading taken at or before its start within the native 30-day freshness window. 0 is "none".
// A pre-freeze record can still carry the workout's own recorded weight. An
// explicit frozen unknown wins too; historical reads must never consult today's log.
export function recordedAdpBw(w, unit = 'kg') {
  const value = Number(w && Object.hasOwn(w, 'adpBw') ? frozenAdpValue(w.adpBw, unit) : w?.bw)
  return Number.isFinite(value) && value > 0 ? value : 0
}

const ADP_BW_MAX_AGE_DAYS = 30
export function bodyweightForAdp(w, S) {
  const own = Number(w?.bw)
  if (Number.isFinite(own) && own > 0) return own
  const at = Number.isFinite(w?.start) ? w.start : new Date(w?.d + 'T00:00:00').getTime()
  if (!Number.isFinite(at)) return 0
  const limit = ADP_BW_MAX_AGE_DAYS * 86400000
  let best = null
  for (const b of Array.isArray(S?.bodyweight) ? S.bodyweight : []) {
    for (const r of readingsOf(b)) {
      // readingsOf gives a legacy row a clock time only when its stamp is on its own day.
      const t = !Array.isArray(b.ins) && r.at ? r.t : readingAt(b.d, r.at)
      if (!Number.isFinite(r.w) || !(r.w > 0) || (!r.at && b.d === dayOf(at)) || !Number.isFinite(t) || t > at || at - t > limit) continue
      if (!best || t > best.t) best = { w: Number(r.w), t }
    }
  }
  return best ? best.w : 0
}
