import type { Actor } from "./authenticate";

/**
 * The one access rule for jobs: the owner's browser, or anyone holding the
 * job's private link. Callers answer 404 for both "no such job" and "not
 * yours", so job ids cannot be probed.
 */
export function canAccessJob(actor: Actor, job: { owner_id: string; token_hash: string }): boolean {
  if (actor.kind === "owner" && actor.ownerId === job.owner_id) return true;
  return actor.linkTokenHash !== undefined && timingSafeEqual(actor.linkTokenHash, job.token_hash);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
