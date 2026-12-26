export interface Env {
  DB: D1Database;
  /** Which audio store adapter to use: "local" (development) or "oci" (deployed, from M4). */
  STORE: string;
  /** Local R2 simulator; present only in the dev environment. */
  LOCAL_AUDIO?: R2Bucket;
  /** Comma-separated age public keys of the audio pool. Browsers wrap content keys to these. */
  AUDIO_RECIPIENTS: string;
  /** Extra origin allowed to call the API (the Vite dev server). Unset in production. */
  DEV_ORIGIN?: string;
  /** Forces a service state: "maintenance" or "paused". */
  MODE_OVERRIDE?: string;
}
