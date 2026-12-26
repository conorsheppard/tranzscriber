import { beforeEach, describe, expect, it } from "vitest";
import { LEASE } from "../../../config/limits";
import { CLAIM_SQL, claimJob } from "../src/jobs/claim";
import { complete, fail, heartbeat, release, workerOnline } from "../src/jobs/state";
import { Browser, addWorker, db, jobRow, workerCall } from "./helpers";

/**
 * The lease protocol, driven through its functions with an explicit clock.
 * `T` is "now"; each test moves time by passing a later value.
 */
const T = 1_800_000_000;
const claim = (now: number, instanceId = "pod-a") => claimJob(db, { now, instanceId, workerId: "w1" });
const text = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

/** Put a queued job straight into the table. */
async function queue(id: string, over: Record<string, unknown> = {}): Promise<void> {
  const row: Record<string, unknown> = {
    id, owner_id: "o1", tier: "invited", status: "queued", priority: 10, sched_key: 1, max_failures: 3,
    source_bytes: 1000, part_count: 1, part_bytes: 1000, key_envelope: "e", transcript_recipient: "r",
    duration_declared_s: 600, token_hash: "h-" + id, created_at: T, upload_expires_at: T, run_after: 0, ...over,
  };
  const cols = Object.keys(row);
  await db.prepare(`INSERT INTO jobs (${cols.join(",")}) VALUES (${cols.map((_, i) => `?${i + 1}`).join(",")})`)
    .bind(...Object.values(row)).run();
}

beforeEach(async () => {
  await db.prepare(`INSERT INTO owners (id, cookie_hash, created_at) VALUES ('o1', 'c', 0)`).run();
  await addWorker();
});

describe("claim", () => {
  it("returns nothing when the queue is empty", async () => {
    expect(await claim(T)).toBeNull();
  });

  it("takes invited jobs before anonymous ones, then oldest first", async () => {
    await queue("anon-old", { priority: 0, sched_key: 1 });
    await queue("inv-new", { priority: 10, sched_key: 3 });
    await queue("inv-old", { priority: 10, sched_key: 2 });
    expect((await claim(T, "a"))?.id).toBe("inv-old");
    expect((await claim(T, "b"))?.id).toBe("inv-new");
    expect((await claim(T, "c"))?.id).toBe("anon-old");
    expect(await claim(T, "d")).toBeNull();
  });

  it("sets the lease and a deadline from the job's own audio length", async () => {
    await queue("short", { duration_declared_s: 60, sched_key: 1 });
    await queue("long", { duration_declared_s: 3900, sched_key: 2 });
    const short = (await claim(T, "a"))!;
    expect(short.lease_epoch).toBe(1);
    expect(short.failures).toBe(0);
    expect(short.lease_expires_at).toBe(T + LEASE.leaseS);
    expect(short.attempt_deadline_at).toBe(T + LEASE.minDeadlineS); // floor
    expect((await claim(T, "b"))!.attempt_deadline_at).toBe(T + 5850); // 1.5 x 3900
  });

  it("does not hand out a job that is leased or scheduled for later", async () => {
    await queue("j1");
    await queue("later", { run_after: T + 500, sched_key: 2 });
    await claim(T, "a");
    expect(await claim(T + LEASE.leaseS - 1, "b")).toBeNull();
  });

  it("gives each of two simultaneous claimers a different job", async () => {
    await queue("j1", { sched_key: 1 });
    await queue("j2", { sched_key: 2 });
    const got = await Promise.all([claim(T, "a"), claim(T, "b"), claim(T, "c")]);
    expect(got.map((j) => j?.id).filter(Boolean).sort()).toEqual(["j1", "j2"]);
  });

  it("uses the partial index for both branches, so idle polls do not scan finished jobs", async () => {
    const plan = await db.prepare(`EXPLAIN QUERY PLAN ${CLAIM_SQL}`).bind(T, "i", "w", 120, 1.5, 300, 3900, 60).all<{ detail: string }>();
    const details = plan.results.map((r) => r.detail);
    expect(details.filter((d) => d.includes("USING INDEX jobs_live")).length).toBe(2);
    expect(details.some((d) => /SCAN jobs(\s|$)/.test(d))).toBe(false);
  });
});

