import type { AudioStore, StoredPart } from "./store";

/**
 * Development and test adapter over Miniflare's local R2 simulator.
 * Never deployed: see the note in wrangler.jsonc.
 */
export class LocalStore implements AudioStore {
  constructor(private readonly bucket: R2Bucket) {}

  async put(key: string, body: ReadableStream, bytes: number): Promise<StoredPart> {
    const obj = await this.bucket.put(key, fixedLength(body, bytes));
    if (!obj) throw new Error("store rejected the object");
    return { etag: obj.etag, bytes };
  }

  async createUpload(key: string): Promise<string> {
    return (await this.bucket.createMultipartUpload(key)).uploadId;
  }

  async putPart(key: string, uploadId: string, partNumber: number, body: ReadableStream, bytes: number): Promise<StoredPart> {
    const part = await this.bucket.resumeMultipartUpload(key, uploadId).uploadPart(partNumber, fixedLength(body, bytes));
    return { etag: part.etag, bytes };
  }

  async commit(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<void> {
    await this.bucket.resumeMultipartUpload(key, uploadId).complete(parts);
  }

  async abort(key: string, uploadId: string): Promise<void> {
    await this.bucket.resumeMultipartUpload(key, uploadId).abort();
  }

  async get(key: string): Promise<{ body: ReadableStream; bytes: number } | null> {
    const obj = await this.bucket.get(key);
    return obj ? { body: obj.body, bytes: obj.size } : null;
  }

  async delete(key: string): Promise<void> {
    await this.bucket.delete(key);
  }
}

/** R2 needs a stream of known length; the request's Content-Length supplies it. */
function fixedLength(body: ReadableStream, bytes: number): ReadableStream {
  const { readable, writable } = new FixedLengthStream(bytes);
  void body.pipeTo(writable);
  return readable;
}
