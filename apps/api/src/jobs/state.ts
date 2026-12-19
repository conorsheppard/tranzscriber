import { LEASE, RETENTION, TIERS, type Tier } from "../../../../config/limits";
import type { FailureClass, Job } from "./types";

/**
 * Every job state change after acceptance happens in this file, as a single
 * conditional UPDATE. A statement that matches no row changes nothing, so
 * each transition is safe to repeat: D1 can commit a write whose response is
 * lost, and the caller will retry.
 */

export type HeartbeatResult =
  | { state: "ok"; leaseExpiresAt: number }
  /** Another instance holds the job now. The worker should finish and submit anyway. */
  | { state: "lost" }
  /** The job no longer wants a result (cancelled, deleted, or already done). */
  | { state: "stop" };

export async function heartbeat(
  db: D1Database,
  a: { jobId: string; epoch: number; now: number; progress?: number; durationS?: number },
): Promise<HeartbeatResult> {
  // Fenced by epoch only, not by expiry: a heartbeat from the current holder
  // revives a lease that lapsed but that nobody has taken over (for example
  // after a control-plane outage). The lease never extends past the deadline.
  const row = await db
    .prepare(
      `UPDATE jobs
          SET lease_expires_at = MIN(?1 + ?2, attempt_deadline_at),
              progress = COALESCE(?3, progress),
              duration_actual_s = COALESCE(?4, duration_actual_s)
        WHERE id = ?5 AND status = 'processing' AND lease_epoch = ?6
    RETURNING lease_expires_at`,
    )
    .bind(a.now, LEASE.leaseS, a.progress ?? null, a.durationS ?? null, a.jobId, a.epoch)
    .first<{ lease_expires_at: number }>();
  if (row) return { state: "ok", leaseExpiresAt: row.lease_expires_at };

  const job = await db.prepare(`SELECT status FROM jobs WHERE id = ?1`).bind(a.jobId).first<{ status: string }>();
  if (!job || job.status === "succeeded" || job.status === "cancelled") return { state: "stop" };
  return { state: "lost" };
}

export type CompleteResult = "stored" | "duplicate" | "gone";

/**
 * Store a finished transcript.
 *
 * Deliberately NOT fenced by epoch: a result is accepted from any attempt
 * unless the user cancelled the job or it already has a result. Finished work
 * is never thrown away because a lease lapsed, another worker took over, or
 * the job was marked failed while the control plane was unreachable.
 */
export async function complete(
  db: D1Database,
  a: { jobId: string; now: number; ciphertext: ArrayBuffer; pipelineVersion?: string; durationS?: number },
): Promise<CompleteResult> {
  const job = await db.prepare(`SELECT status, tier FROM jobs WHERE id = ?1`).bind(a.jobId).first<{ status: string; tier: string }>();
  if (!job || job.status === "cancelled") return "gone";
  if (job.status === "succeeded") return "duplicate";

  const retention = (TIERS[job.tier as Tier] ?? TIERS.anonymous).transcriptRetentionS;
  const results = await db.batch([
    db
      .prepare(
        `UPDATE jobs
            SET status = 'succeeded', finished_at = ?1, progress = 1,
                purge_audio_after = ?1, purge_after = ?1 + ?2,
                pipeline_version = COALESCE(?3, pipeline_version),
                duration_actual_s = COALESCE(?4, duration_actual_s),
                error_class = NULL, error_code = NULL,
                lease_owner = NULL, lease_expires_at = NULL
          WHERE id = ?5 AND status IN ('queued', 'processing', 'failed', 'expired')`,
      )
      .bind(a.now, retention, a.pipelineVersion ?? null, a.durationS ?? null, a.jobId),
    // Only if the update above took effect, and only once.
    db
      .prepare(
        `INSERT INTO transcripts (job_id, format, ciphertext, bytes, created_at)
         SELECT ?1, 'age-v1', ?2, ?3, ?4
          WHERE EXISTS (SELECT 1 FROM jobs WHERE id = ?1 AND status = 'succeeded')
            AND NOT EXISTS (SELECT 1 FROM transcripts WHERE job_id = ?1)`,
      )
      .bind(a.jobId, a.ciphertext, a.ciphertext.byteLength, a.now),
  ]);
  if ((results[0]?.meta.changes ?? 0) > 0) return "stored";
  // Lost a race with a cancel or another completion between the read and the batch.
  const after = await db.prepare(`SELECT status FROM jobs WHERE id = ?1`).bind(a.jobId).first<{ status: string }>();
  return after?.status === "succeeded" ? "duplicate" : "gone";
}

