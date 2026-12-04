import { POLICY_NAME } from './progression.js'

/**
 * Presentation-only view of a progression result. The engine remains the source of truth for
 * both the outcome and its explanation; this helper only makes the policy behind that result
 * explicit in the workout guidance.
 */
export function progressionGuidance(plan) {
  // A running programme's target (lib/programmes.js) explains itself, whatever the policy.
  if (plan?.kind === 'programme' && plan.why) return { policyLabel: 'Programme', why: plan.why, prog: plan.prog || null }
  // A deload week of your own (lib/deload-cycle.js) says so, whatever the policy.
  if (plan?.kind === 'deloadweek' && plan.why) return { policyLabel: 'Deload week', why: plan.why, prog: plan.prog || null }
  const why = plan && Object.hasOwn(plan, 'liveWhy') ? plan.liveWhy : plan?.why
  if (!why || plan.kind === 'off' || plan.policy === 'off') return null
  const policyLabel = plan.policy === 'adp' ? 'Progression' : POLICY_NAME[plan.policy]
  if (!policyLabel) return null
  return { policyLabel, why }
}
