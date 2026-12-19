import { ApiError } from "@tranzscriber/client";
import { describe, expect, it } from "vitest";
import { buildLink, parseLink } from "../src/link.ts";
import { explain, formatBytes } from "../src/messages.ts";

const ID = "P3CKZ0BKOZZaLwQmuhcK2Q";
const KEY = "AGE-SECRET-KEY-1" + "Q".repeat(58);

describe("private links", () => {
  it("round-trips a job id and its secret", () => {
    const url = new URL(buildLink("https://app.example", ID, KEY));
    expect(parseLink(url.pathname, url.hash)).toEqual({ jobId: ID, identity: KEY });
  });

  it("keeps the secret in the fragment, which browsers never send to servers", () => {
    const url = new URL(buildLink("https://app.example", ID, KEY));
    expect(url.pathname + url.search).not.toContain(KEY);
  });

  it("accepts a link without a secret and rejects other paths and malformed secrets", () => {
    expect(parseLink(`/j/${ID}`, "")).toEqual({ jobId: ID, identity: null });
    expect(parseLink(`/j/${ID}`, "#not-a-key")).toEqual({ jobId: ID, identity: null });
    expect(parseLink("/", "")).toBeNull();
    expect(parseLink("/j/short", "")).toBeNull();
    expect(parseLink(`/j/${ID}/x`, "")).toBeNull();
  });
});

describe("messages", () => {
  it("explains limits with the server's numbers", () => {
    expect(explain(new ApiError(413, "file_too_large", { max_bytes: 30_000_000 }))).toContain("30 MB");
    expect(explain(new ApiError(413, "audio_too_long", { max_duration_s: 600 }))).toContain("10 minutes");
  });

  it("says the file is safe when the fault is the network or the service", () => {
    expect(explain(new TypeError("fetch failed"))).toContain("safe");
    expect(explain(new ApiError(503, "unknown"))).toContain("safe");
  });

  it("formats sizes", () => {
    expect(formatBytes(1_500_000)).toBe("1.5 MB");
    expect(formatBytes(20_000)).toBe("20 kB");
  });
});
