/**
 * Every operational limit lives here. Nothing else in the code base holds a
 * limit as a constant. Changing a value is a reviewed commit plus a deploy.
 */

export type Tier = "anonymous" | "invited";

export interface TierLimits {
  /** Largest plaintext file accepted, in bytes. */
  maxFileBytes: number;
  /** Longest audio accepted, in seconds (declared by the browser, measured by the worker). */
  maxDurationS: number;
  /** Jobs one owner may have queued or processing at once. */
  maxActiveJobs: number;
  /** How long a finished transcript is kept, in seconds. */
  transcriptRetentionS: number;
  /** Queue priority; higher runs first. */
  priority: number;
}

const MIB = 1024 * 1024;
const HOUR = 3600;
const DAY = 24 * HOUR;

export const TIERS: Record<Tier, TierLimits> = {
  anonymous: {
    maxFileBytes: 30 * 1000 * 1000,
    maxDurationS: 10 * 60,
    maxActiveJobs: 1,
    transcriptRetentionS: 1 * DAY,
    priority: 0,
  },
  invited: {
    maxFileBytes: 95 * 1000 * 1000,
    maxDurationS: 65 * 60,
    maxActiveJobs: 2,
    transcriptRetentionS: 7 * DAY,
    priority: 10,
  },
};

export const UPLOAD = {
  /** Plaintext bytes per part. Each stored part is this plus the 16-byte GCM tag. */
  partBytes: 32 * MIB,
  /** An upload that is not completed within this time expires. */
  resumeWindowS: 1 * DAY,
};

export const LEASE = {
  /** A claim or heartbeat keeps a job for this long. */
  leaseS: 120,
  /** Workers are told to heartbeat this often. */
  heartbeatS: 30,
  /** An attempt may run for this multiple of the audio length... */
  deadlineFactor: 1.5,
  /** ...but never less than this. */
  minDeadlineS: 300,
  /** Attempts that may die before a job is failed. */
  maxFailures: 3,
  /** A lapsed lease is reclaimable after this many seconds per earlier failure. */
  reclaimBackoffS: 60,
  /** Infrastructure failures (download, control plane) are retried this many times. */
  maxInfraRetries: 12,
  /** A worker counts as online if it polled within this time. */
  onlineWindowS: 90,
};

export const RETENTION = {
  /** Audio is kept this long after any failure, so a job can be re-run. */
  failedAudioS: 1 * DAY,
  /** A job may wait in the queue this long before it expires. */
  maxQueueAgeS: 7 * DAY,
  /** Job metadata (no content) is kept this long for service-level reporting. */
  jobMetadataS: 30 * DAY,
};

export const BUDGETS = {
  /** Jobs accepted per UTC day, all tiers. */
  jobsPerDay: 150,
  /**
   * Object-store requests per UTC day. Oracle allows 50,000 a month; 1,300 a
   * day is at most 40,300 a month, so meeting this guarantees the monthly limit.
   */
  storageRequestsPerDay: 1300,
  /** Bytes of audio that may be stored at once. */
  storageBytes: 15 * 1000 * 1000 * 1000,
};

export const TAG_BYTES = 16;

/** Number of parts a plaintext file of `bytes` is split into. */
export function partCount(bytes: number): number {
  return Math.max(1, Math.ceil(bytes / UPLOAD.partBytes));
}
