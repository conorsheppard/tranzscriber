import type { Env } from "../env";
import type { Tier } from "../../../../config/limits";
import { sha256Hex } from "../util";

/**
 * The one place that turns a request into "who is asking". Routes never read
 * cookies or tokens themselves, so adding accounts later changes this file
 * and not the routes.
 */
export type Actor =
  | { kind: "owner"; ownerId: string; tier: Tier; linkTokenHash?: string }
  | { kind: "anonymous"; linkTokenHash?: string };

export interface WorkerActor {
  workerId: string;
}

/** `__Host-` binds the cookie to this exact host over HTTPS; plain HTTP (local dev) cannot use it. */
export function cookieName(req: Request): string {
  return new URL(req.url).protocol === "https:" ? "__Host-tz_owner" : "tz_owner";
}

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

export async function authenticate(req: Request, env: Env): Promise<Actor> {
  // A private link carries an access token for one job, sent as a header.
  const linkToken = req.headers.get("X-Job-Token");
  const linkTokenHash = linkToken ? await sha256Hex(linkToken) : undefined;

  const cookie = readCookie(req, cookieName(req));
  if (cookie) {
    const owner = await env.DB.prepare(`SELECT id, tier FROM owners WHERE cookie_hash = ?1 AND disabled_at IS NULL`)
      .bind(await sha256Hex(cookie))
      .first<{ id: string; tier: Tier }>();
    if (owner) return { kind: "owner", ownerId: owner.id, tier: owner.tier, linkTokenHash };
  }
  return { kind: "anonymous", linkTokenHash };
}

export async function authenticateWorker(req: Request, env: Env): Promise<WorkerActor | null> {
  const header = req.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const row = await env.DB.prepare(`SELECT id FROM workers WHERE token_hash = ?1 AND disabled = 0`)
    .bind(await sha256Hex(header.slice(7)))
    .first<{ id: string }>();
  return row ? { workerId: row.id } : null;
}
