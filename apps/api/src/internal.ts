import { Hono } from "hono";
import { LEASE, TIERS } from "../../../config/limits";
import { authenticateWorker, type WorkerActor } from "./auth/authenticate";
import type { Env } from "./env";
import { claimJob } from "./jobs/claim";
import { complete, fail, heartbeat, release, sourceLost } from "./jobs/state";
import type { FailureClass, Job } from "./jobs/types";
import { storeFor } from "./storage";
import { audioKey } from "./storage/store";
import { nowS } from "./util";

/** The worker protocol. Workers call in; the control plane never calls a worker. */
type Ctx = { Bindings: Env; Variables: { worker: WorkerActor } };
export const internalApi = new Hono<Ctx>();

internalApi.use("*", async (c, next) => {
  const worker = await authenticateWorker(c.req.raw, c.env);
  if (!worker) return c.json({ reason: "unauthorized" }, 401);
  c.set("worker", worker);
  await next();
  c.header("Cache-Control", "no-store");
});

const str = (v: unknown, max = 128): string | undefined => (typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

async function jsonBody(req: Request): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null);
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

internalApi.post("/claim", async (c) => {
  const body = await jsonBody(c.req.raw);
  const instanceId = str(body.instance_id);
  if (!instanceId) return c.json({ reason: "invalid_request" }, 400);

  const job = await claimJob(c.env.DB, {
    now: nowS(),
    instanceId,
    workerId: c.get("worker").workerId,
    pipelineVersion: str(body.pipeline_version),
    arch: str(body.arch, 32),
  });
  if (!job) return c.body(null, 204);
  return c.json({
    job: {
      id: job.id,
      epoch: job.lease_epoch,
      source_bytes: job.source_bytes,
      part_count: job.part_count,
      part_bytes: job.part_bytes,
      key_envelope: job.key_envelope,
      transcript_recipient: job.transcript_recipient,
      max_duration_s: (TIERS[job.tier as keyof typeof TIERS] ?? TIERS.anonymous).maxDurationS,
      lease_expires_at: job.lease_expires_at,
      attempt_deadline_at: job.attempt_deadline_at,
    },
    heartbeat_s: LEASE.heartbeatS,
  });
});

internalApi.get("/jobs/:id/audio", async (c) => {
  const id = c.req.param("id");
  const epoch = Number(c.req.query("epoch"));
  // Fenced: only the current lease holder may read the audio.
  const job = await c.env.DB.prepare(`SELECT * FROM jobs WHERE id = ?1 AND status = 'processing' AND lease_epoch = ?2`)
    .bind(id, epoch)
    .first<Job>();
  if (!job) return c.json({ reason: "lease_lost" }, 409);

  const object = await storeFor(c.env).get(audioKey(id));
  if (!object) {
    await sourceLost(c.env.DB, { jobId: id, epoch, now: nowS() });
    return c.json({ reason: "source_lost" }, 404);
  }
  return new Response(object.body, {
    headers: { "Content-Type": "application/octet-stream", "Content-Length": String(object.bytes), "Cache-Control": "no-store" },
  });
});

internalApi.post("/jobs/:id/heartbeat", async (c) => {
  const body = await jsonBody(c.req.raw);
  const epoch = num(body.epoch);
  if (epoch === undefined) return c.json({ reason: "invalid_request" }, 400);
  const result = await heartbeat(c.env.DB, {
    jobId: c.req.param("id"), epoch, now: nowS(), progress: num(body.progress), durationS: num(body.duration_s),
  });
  return c.json(result);
});

internalApi.post("/jobs/:id/complete", async (c) => {
  const id = c.req.param("id");
  const ciphertext = await c.req.arrayBuffer();
  // A transcript of an hour of speech is about 60 kB; D1 allows 2 MB a row.
  if (ciphertext.byteLength === 0 || ciphertext.byteLength > 1_500_000) return c.json({ reason: "invalid_request" }, 400);

  const durationHeader = Number(c.req.header("X-Duration-S"));
  const result = await complete(c.env.DB, {
    jobId: id, now: nowS(), ciphertext,
    pipelineVersion: str(c.req.header("X-Pipeline-Version")),
    durationS: Number.isFinite(durationHeader) && durationHeader > 0 ? Math.round(durationHeader) : undefined,
  });
  if (result === "gone") return c.json({ result }, 410); // the worker drops its copy
  if (result === "stored") await storeFor(c.env).delete(audioKey(id)); // the audio's job is done
  return c.json({ result });
});

internalApi.post("/jobs/:id/fail", async (c) => {
  const body = await jsonBody(c.req.raw);
  const epoch = num(body.epoch);
  const failureClass = str(body.class) as FailureClass | undefined;
  const code = str(body.code, 64);
  if (epoch === undefined || !code || !failureClass || !["input", "infrastructure", "worker"].includes(failureClass)) {
    return c.json({ reason: "invalid_request" }, 400);
  }
  const applied = await fail(c.env.DB, { jobId: c.req.param("id"), epoch, now: nowS(), failureClass, code });
  return c.json({ applied }, applied ? 200 : 409);
});

internalApi.post("/jobs/:id/release", async (c) => {
  const epoch = num((await jsonBody(c.req.raw)).epoch);
  if (epoch === undefined) return c.json({ reason: "invalid_request" }, 400);
  const applied = await release(c.env.DB, { jobId: c.req.param("id"), epoch, now: nowS() });
  return c.json({ applied }, applied ? 200 : 409);
});