describe("a worker that dies", () => {
  it("has its job taken over after the lease lapses, spending one failure", async () => {
    await queue("j1");
    await claim(T, "pod-a");
    const again = (await claim(T + LEASE.leaseS + 1, "pod-b"))!;
    expect(again.id).toBe("j1");
    expect(again.lease_epoch).toBe(2);
    expect(again.failures).toBe(1);
    expect(again.lease_owner).toBe("pod-b");
  });

  it("waits longer before each further takeover", async () => {
    await queue("j1");
    await claim(T, "a");
    const t2 = T + LEASE.leaseS + 1;
    await claim(t2, "b"); // failures = 1
    const lapsed = t2 + LEASE.leaseS + 1;
    expect(await claim(lapsed, "c")).toBeNull(); // still inside the 60 s back-off
    expect((await claim(lapsed + LEASE.reclaimBackoffS, "c"))?.failures).toBe(2);
  });

  it("fails the job once its attempts are used up, keeping the audio for a day", async () => {
    await queue("j1");
    let now = T;
    for (const pod of ["a", "b", "c"]) {
      expect((await claim(now, pod))?.id).toBe("j1");
      now += LEASE.leaseS + 1 + LEASE.reclaimBackoffS * 3;
    }
    expect(await claim(now, "d")).toBeNull();
    const row = await jobRow("j1");
    expect(row).toMatchObject({ status: "failed", error_code: "attempts_exhausted", failures: 3 });
    expect(row.purge_audio_after).toBe(now + 86400);
  });
});

describe("heartbeat", () => {
  it("extends the lease but never past the attempt deadline", async () => {
    await queue("j1", { duration_declared_s: 60 }); // deadline T + 300
    await claim(T);
    expect(await heartbeat(db, { jobId: "j1", epoch: 1, now: T + 30, progress: 0.2 })).toEqual({ state: "ok", leaseExpiresAt: T + 150 });
    expect(await heartbeat(db, { jobId: "j1", epoch: 1, now: T + 290 })).toEqual({ state: "ok", leaseExpiresAt: T + 300 });
    expect((await jobRow("j1")).progress).toBe(0.2);
  });

  it("revives a lapsed lease that nobody took over (control-plane outage)", async () => {
    await queue("j1", { duration_declared_s: 3600 });
    await claim(T);
    const late = T + LEASE.leaseS + 200;
    expect((await heartbeat(db, { jobId: "j1", epoch: 1, now: late })).state).toBe("ok");
    expect(await claim(late + 1, "pod-b")).toBeNull();
    expect((await jobRow("j1")).failures).toBe(0);
  });

  it("tells a fenced-out worker that it lost the lease", async () => {
    await queue("j1");
    await claim(T, "pod-a");
    await claim(T + LEASE.leaseS + 1, "pod-b");
    expect((await heartbeat(db, { jobId: "j1", epoch: 1, now: T + 130 })).state).toBe("lost");
    expect((await heartbeat(db, { jobId: "j1", epoch: 2, now: T + 130 })).state).toBe("ok");
  });

  it("tells the worker to stop when the job was cancelled", async () => {
    await queue("j1");
    await claim(T);
    await db.prepare(`UPDATE jobs SET status = 'cancelled' WHERE id = 'j1'`).run();
    expect((await heartbeat(db, { jobId: "j1", epoch: 1, now: T + 30 })).state).toBe("stop");
  });
});

