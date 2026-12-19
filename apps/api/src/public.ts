import { Hono } from "hono";
import { LEASE, RETENTION, TAG_BYTES, UPLOAD, partCount } from "../../../config/limits";
import { authenticate, cookieName, type Actor } from "./auth/authenticate";
import { canAccessJob } from "./auth/policy";
import type { Env } from "./env";
import { workerOnline } from "./jobs/state";
import type { Job } from "./jobs/types";
import { resolveLimits } from "./limits";
import { storeFor } from "./storage";
import { audioKey, type StoredPart } from "./storage/store";
import { nowS, randomId, sha256Hex } from "./util";

type Ctx = { Bindings: Env; Variables: { actor: Actor } };
export const publicApi = new Hono<Ctx>();

const AGE_RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/;

/** Machine-readable errors: the interface maps each `reason` to one message. */
function problem(status: number, reason: string, extra: Record<string, unknown> = {}): Response {
  return Response.json({ reason, ...extra }, { status });
}

/** Unknown and unauthorised jobs get the same answer, so ids cannot be probed. */
const NOT_FOUND = () => problem(404, "not_found");

publicApi.use("*", async (c, next) => {
  // Cross-site request forgery defence for cookie-authenticated calls: a
  // browser always sends Origin on state-changing requests, and it must be ours.
  const origin = c.req.header("Origin");
  if (origin && c.req.method !== "GET" && c.req.method !== "HEAD") {
    const own = new URL(c.req.url).origin;
    if (origin !== own && origin !== c.env.DEV_ORIGIN) return problem(403, "bad_origin");
  }
  c.set("actor", await authenticate(c.req.raw, c.env));
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
});

publicApi.get("/health", (c) => c.json({ ok: true }));

publicApi.get("/status", async (c) => {
  const actor = c.get("actor");
  const tier = actor.kind === "owner" ? actor.tier : "anonymous";
  const online = await workerOnline(c.env.DB, nowS());
  return c.json({
    state: c.env.MODE_OVERRIDE ?? (online ? "open" : "paused_no_worker"),
    worker_online: online,
    tier,
    limits: { max_file_bytes: resolveLimits(tier).maxFileBytes, max_duration_s: resolveLimits(tier).maxDurationS },
    audio_recipients: recipients(c.env),
  });
});

function recipients(env: Env): string[] {
  return env.AUDIO_RECIPIENTS.split(",").map((s) => s.trim()).filter(Boolean);
}

interface CreateBody {
  source_bytes: number;
  duration_s?: number;
  key_envelope: string;
  transcript_recipient: string;
  access_token: string;
}

function parseCreate(body: unknown): CreateBody | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (!Number.isSafeInteger(b.source_bytes) || (b.source_bytes as number) <= 0) return null;
  if (b.duration_s !== undefined && (!Number.isFinite(b.duration_s) || (b.duration_s as number) <= 0)) return null;
  if (typeof b.key_envelope !== "string" || b.key_envelope.length === 0 || b.key_envelope.length > 8192) return null;
  if (typeof b.transcript_recipient !== "string" || !AGE_RECIPIENT.test(b.transcript_recipient)) return null;
  if (typeof b.access_token !== "string" || b.access_token.length < 22 || b.access_token.length > 128) return null;
  return b as unknown as CreateBody;
}

function uploadDescriptor(job: Pick<Job, "id" | "part_count" | "part_bytes">) {
  // The server says how to upload. A different strategy (direct to storage,
  // other part sizes) can replace this without changing the job model.
  return {
    part_bytes: job.part_bytes,
    part_count: job.part_count,
    parts: Array.from({ length: job.part_count }, (_, i) => `/v1/jobs/${job.id}/parts/${i + 1}`),
    complete: `/v1/jobs/${job.id}/upload/complete`,
  };
}

