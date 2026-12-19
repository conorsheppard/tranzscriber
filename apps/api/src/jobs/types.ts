export type JobStatus =
  | "awaiting_upload"
  | "queued"
  | "processing"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "expired";

export type FailureClass = "input" | "infrastructure" | "worker";

/** A row of the jobs table. */
export interface Job {
  id: string;
  owner_id: string;
  tier: string;
  status: JobStatus;
  priority: number;
  sched_key: number;
  lease_epoch: number;
  failures: number;
  max_failures: number;
  infra_retries: number;
  lease_owner: string | null;
  lease_worker: string | null;
  lease_expires_at: number | null;
  attempt_deadline_at: number | null;
  run_after: number;
  source_bytes: number;
  part_count: number;
  part_bytes: number;
  upload_id: string | null;
  upload_parts: string;
  key_envelope: string;
  transcript_recipient: string;
  duration_declared_s: number | null;
  duration_actual_s: number | null;
  progress: number | null;
  pipeline_version: string | null;
  error_class: string | null;
  error_code: string | null;
  token_hash: string;
  idempotency_key: string | null;
  created_at: number;
  queued_at: number | null;
  started_at: number | null;
  finished_at: number | null;
  upload_expires_at: number;
  max_wait_until: number | null;
  purge_audio_after: number | null;
  purge_after: number | null;
}
