import { ApiError, type Api, type UploadDescriptor } from "./api.ts";
import { encryptPart } from "./crypto.ts";

export interface UploadProgress {
  partsDone: number;
  partCount: number;
}

/**
 * Encrypt and upload every part the server does not already have, then commit.
 *
 * Resumable by construction: it starts by asking the server which parts are stored, so
 * calling it again after a dropped connection, a reload or a restart continues where it
 * stopped. Re-sending a part is harmless (same bytes, same slot).
 *
 * Parts are read from the file one at a time, so memory use is one part, not the file.
 */
export async function uploadFile(opts: {
  api: Api;
  jobId: string;
  file: Blob;
  key: CryptoKey;
  onProgress?: (p: UploadProgress) => void;
  signal?: AbortSignal;
  /** Attempts per part before giving up; the caller can simply call uploadFile again later. */
  attempts?: number;
}): Promise<void> {
  const { api, jobId, file, key, signal } = opts;
  const state = await api.uploadState(jobId);
  if (state.status !== "awaiting_upload") return; // already committed
  const upload: UploadDescriptor = state.upload;
  const stored = new Set(state.stored_parts);
  opts.onProgress?.({ partsDone: stored.size, partCount: upload.part_count });

  for (let n = 1; n <= upload.part_count; n++) {
    if (stored.has(n)) continue;
    const plain = await file.slice((n - 1) * upload.part_bytes, n * upload.part_bytes).arrayBuffer();
    const sealed = await encryptPart(key, { jobId, number: n, count: upload.part_count }, plain);
    await withRetry(() => api.putPart(upload.parts[n - 1]!, sealed, signal), opts.attempts ?? 4, signal);
    stored.add(n);
    opts.onProgress?.({ partsDone: stored.size, partCount: upload.part_count });
  }
  await withRetry(() => api.completeUpload(upload.complete), opts.attempts ?? 4, signal);
}

/** Retry network errors and 5xx with exponential back-off. A 4xx is the server's final answer. */
async function withRetry<T>(fn: () => Promise<T>, attempts: number, signal?: AbortSignal): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const final = signal?.aborted || i >= attempts || (err instanceof ApiError && err.status < 500);
      if (final) throw err;
      await new Promise((r) => setTimeout(r, 500 * 2 ** (i - 1)));
    }
  }
}