describe("complete", () => {
  it("stores exactly one transcript however many times it is submitted", async () => {
    await queue("j1");
    await claim(T);
    expect(await complete(db, { jobId: "j1", now: T + 60, ciphertext: text("first") })).toBe("stored");
    expect(await complete(db, { jobId: "j1", now: T + 61, ciphertext: text("second") })).toBe("duplicate");
    const rows = await db.prepare(`SELECT ciphertext FROM transcripts WHERE job_id = 'j1'`).all<{ ciphertext: ArrayBuffer }>();
    expect(rows.results.length).toBe(1);
    expect(new TextDecoder().decode(new Uint8Array(rows.results[0]!.ciphertext))).toBe("first");
    expect(await jobRow("j1")).toMatchObject({ status: "succeeded", purge_after: T + 60 + 7 * 86400 });
  });

  it("accepts a finished result from a worker that lost its lease", async () => {
    await queue("j1");
    await claim(T, "pod-a");
    await claim(T + LEASE.leaseS + 1, "pod-b"); // pod-a is fenced out
    expect(await complete(db, { jobId: "j1", now: T + 200, ciphertext: text("from a") })).toBe("stored");
    expect(await complete(db, { jobId: "j1", now: T + 300, ciphertext: text("from b") })).toBe("duplicate");
  });

  it("accepts a result for a job that was marked failed meanwhile", async () => {
    await queue("j1", { max_failures: 1 });
    await claim(T);
    await claim(T + 10_000, "pod-b"); // retires j1 as attempts_exhausted
    expect((await jobRow("j1")).status).toBe("failed");
    expect(await complete(db, { jobId: "j1", now: T + 10_001, ciphertext: text("late") })).toBe("stored");
    expect(await jobRow("j1")).toMatchObject({ status: "succeeded", error_code: null });
  });

  it("refuses a result for a cancelled job", async () => {
    await queue("j1");
    await claim(T);
    await db.prepare(`UPDATE jobs SET status = 'cancelled' WHERE id = 'j1'`).run();
    expect(await complete(db, { jobId: "j1", now: T + 60, ciphertext: text("x") })).toBe("gone");
    expect((await db.prepare(`SELECT COUNT(*) AS n FROM transcripts`).first<{ n: number }>())!.n).toBe(0);
  });
});

describe("fail and release", () => {
  it("makes an input failure terminal and keeps the audio for a day", async () => {
    await queue("j1");
    await claim(T);
    expect(await fail(db, { jobId: "j1", epoch: 1, now: T + 5, failureClass: "input", code: "no_speech" })).toBe(true);
    expect(await jobRow("j1")).toMatchObject({ status: "failed", error_class: "input", error_code: "no_speech", purge_audio_after: T + 5 + 86400 });
  });

  it("requeues an infrastructure failure with back-off, without spending the failure budget", async () => {
    await queue("j1");
    await claim(T);
    await fail(db, { jobId: "j1", epoch: 1, now: T + 5, failureClass: "infrastructure", code: "download" });
    expect(await jobRow("j1")).toMatchObject({ status: "queued", failures: 0, infra_retries: 1, run_after: T + 5 + 30 });
    expect(await claim(T + 6)).toBeNull();
    expect((await claim(T + 36))?.lease_epoch).toBe(2);
  });

  it("stops retrying infrastructure failures eventually", async () => {
    await queue("j1", { infra_retries: LEASE.maxInfraRetries - 1 });
    await claim(T);
    await fail(db, { jobId: "j1", epoch: 1, now: T + 5, failureClass: "infrastructure", code: "download" });
    expect((await jobRow("j1")).status).toBe("failed");
  });

  it("counts worker failures and fails the job at the limit", async () => {
    await queue("j1");
    let now = T;
    for (let epoch = 1; epoch <= 3; epoch++) {
      expect((await claim(now))?.lease_epoch).toBe(epoch);
      await fail(db, { jobId: "j1", epoch, now, failureClass: "worker", code: "oom" });
      now += 1000;
    }
    expect(await jobRow("j1")).toMatchObject({ status: "failed", failures: 3, error_code: "attempts_exhausted" });
  });

  it("ignores fail and release from a worker that lost its lease", async () => {
    await queue("j1");
    await claim(T, "pod-a");
    await claim(T + LEASE.leaseS + 1, "pod-b");
    expect(await fail(db, { jobId: "j1", epoch: 1, now: T + 130, failureClass: "input", code: "x" })).toBe(false);
    expect(await release(db, { jobId: "j1", epoch: 1, now: T + 130 })).toBe(false);
    expect(await jobRow("j1")).toMatchObject({ status: "processing", lease_owner: "pod-b" });
  });

  it("returns a released job to the queue at no cost (graceful shutdown)", async () => {
    await queue("j1");
    await claim(T);
    expect(await release(db, { jobId: "j1", epoch: 1, now: T + 5 })).toBe(true);
    const next = (await claim(T + 5, "pod-b"))!;
    expect(next).toMatchObject({ id: "j1", lease_epoch: 2, failures: 0 });
  });
});

