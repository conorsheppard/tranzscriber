import { readFileSync } from "node:fs";
import { Decrypter } from "age-encryption";
import { describe, expect, it } from "vitest";
import { encryptPart, fromIdentity, importContentKey, newContentKey, newTranscriptIdentity, openTranscript } from "../src/crypto.ts";

// The same vectors the Java worker's tests read: both sides must agree on the format.
const v = JSON.parse(readFileSync(new URL("../../../apps/worker/src/test/resources/vectors.json", import.meta.url), "utf8"));
const hex = (s: string) => Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)));
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

describe("audio encryption", () => {
  it("produces byte-for-byte what the worker expects (shared vectors)", async () => {
    const key = await importContentKey(hex(v.key_hex));
    const plain = hex(v.plaintext_hex);
    let stored = "";
    for (let n = 1; n <= v.part_count; n++) {
      const part = plain.slice((n - 1) * v.part_bytes, n * v.part_bytes);
      stored += toHex(await encryptPart(key, { jobId: v.job_id, number: n, count: v.part_count }, part));
    }
    expect(stored).toBe(v.stored_hex);
  });

  it("wraps the content key so that only a pool key can open it", async () => {
    const pool = await newTranscriptIdentity(); // any age key pair will do as a pool key here
    const { key, envelope } = await newContentKey([pool.recipient]);
    expect(key.extractable).toBe(false);
    const dec = new Decrypter();
    dec.addIdentity(pool.identity);
    const raw = await dec.decrypt(Uint8Array.from(atob(envelope), (c) => c.charCodeAt(0)));
    expect(raw.length).toBe(32);
    // The unwrapped key is the one the parts are encrypted with.
    const again = await importContentKey(raw);
    const a = await encryptPart(key, { jobId: "j", number: 1, count: 1 }, new Uint8Array(8));
    const b = await encryptPart(again, { jobId: "j", number: 1, count: 1 }, new Uint8Array(8));
    expect(toHex(a)).toBe(toHex(b));
  });
});

describe("transcripts and private links", () => {
  it("opens a transcript sealed by the worker's library (shared vectors)", async () => {
    const sealed = Uint8Array.from(atob(v.age_sealed_b64), (c) => c.charCodeAt(0));
    expect(await openTranscript(v.age_identity, sealed)).toBe(v.age_plaintext);
    expect((await fromIdentity(v.age_identity)).recipient).toBe(v.age_recipient);
  });

  it("derives a stable access token that does not reveal the identity", async () => {
    const t = await newTranscriptIdentity();
    expect((await fromIdentity(t.identity)).accessToken).toBe(t.accessToken);
    expect(t.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(t.identity).not.toContain(t.accessToken);
    expect(t.recipient).toMatch(/^age1[02-9ac-hj-np-z]{58}$/);
  });
});
