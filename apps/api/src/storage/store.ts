/**
 * The audio store boundary. The control plane is the only client of the
 * store: browsers and workers never hold storage credentials, so every
 * request to the provider is one that passed through here and was counted.
 *
 * Bodies are opaque ciphertext and are streamed, never buffered.
 */
export interface StoredPart {
  etag: string;
  bytes: number;
}

export interface AudioStore {
  /** Store a whole object in one request (single-part uploads). */
  put(key: string, body: ReadableStream, bytes: number): Promise<StoredPart>;
  /** Begin a multipart upload; returns the provider's upload handle. */
  createUpload(key: string): Promise<string>;
  putPart(key: string, uploadId: string, partNumber: number, body: ReadableStream, bytes: number): Promise<StoredPart>;
  /** Assemble the parts into the object. `parts` is ordered by part number. */
  commit(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<void>;
  abort(key: string, uploadId: string): Promise<void>;
  /** Stream the whole object, or null if it does not exist. */
  get(key: string): Promise<{ body: ReadableStream; bytes: number } | null>;
  delete(key: string): Promise<void>;
}

export function audioKey(jobId: string): string {
  // Ownership lives only in the database, so nothing about the owner is in the key.
  return `j/${jobId}/source`;
}