publicApi.post("/jobs", async (c) => {
  const env = c.env;
  const now = nowS();
  let actor = c.get("actor");
  const idempotencyKey = c.req.header("Idempotency-Key")?.slice(0, 64) ?? null;

  // A retried create returns the job it already made. This runs before any
  // other check so that a retry can never be refused or create a duplicate.
  if (idempotencyKey && actor.kind === "owner") {
    const existing = await env.DB.prepare(`SELECT * FROM jobs WHERE owner_id = ?1 AND idempotency_key = ?2`)
      .bind(actor.ownerId, idempotencyKey)
      .first<Job>();
    if (existing) return c.json({ id: existing.id, status: existing.status, upload: uploadDescriptor(existing) });
  }

  if (env.MODE_OVERRIDE) return problem(503, env.MODE_OVERRIDE);
  if (recipients(env).length === 0) return problem(503, "not_configured");

  const body = parseCreate(await c.req.json().catch(() => null));
  if (!body) return problem(400, "invalid_request");

  const tier = actor.kind === "owner" ? actor.tier : "anonymous";
  const limits = resolveLimits(tier);
  if (body.source_bytes > limits.maxFileBytes) return problem(413, "file_too_large", { max_bytes: limits.maxFileBytes });
  if (body.duration_s && body.duration_s > limits.maxDurationS) {
    return problem(413, "audio_too_long", { max_duration_s: limits.maxDurationS });
  }

  let setCookie: string | null = null;
  if (actor.kind === "owner") {
    const active = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM jobs WHERE owner_id = ?1 AND status IN ('awaiting_upload', 'queued', 'processing')
          AND (status != 'awaiting_upload' OR upload_expires_at > ?2)`,
    )
      .bind(actor.ownerId, now)
      .first<{ n: number }>();
    if ((active?.n ?? 0) >= limits.maxActiveJobs) return problem(429, "too_many_active_jobs", { max: limits.maxActiveJobs });
  } else {
    // First job from this browser: create its owner record. Nothing is written
    // for visitors who only look at the page.
    const cookie = randomId(32);
    const ownerId = randomId();
    await env.DB.prepare(`INSERT INTO owners (id, cookie_hash, tier, created_at) VALUES (?1, ?2, 'anonymous', ?3)`)
      .bind(ownerId, await sha256Hex(cookie), now)
      .run();
    const name = cookieName(c.req.raw);
    const secure = name.startsWith("__Host-") ? "; Secure" : "";
    setCookie = `${name}=${cookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${90 * 86400}${secure}`;
    actor = { kind: "owner", ownerId, tier: "anonymous" };
  }

  const id = randomId();
  const parts = partCount(body.source_bytes);
  const store = storeFor(env);
  const uploadId = parts > 1 ? await store.createUpload(audioKey(id)) : null;

  await env.DB.prepare(
    `INSERT INTO jobs (id, owner_id, tier, status, priority, sched_key, max_failures, source_bytes, part_count, part_bytes,
                       upload_id, key_envelope, transcript_recipient, duration_declared_s, token_hash, idempotency_key,
                       created_at, upload_expires_at)
     VALUES (?1, ?2, ?3, 'awaiting_upload', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
  )
    .bind(
      id, actor.ownerId, tier, limits.priority, Date.now(), LEASE.maxFailures, body.source_bytes, parts, UPLOAD.partBytes,
      uploadId, body.key_envelope, body.transcript_recipient, body.duration_s ? Math.ceil(body.duration_s) : null,
      await sha256Hex(body.access_token), idempotencyKey, now, now + UPLOAD.resumeWindowS,
    )
    .run();
  await env.DB.prepare(`UPDATE owners SET last_job_at = ?1 WHERE id = ?2`).bind(now, actor.ownerId).run();

  const res = c.json(
    { id, status: "awaiting_upload", upload: uploadDescriptor({ id, part_count: parts, part_bytes: UPLOAD.partBytes }) },
    201,
  );
  if (setCookie) res.headers.append("Set-Cookie", setCookie);
  return res;
});

async function loadJob(c: { env: Env; get: (k: "actor") => Actor }, id: string): Promise<Job | null> {
  const job = await c.env.DB.prepare(`SELECT * FROM jobs WHERE id = ?1`).bind(id).first<Job>();
  return job && canAccessJob(c.get("actor"), job) ? job : null;
}

/** Ciphertext size of part `n`: its plaintext share plus the GCM tag. */
function expectedPartBytes(job: Job, n: number): number {
  const plain = n < job.part_count ? job.part_bytes : job.source_bytes - job.part_bytes * (job.part_count - 1);
  return plain + TAG_BYTES;
}

publicApi.put("/jobs/:id/parts/:n", async (c) => {
  const job = await loadJob(c, c.req.param("id"));
  if (!job) return NOT_FOUND();
  const now = nowS();
  if (job.status !== "awaiting_upload") return problem(409, "upload_closed");
  if (job.upload_expires_at <= now) return problem(410, "upload_expired");

  const n = Number(c.req.param("n"));
  if (!Number.isInteger(n) || n < 1 || n > job.part_count) return problem(400, "invalid_part");

  // The size is fixed by what was declared at creation, so a caller cannot
  // store more than its tier allows, and the body is rejected before any of it is read.
  const length = Number(c.req.header("Content-Length"));
  if (length !== expectedPartBytes(job, n)) return problem(400, "wrong_part_size", { expected: expectedPartBytes(job, n) });
  const body = c.req.raw.body;
  if (!body) return problem(400, "invalid_request");

  const store = storeFor(c.env);
  const key = audioKey(job.id);
  const stored: StoredPart = job.upload_id
    ? await store.putPart(key, job.upload_id, n, body, length)
    : await store.put(key, body, length);

  // json_set is one atomic statement, so concurrent parts cannot overwrite each other's record.
  await c.env.DB.prepare(`UPDATE jobs SET upload_parts = json_set(upload_parts, '$.' || ?1, json(?2)) WHERE id = ?3`)
    .bind(String(n), JSON.stringify(stored), job.id)
    .run();
  return c.json({ part: n, stored: true });
});

function storedParts(job: Job): Record<string, StoredPart> {
  return JSON.parse(job.upload_parts) as Record<string, StoredPart>;
}

publicApi.get("/jobs/:id/upload", async (c) => {
  const job = await loadJob(c, c.req.param("id"));
  if (!job) return NOT_FOUND();
  return c.json({
    status: job.status,
    stored_parts: Object.keys(storedParts(job)).map(Number).sort((a, b) => a - b),
    upload: uploadDescriptor(job),
  });
});

publicApi.post("/jobs/:id/upload/complete", async (c) => {
  const job = await loadJob(c, c.req.param("id"));
  if (!job) return NOT_FOUND();
  const now = nowS();
  // Safe to repeat: a second call after success just reports the state.
  if (job.status !== "awaiting_upload") return c.json({ id: job.id, status: job.status });
  if (job.upload_expires_at <= now) return problem(410, "upload_expired");

  const parts = storedParts(job);
  const missing = Array.from({ length: job.part_count }, (_, i) => i + 1).filter((n) => !parts[String(n)]);
  if (missing.length > 0) return problem(409, "parts_missing", { missing });

  if (job.upload_id) {
    await storeFor(c.env).commit(
      audioKey(job.id),
      job.upload_id,
      Object.entries(parts).map(([n, p]) => ({ partNumber: Number(n), etag: p.etag })).sort((a, b) => a.partNumber - b.partNumber),
    );
  }
  // Only now is the job accepted: the audio is durably stored AND the row says queued.
  await c.env.DB.prepare(
    `UPDATE jobs SET status = 'queued', queued_at = ?1, run_after = ?1, max_wait_until = ?1 + ?2
      WHERE id = ?3 AND status = 'awaiting_upload'`,
  )
    .bind(now, RETENTION.maxQueueAgeS, job.id)
    .run();
  return c.json({ id: job.id, status: "queued" });
});

publicApi.get("/jobs/:id", async (c) => {
  const job = await loadJob(c, c.req.param("id"));
  if (!job) return NOT_FOUND();
  const now = nowS();
  const online = await workerOnline(c.env.DB, now);
  let ahead = 0;
  if (job.status === "queued") {
    const row = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM jobs WHERE status = 'queued' AND (priority > ?1 OR (priority = ?1 AND sched_key < ?2))`,
    )
      .bind(job.priority, job.sched_key)
      .first<{ n: number }>();
    ahead = row?.n ?? 0;
  }
  return c.json({
    id: job.id,
    status: job.status,
    progress: job.progress,
    jobs_ahead: job.status === "queued" ? ahead : undefined,
    worker_online: online,
    error: job.error_class ? { class: job.error_class, code: job.error_code } : undefined,
    expires_at: job.purge_after,
    created_at: job.created_at,
    // The server sets the pace of polling, so it can protect its own daily request budget.
    poll_after_s: job.status === "processing" ? 15 : job.status === "queued" ? Math.min(600, 15 + 30 * ahead) : 0,
  });
});

publicApi.get("/jobs/:id/transcript", async (c) => {
  const job = await loadJob(c, c.req.param("id"));
  if (!job) return NOT_FOUND();
  if (job.status !== "succeeded") return problem(409, "not_ready", { status: job.status });
  // Retention is enforced here as well as by the purge, so a late purge never serves an expired transcript.
  if (job.purge_after !== null && job.purge_after <= nowS()) return problem(410, "expired");
  const row = await c.env.DB.prepare(`SELECT ciphertext FROM transcripts WHERE job_id = ?1`).bind(job.id).first<{ ciphertext: ArrayBuffer }>();
  if (!row) return problem(410, "expired");
  return new Response(new Uint8Array(row.ciphertext), {
    headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
});

publicApi.delete("/jobs/:id", async (c) => {
  const job = await loadJob(c, c.req.param("id"));
  if (!job) return NOT_FOUND();
  const now = nowS();
  // Mark first: from this moment no worker result is accepted and nothing is served.
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE jobs SET status = 'cancelled', finished_at = COALESCE(finished_at, ?1), lease_owner = NULL, lease_expires_at = NULL WHERE id = ?2`).bind(now, job.id),
    c.env.DB.prepare(`DELETE FROM transcripts WHERE job_id = ?1`).bind(job.id),
  ]);
  const store = storeFor(c.env);
  if (job.status === "awaiting_upload" && job.upload_id) await store.abort(audioKey(job.id), job.upload_id).catch(() => {});
  await store.delete(audioKey(job.id));
  return c.json({ id: job.id, status: "cancelled" });
});
