import { ApiError } from "@tranzscriber/client";

const MB = 1000 * 1000;

/**
 * One plain-language message per server reason. Each says what happened and what to do
 * next; when a file is involved, it says whether the file is safe.
 */
export function explain(err: unknown): string {
  if (err instanceof ApiError) {
    const d = err.detail;
    switch (err.reason) {
      case "file_too_large":
        return `This file is too large. The limit is ${Math.floor(Number(d.max_bytes) / MB)} MB. Converting it to MP3 or M4A usually makes it small enough.`;
      case "audio_too_long":
        return `This recording is too long. The limit is ${Math.floor(Number(d.max_duration_s) / 60)} minutes.`;
      case "too_many_active_jobs":
        return "You already have a file being processed. Wait for it to finish, then try again.";
      case "upload_expired":
        return "This upload was not finished within 24 hours and has expired. Nothing was kept. Please start again.";
      case "not_found":
        return "This transcript does not exist, has expired, or this link is not valid for it.";
      case "expired":
        return "This transcript has passed its retention period and has been deleted.";
      case "maintenance":
      case "paused":
        return "The service is not accepting new files right now. Nothing was uploaded. Please try again later.";
      case "not_configured":
        return "The service is not set up to accept files yet.";
    }
    if (err.status >= 500) return "The service had a problem. Your file is safe on your device. Please try again in a few minutes.";
  }
  if (err instanceof TypeError) return "The connection was lost. Your file is safe on your device; the upload will continue from where it stopped when you retry.";
  return "Something unexpected went wrong. Please try again.";
}

export function explainJobFailure(error: { class: string; code: string } | undefined): string {
  switch (error?.code) {
    case "undecryptable":
      return "The uploaded file could not be decrypted, so it was not processed. Please upload it again.";
    case "no_speech":
      return "No speech was found in this recording.";
    case "source_lost":
      return "The uploaded file was lost before it could be processed. Please upload it again.";
    case "attempts_exhausted":
      return "Processing this file failed several times, so it was stopped. The file is kept for 24 hours in case the fault is ours.";
    default:
      return "This file could not be processed.";
  }
}

export function formatBytes(n: number): string {
  return n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} kB`;
}
