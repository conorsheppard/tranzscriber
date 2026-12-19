import { describe, expect, it } from "vitest";
import { storageRequests } from "../src/storage/counting";
import { utcDay } from "../src/util";
import { Browser, RECIPIENT, call, db, jobRow } from "./helpers";

const body = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    source_bytes: 1000, duration_s: 60, key_envelope: "ZW52", transcript_recipient: RECIPIENT,
    access_token: "link-token-0123456789abcdef", ...over,
  });

describe("creating and uploading a job", () => {
  it("accepts a job only once its audio is stored", async () => {
    const b = new Browser();
    const res = await b.fetch("/jobs", { method: "POST", body: body() });
    expect(res.status).toBe(201);
    const job = (await res.json()) as { id: string; status: string; upload: { parts: string[]; part_count: number } };
    expect(job.status).toBe("awaiting_upload");
    expect(job.upload.part_count).toBe(1);

    // Completing before the part exists is refused and names what is missing.
    const early = await b.fetch(`/jobs/${job.id}/upload/complete`, { method: "POST" });
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ reason: "parts_missing", missing: [1] });

    expect((await b.fetch(`/jobs/${job.id}/parts/1`, { method: "PUT", body: new Uint8Array(1016) })).status).toBe(200);
    const done = await b.fetch(`/jobs/${job.id}/upload/complete`, { method: "POST" });
    expect(await done.json()).toMatchObject({ status: "queued" });

    // Repeating the call is harmless.
    const again = await b.fetch(`/jobs/${job.id}/upload/complete`, { method: "POST" });
    expect(await again.json()).toMatchObject({ status: "queued" });
  });

  it("rejects a part whose size does not match what was declared", async () => {
    const b = new Browser();
    const job = (await (await b.fetch("/jobs", { method: "POST", body: body() })).json()) as { id: string };
    const res = await b.fetch(`/jobs/${job.id}/parts/1`, { method: "PUT", body: new Uint8Array(5000) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ reason: "wrong_part_size", expected: 1016 });
  });

  it("enforces the tier's size and duration limits", async () => {
    const b = new Browser();
    const big = await b.fetch("/jobs", { method: "POST", body: body({ source_bytes: 31_000_000 }) });
    expect(big.status).toBe(413);
    expect(await big.json()).toMatchObject({ reason: "file_too_large" });
    const long = await b.fetch("/jobs", { method: "POST", body: body({ duration_s: 601 }) });
    expect(await long.json()).toMatchObject({ reason: "audio_too_long" });
  });

  it("limits active jobs per owner", async () => {
    const b = new Browser();
    await b.submit();
    const second = await b.fetch("/jobs", { method: "POST", body: body() });
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ reason: "too_many_active_jobs" });
  });

  it("returns the same job for a retried create", async () => {
    const b = new Browser();
    await b.submit(); // establishes the owner cookie, and fills the active-job limit
    await db.prepare(`UPDATE jobs SET status = 'succeeded'`).run();
    const headers = { "Idempotency-Key": "k1" };
    const first = (await (await b.fetch("/jobs", { method: "POST", body: body(), headers })).json()) as { id: string };
    // The retry is answered before the active-job check, which would refuse it.
    const retry = await b.fetch("/jobs", { method: "POST", body: body(), headers });
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as { id: string }).id).toBe(first.id);
  });

  it("uses multipart for files over one part and counts every storage request", async () => {
    const b = new Browser();
    // Promote this browser to the invited tier (invites arrive in M3).
    const first = await b.submit();
    await db.prepare(`UPDATE owners SET tier = 'invited' WHERE id = (SELECT owner_id FROM jobs WHERE id = ?1)`).bind(first).run();
    await db.prepare(`UPDATE jobs SET status = 'succeeded' WHERE id = ?1`).bind(first).run();
    const before = await storageRequests(db, utcDay(Date.now() / 1000));
    expect(before).toBe(1); // one put for the single-part job

    const bytes = 32 * 1024 * 1024 + 500; // two parts
    const id = await b.submit({ bytes, durationS: 1800 });
    const row = await jobRow(id);
    expect(row.part_count).toBe(2);
    expect(row.upload_id).not.toBeNull();
    // create + 2 parts + commit
    expect(await storageRequests(db, utcDay(Date.now() / 1000))).toBe(before + 4);
  });
});

describe("access to jobs", () => {
  it("gives unknown and other people's jobs the same 404", async () => {
    const alice = new Browser();
    const id = await alice.submit();
    const mallory = new Browser();
    await mallory.submit();

    const paths = [`/jobs/${id}`, `/jobs/${id}/transcript`, `/jobs/${id}/upload`];
    for (const p of paths) {
      const theirs = await mallory.fetch(p);
      const missing = await mallory.fetch(p.replace(id, "nosuchjobnosuchjob0000"));
      expect(theirs.status).toBe(404);
      expect(await theirs.text()).toBe(await missing.text());
    }
    expect((await mallory.fetch(`/jobs/${id}`, { method: "DELETE" })).status).toBe(404);
    expect((await mallory.fetch(`/jobs/${id}/parts/1`, { method: "PUT", body: "x" })).status).toBe(404);
    expect((await jobRow(id)).status).toBe("queued");
  });

  it("lets the holder of the private link read a job without the cookie", async () => {
    const alice = new Browser();
    const id = await alice.submit({ token: "the-private-link-token-000" });
    const ok = await call(`/v1/jobs/${id}`, { headers: { "X-Job-Token": "the-private-link-token-000" } });
    expect(ok.status).toBe(200);
    const bad = await call(`/v1/jobs/${id}`, { headers: { "X-Job-Token": "a-wrong-token-0000000000000" } });
    expect(bad.status).toBe(404);
  });

  it("refuses state-changing requests from another origin", async () => {
    const res = await call("/v1/jobs", { method: "POST", body: body(), headers: { Origin: "https://evil.example" } });
    expect(res.status).toBe(403);
  });

  it("never stores the cookie or the link token in the clear", async () => {
    const b = new Browser();
    const id = await b.submit({ token: "the-private-link-token-000" });
    const dump = JSON.stringify([await jobRow(id), await db.prepare(`SELECT * FROM owners`).all()]);
    expect(dump).not.toContain("the-private-link-token-000");
    expect(dump).not.toContain(b.cookie!.split("=")[1]);
  });
});

describe("deleting a job", () => {
  it("cancels the job and removes its audio", async () => {
    const b = new Browser();
    const id = await b.submit();
    expect((await b.fetch(`/jobs/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await jobRow(id)).status).toBe("cancelled");
    const { testEnv } = await import("./helpers");
    expect(await testEnv.LOCAL_AUDIO!.get(`j/${id}/source`)).toBeNull();
  });
});
