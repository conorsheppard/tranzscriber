import { env, exports } from "cloudflare:workers";
import type { Env } from "../src/env";
import { sha256Hex } from "../src/util";

export const testEnv = env as unknown as Env;
export const db = testEnv.DB;

const BASE = "http://api.test";
export const RECIPIENT = "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";
export const WORKER_TOKEN = "test-worker-token";

export function call(path: string, init: RequestInit = {}): Promise<Response> {
  return (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default.fetch(new Request(BASE + path, init));
}

export async function addWorker(id = "w1", token = WORKER_TOKEN): Promise<void> {
  await db.prepare(`INSERT INTO workers (id, token_hash) VALUES (?1, ?2)`).bind(id, await sha256Hex(token)).run();
}

export function workerCall(path: string, body?: unknown, init: RequestInit = {}): Promise<Response> {
  return call("/internal/v1" + path, {
    method: "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
    ...init,
    headers: { Authorization: `Bearer ${WORKER_TOKEN}`, ...(init.headers ?? {}) },
  });
}

/** A browser session: remembers its owner cookie like a browser would. */
export class Browser {
  cookie: string | null = null;

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookie) headers.set("Cookie", this.cookie);
    const res = await call("/v1" + path, { ...init, headers });
    const set = res.headers.get("Set-Cookie");
    if (set) this.cookie = set.split(";")[0]!;
    return res;
  }

  /** Create a job and upload `bytes` of (pretend) ciphertext, leaving it queued. */
  async submit(opts: { bytes?: number; durationS?: number; token?: string } = {}): Promise<string> {
    const bytes = opts.bytes ?? 1000;
    const res = await this.fetch("/jobs", {
      method: "POST",
      body: JSON.stringify({
        source_bytes: bytes,
        duration_s: opts.durationS ?? 60,
        key_envelope: "ZW52ZWxvcGU",
        transcript_recipient: RECIPIENT,
        access_token: opts.token ?? "link-token-0123456789abcdef",
      }),
    });
    if (res.status !== 201) throw new Error(`create failed: ${res.status} ${await res.text()}`);
    const job = (await res.json()) as { id: string; upload: { parts: string[]; part_bytes: number; complete: string } };
    let left = bytes;
    for (const url of job.upload.parts) {
      const plain = Math.min(left, job.upload.part_bytes);
      left -= plain;
      const put = await this.fetch(url.replace("/v1", ""), { method: "PUT", body: new Uint8Array(plain + 16) });
      if (put.status !== 200) throw new Error(`part failed: ${put.status} ${await put.text()}`);
    }
    const done = await this.fetch(job.upload.complete.replace("/v1", ""), { method: "POST" });
    if (done.status !== 200) throw new Error(`complete failed: ${done.status}`);
    return job.id;
  }
}

export async function jobRow(id: string): Promise<Record<string, unknown>> {
  return (await db.prepare(`SELECT * FROM jobs WHERE id = ?1`).bind(id).first())!;
}
