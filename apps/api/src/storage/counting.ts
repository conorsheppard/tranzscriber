import type { AudioStore, StoredPart } from "./store";
import { utcDay, utcMonth, nowS } from "../util";

/**
 * Counts every request sent to the store, per UTC day and month.
 *
 * The provider caps requests per month, and the control plane is the store's
 * only client, so this count is the complete picture. It is written before
 * the request is made: a request that then fails still counted against us.
 */
export class CountingStore implements AudioStore {
  constructor(private readonly inner: AudioStore, private readonly db: D1Database) {}

  private async count(): Promise<void> {
    const now = nowS();
    const stmt = this.db.prepare(
      `INSERT INTO usage (period, key, value) VALUES (?1, 'storage_requests', 1)
       ON CONFLICT (period, key) DO UPDATE SET value = value + 1`,
    );
    await this.db.batch([stmt.bind(utcDay(now)), stmt.bind(utcMonth(now))]);
  }

  async put(key: string, body: ReadableStream, bytes: number): Promise<StoredPart> {
    await this.count();
    return this.inner.put(key, body, bytes);
  }
  async createUpload(key: string): Promise<string> {
    await this.count();
    return this.inner.createUpload(key);
  }
  async putPart(key: string, uploadId: string, n: number, body: ReadableStream, bytes: number): Promise<StoredPart> {
    await this.count();
    return this.inner.putPart(key, uploadId, n, body, bytes);
  }
  async commit(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<void> {
    await this.count();
    return this.inner.commit(key, uploadId, parts);
  }
  async abort(key: string, uploadId: string): Promise<void> {
    await this.count();
    return this.inner.abort(key, uploadId);
  }
  async get(key: string): Promise<{ body: ReadableStream; bytes: number } | null> {
    await this.count();
    return this.inner.get(key);
  }
  async delete(key: string): Promise<void> {
    await this.count();
    return this.inner.delete(key);
  }
}

export async function storageRequests(db: D1Database, period: string): Promise<number> {
  const row = await db
    .prepare(`SELECT value FROM usage WHERE period = ?1 AND key = 'storage_requests'`)
    .bind(period)
    .first<{ value: number }>();
  return row?.value ?? 0;
}