describe("worker liveness", () => {
  it("is online while polling, and while holding a lease without polling", async () => {
    expect(await workerOnline(db, T)).toBe(false);
    await claim(T); // an empty poll still counts
    expect(await workerOnline(db, T + LEASE.onlineWindowS)).toBe(true);
    expect(await workerOnline(db, T + LEASE.onlineWindowS + 1)).toBe(false);

    await queue("j1", { duration_declared_s: 3600 });
    await claim(T + 1000);
    await heartbeat(db, { jobId: "j1", epoch: 1, now: T + 1500 }); // busy: heartbeats, no polls
    expect(await workerOnline(db, T + 1600)).toBe(true);
  });
});

describe("the worker protocol over HTTP", () => {
  it("rejects calls without a valid token", async () => {
    expect((await workerCall("/claim", { instance_id: "a" }, { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
  });

  it("runs a job from claim to stored transcript and deletes the audio", async () => {
    const b = new Browser();
    const id = await b.submit({ bytes: 2000 });

    const claimed = (await (await workerCall("/claim", { instance_id: "pod-a", pipeline_version: "fake-1" })).json()) as {
      job: { id: string; epoch: number; key_envelope: string }; heartbeat_s: number;
    };
    expect(claimed.job).toMatchObject({ id, epoch: 1, key_envelope: "ZW52ZWxvcGU" });

    const audio = await workerCall(`/jobs/${id}/audio?epoch=1`, undefined, { method: "GET" });
    expect(audio.status).toBe(200);
    expect((await audio.arrayBuffer()).byteLength).toBe(2016);
    expect((await workerCall(`/jobs/${id}/audio?epoch=7`, undefined, { method: "GET" })).status).toBe(409);

    expect(await (await workerCall(`/jobs/${id}/heartbeat`, { epoch: 1, progress: 0.5 })).json()).toMatchObject({ state: "ok" });

    const done = await workerCall(`/jobs/${id}/complete`, undefined, { body: "sealed-bytes", headers: { "X-Pipeline-Version": "fake-1" } });
    expect(await done.json()).toEqual({ result: "stored" });

    const transcript = await b.fetch(`/jobs/${id}/transcript`);
    expect(await transcript.text()).toBe("sealed-bytes");
    // The audio is gone: a new download attempt finds no lease, and the object is deleted.
    const { testEnv } = await import("./helpers");
    expect(await testEnv.LOCAL_AUDIO!.get(`j/${id}/source`)).toBeNull();
  });

  it("refuses to serve a transcript after its retention has passed, even before the purge runs", async () => {
    const b = new Browser();
    const id = await b.submit();
    await workerCall("/claim", { instance_id: "pod-a" });
    await workerCall(`/jobs/${id}/complete`, undefined, { body: "sealed" });
    await db.prepare(`UPDATE jobs SET purge_after = 1 WHERE id = ?1`).bind(id).run();
    const res = await b.fetch(`/jobs/${id}/transcript`);
    expect(res.status).toBe(410);
  });

  it("marks a job whose audio has vanished as source_lost instead of retrying", async () => {
    const b = new Browser();
    const id = await b.submit();
    const { testEnv } = await import("./helpers");
    await testEnv.LOCAL_AUDIO!.delete(`j/${id}/source`);
    await workerCall("/claim", { instance_id: "pod-a" });
    expect((await workerCall(`/jobs/${id}/audio?epoch=1`, undefined, { method: "GET" })).status).toBe(404);
    expect(await jobRow(id)).toMatchObject({ status: "failed", error_code: "source_lost" });
  });
});