/** Report a failed attempt. Fenced: only the current lease holder may fail a job. */
export async function fail(
  db: D1Database,
  a: { jobId: string; epoch: number; now: number; failureClass: FailureClass; code: string },
): Promise<boolean> {
  const fence = `id = ?1 AND status = 'processing' AND lease_epoch = ?2`;
  let sql: string;
  switch (a.failureClass) {
    case "input":
      // The file itself cannot be transcribed. Terminal, but the audio is kept
      // for a day: if a faulty worker release mislabels good files, they can be re-run.
      sql = `UPDATE jobs SET status = 'failed', error_class = 'input', error_code = ?3, finished_at = ?4,
                    purge_audio_after = ?4 + ${RETENTION.failedAudioS}, lease_owner = NULL, lease_expires_at = NULL
              WHERE ${fence}`;
      break;
    case "infrastructure":
      // Not the job's fault and not the worker's: retry later without spending
      // the failure budget, but not forever.
      sql = `UPDATE jobs SET
                    status = CASE WHEN infra_retries + 1 >= ${LEASE.maxInfraRetries} THEN 'failed' ELSE 'queued' END,
                    error_class = 'infrastructure', error_code = ?3,
                    finished_at = CASE WHEN infra_retries + 1 >= ${LEASE.maxInfraRetries} THEN ?4 ELSE NULL END,
                    purge_audio_after = CASE WHEN infra_retries + 1 >= ${LEASE.maxInfraRetries} THEN ?4 + ${RETENTION.failedAudioS} ELSE NULL END,
                    run_after = ?4 + MIN(3600, 30 * (1 << MIN(infra_retries, 7))),
                    infra_retries = infra_retries + 1, lease_owner = NULL, lease_expires_at = NULL
              WHERE ${fence}`;
      break;
    case "worker":
      sql = `UPDATE jobs SET
                    status = CASE WHEN failures + 1 >= max_failures THEN 'failed' ELSE 'queued' END,
                    error_class = 'worker',
                    error_code = CASE WHEN failures + 1 >= max_failures THEN 'attempts_exhausted' ELSE ?3 END,
                    finished_at = CASE WHEN failures + 1 >= max_failures THEN ?4 ELSE NULL END,
                    purge_audio_after = CASE WHEN failures + 1 >= max_failures THEN ?4 + ${RETENTION.failedAudioS} ELSE NULL END,
                    run_after = ?4 + ${LEASE.reclaimBackoffS} * (failures + 1),
                    failures = failures + 1, lease_owner = NULL, lease_expires_at = NULL
              WHERE ${fence}`;
      break;
  }
  const res = await db.prepare(sql).bind(a.jobId, a.epoch, a.code, a.now).run();
  return res.meta.changes > 0;
}

/**
 * Missing audio can never succeed on retry, so it is terminal at once.
 * (After a database restore, a job may reappear whose audio was already deleted.)
 */
export async function sourceLost(db: D1Database, a: { jobId: string; epoch: number; now: number }): Promise<void> {
  await db
    .prepare(
      `UPDATE jobs SET status = 'failed', error_class = 'infrastructure', error_code = 'source_lost',
              finished_at = ?3, lease_owner = NULL, lease_expires_at = NULL
        WHERE id = ?1 AND status = 'processing' AND lease_epoch = ?2`,
    )
    .bind(a.jobId, a.epoch, a.now)
    .run();
}

/** Hand a job back untouched (graceful shutdown). Fenced; spends nothing. */
export async function release(db: D1Database, a: { jobId: string; epoch: number; now: number }): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE jobs SET status = 'queued', run_after = ?3, lease_owner = NULL, lease_expires_at = NULL
        WHERE id = ?1 AND status = 'processing' AND lease_epoch = ?2`,
    )
    .bind(a.jobId, a.epoch, a.now)
    .run();
  return res.meta.changes > 0;
}

/** True if any worker polled recently or holds a live lease (a busy worker does not poll). */
export async function workerOnline(db: D1Database, now: number): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM workers WHERE disabled = 0 AND quarantined_at IS NULL AND last_seen_at >= ?1)
           OR EXISTS (SELECT 1 FROM jobs WHERE status = 'processing' AND lease_expires_at >= ?2) AS online`,
    )
    .bind(now - LEASE.onlineWindowS, now)
    .first<{ online: number }>();
  return row?.online === 1;
}

export type { Job };
