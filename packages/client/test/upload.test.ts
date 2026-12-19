import { describe, expect, it } from "vitest";
import { ApiError, type Api } from "../src/api.ts";
import { importContentKey } from "../src/crypto.ts";
import { uploadFile } from "../src/upload.ts";

/** A server that stores parts in memory and can be told to fail. */
function fakeServer(partBytes: number, partCount: number) {
  const stored = new Map<number, Uint8Array>();
  const calls: string[] = [];
  let failNext: Error | null = null;
  let status = "awaiting_upload";
  const upload = {
    part_bytes: partBytes, part_count: partCount,
    parts: Array.from({ length: partCount }, (_, i) => `/parts/${i + 1}`), complete: "/complete",
  };
  const api = {
    uploadState: async () => ({ status, stored_parts: [...stored.keys()], upload }),
    putPart: async (url: string, body: Uint8Array) => {
      calls.push(url);
      if (failNext) { const e = failNext; failNext = null; throw e; }
      stored.set(Number(url.split("/").pop()), body);
    },
    completeUpload: async () => { calls.push("/complete"); status = "queued"; return { id: "j", status }; },
  } as unknown as Api;
  return { api, stored, calls, failOnce: (e: Error) => { failNext = e; } };
}

const key = await importContentKey(new Uint8Array(32));
const file = new Blob([new Uint8Array(2500)]);
const run = (api: Api, attempts = 1) => uploadFile({ api, jobId: "j", file, key, attempts });

describe("uploadFile", () => {
  it("uploads every part with its tag, then commits", async () => {
    const s = fakeServer(1000, 3);
    await run(s.api);
    expect(s.calls).toEqual(["/parts/1", "/parts/2", "/parts/3", "/complete"]);
    expect([...s.stored.values()].map((p) => p.length)).toEqual([1016, 1016, 516]);
  });

  it("resumes after an interruption, sending only the parts the server lacks", async () => {
    const s = fakeServer(1000, 3);
    s.failOnce(new TypeError("connection lost"));
    await expect(run(s.api)).rejects.toThrow("connection lost");
    expect(s.stored.size).toBe(0);
    s.calls.length = 0;

    // Simulates a reload: a fresh call, with nothing remembered except what the server reports.
    s.stored.set(1, new Uint8Array(1016));
    await run(s.api);
    expect(s.calls).toEqual(["/parts/2", "/parts/3", "/complete"]);
  });

  it("retries a failed part, but treats a 4xx as final", async () => {
    const s = fakeServer(1000, 3);
    s.failOnce(new ApiError(503, "unknown"));
    await run(s.api, 2);
    expect(s.calls.filter((c) => c === "/parts/1").length).toBe(2);

    const t = fakeServer(1000, 3);
    t.failOnce(new ApiError(410, "upload_expired"));
    await expect(run(t.api, 4)).rejects.toMatchObject({ reason: "upload_expired" });
    expect(t.calls).toEqual(["/parts/1"]);
  });

  it("does nothing when the upload is already committed", async () => {
    const s = fakeServer(1000, 3);
    await run(s.api);
    s.calls.length = 0;
    await run(s.api);
    expect(s.calls).toEqual([]);
  });
});
