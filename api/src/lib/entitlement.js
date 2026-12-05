// Pure entitlement rules. No I/O, so every branch is unit-tested.
const LIVE_STATUSES = new Set(['active', 'canceled']); // canceled = no renewal, valid until ends_at

export function subscriptionIsLive(sub, now) {
  if (!sub || !LIVE_STATUSES.has(sub.status)) return false;
  return new Date(sub.starts_at) <= now && now < new Date(sub.ends_at);
}

/**
 * @param {{content:{status:string,required_plan:string}, requiredRank:number,
 *          subscription:object|null, plan:object|null, freePlan:object, now:Date}} input
 * @returns {{allowed:true, plan:object}|{allowed:false, code:string, message:string}}
 */
export function evaluateEntitlement({ content, requiredRank, subscription, plan, freePlan, now }) {
  if (!content || content.status !== 'published') {
    return { allowed: false, code: 'CONTENT_UNAVAILABLE', message: 'This title is not available.' };
  }
  const live = subscriptionIsLive(subscription, now);
  const effectivePlan = live && plan ? plan : freePlan;
  if (effectivePlan.tier_rank >= requiredRank) return { allowed: true, plan: effectivePlan };
  if (subscription && !live) {
    return { allowed: false, code: 'SUBSCRIPTION_EXPIRED', message: 'Your subscription has ended. Renew to keep watching.' };
  }
  if (live) {
    return { allowed: false, code: 'TIER_INSUFFICIENT', message: 'Your plan does not include this title.' };
  }
  return { allowed: false, code: 'SUBSCRIPTION_REQUIRED', message: 'A subscription is required to watch this title.' };
}
