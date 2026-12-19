import { TIERS, type Tier, type TierLimits } from "../../../config/limits";

/** The one place that answers "what may this caller do". Plans would replace tiers here. */
export function resolveLimits(tier: Tier): TierLimits {
  return TIERS[tier] ?? TIERS.anonymous;
}
