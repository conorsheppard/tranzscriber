import { LEASE, RETENTION, TIERS } from "../../../../config/limits";
import type { Job } from "./types";

/**
 * Jobs whose lease lapsed and whose retry budget is spent become `failed`.
 * Runs in the same batch as the claim, before it.
 *
 * ?1 now, ?2 reclaim back-off seconds, ?3 failed-audio retention seconds
 */
const FAIL_EXHAUSTED = `
UPDATE jobs
   SET status = 'failed', error_class = 'worker', error_code = 'attempts_exhausted',
       failures = failures + 1, finished_at = ?1, purge_audio_after = ?1 + ?3,
       lease_owner = NULL, lease_expires_at = NULL
 WHERE status = 'processing'
   AND lease_expires_at + ?2 * failures < ?1
   AND failures + 1 >= max_failures`;

/**
 * Claim one job: the best queued job, or a job whose lease lapsed.
 *
 * Why it is shaped this way:
 * - One statement, so two workers can never take the same job. D1 runs a
 *   batch as a transaction; the outer status re-check keeps the statement
 *   correct on databases that do not serialise writes.
 * - Two sub-selects, each an AND-connected query on one status value, so each
 *   can use the partial index `jobs_live`. A single OR query could not, and
 *   every idle poll would then scan the whole table against D1's daily
 *   rows-read limit.
 * - `lease_epoch` rises on every claim and is the fencing token. `failures`
 *   rises only when a lapsed lease is taken over, i.e. the last attempt died.
 *   SET expressions see the row's old values, so `status = 'processing'` here
 *   means "this is a takeover".
 * - The attempt deadline is computed from the selected row's own audio length.
 *
 * ?1 now, ?2 instance id, ?3 worker id, ?4 lease seconds, ?5 deadline factor,
 * ?6 minimum deadline seconds, ?7 fallback audio length, ?8 reclaim back-off seconds
 */
const CLAIM = `
UPDATE jobs
   SET status = 'processing',
       lease_epoch = lease_epoch + 1,
       failures = failures + (status = 'processing'),
       lease_owner = ?2, lease_worker = ?3,
       lease_expires_at = ?1 + ?4,
       attempt_deadline_at = ?1 + MAX(?6, CAST(?5 * COALESCE(duration_actual_s, duration_declared_s, ?7) AS INTEGER)),
       started_at = COALESCE(started_at, ?1)
 WHERE id = (SELECT id FROM (
               SELECT * FROM (SELECT id, priority, sched_key FROM jobs
                               WHERE status = 'queued' AND run_after <= ?1
                               ORDER BY priority DESC, sched_key LIMIT 1)
               UNION ALL
               SELECT * FROM (SELECT id, priority, sched_key FROM jobs
                               WHERE status = 'processing'
                                 AND lease_expires_at + ?8 * failures < ?1
                                 AND failures + 1 < max_failures
                               ORDER BY priority DESC, sched_key LIMIT 1))
             ORDER BY priority DESC, sched_key LIMIT 1)
   AND (status = 'queued' OR (status = 'processing' AND lease_expires_at < ?1))
RETURNING *`;

export const CLAIM_SQL = CLAIM;

export interface ClaimInput {
  now: number;
  instanceId: string;
  workerId: string;
  pipelineVersion?: string;
  arch?: string;
}

/** Record the poll (liveness), retire exhausted jobs, and claim at most one job. */
export async function claimJob(db: D1Database, input: ClaimInput): Promise<Job | null> {
  const results = await db.batch<Job>([
    db
      .prepare(
        `UPDATE workers SET last_seen_at = ?1, pipeline_version = COALESCE(?2, pipeline_version),
                arch = COALESCE(?3, arch) WHERE id = ?4`,
      )
      .bind(input.now, input.pipelineVersion ?? null, input.arch ?? null, input.workerId),
    db.prepare(FAIL_EXHAUSTED).bind(input.now, LEASE.reclaimBackoffS, RETENTION.failedAudioS),
    db
      .prepare(CLAIM)
      .bind(
        input.now,
        input.instanceId,
        input.workerId,
        LEASE.leaseS,
        LEASE.deadlineFactor,
        LEASE.minDeadlineS,
        TIERS.invited.maxDurationS,
        LEASE.reclaimBackoffS,
      ),
  ]);
  return results[2]?.results[0] ?? null;
}
