/**
 * End-to-end smoke test: does what a browser does, from Node, against a running service.
 *
 *   node src/smoke.ts <base-url> [file]
 *
 * Encrypts a file, uploads it, waits for the worker, decrypts the transcript and checks
 * that the fake engine's fingerprint matches the file. Exits non-zero on any failure.
 * It uses the same client library as the web interface, so it tests the real code path.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Api, newContentKey, newTranscriptIdentity, openTranscript, uploadFile } from "@tranzscriber/client";

const [base = "http://localhost:8787", path] = process.argv.slice(2);
const timeoutS = Number(process.env.SMOKE_TIMEOUT_S ?? 120);
const bytes = path ? readFileSync(path) : randomBytes(Number(process.env.SMOKE_BYTES ?? 200_000));
const step = (msg: string) => console.log(`[smoke] ${msg}`);

const anonymous = new Api(base);
const status = await anonymous.status();
step(`service state: ${status.state}, worker online: ${status.worker_online}`);

const link = await newTranscriptIdentity();
const content = await newContentKey(status.audio_recipients);
const api = anonymous.withToken(link.accessToken);

const job = await api.createJob(
  { source_bytes: bytes.length, duration_s: 30, key_envelope: content.envelope, transcript_recipient: link.recipient, access_token: link.accessToken },
  randomUUID(),
);
step(`job ${job.id} created: ${job.upload.part_count} part(s)`);

await uploadFile({ api, jobId: job.id, file: new Blob([bytes]), key: content.key });
step("uploaded and queued");

const deadline = Date.now() + timeoutS * 1000;
let last = "";
for (;;) {
  const s = await api.job(job.id);
  if (s.status !== last) step(`status: ${(last = s.status)}`);
  if (s.status === "succeeded") break;
  if (s.status === "failed" || s.status === "cancelled" || s.status === "expired") {
    throw new Error(`job ended as ${s.status}: ${JSON.stringify(s.error)}`);
  }
  if (Date.now() > deadline) throw new Error(`timed out after ${timeoutS}s in state ${s.status}`);
  await new Promise((r) => setTimeout(r, 2000)); // faster than the UI polls: this is a test
}

const text = await openTranscript(link.identity, await api.transcript(job.id));
// With a real speech engine, SMOKE_EXPECT is a phrase the transcript must contain.
// Without it, the fake engine's fingerprint of the audio is expected.
const phrase = process.env.SMOKE_EXPECT;
if (phrase) {
  const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ");
  if (!words(text).includes(words(phrase).trim())) throw new Error("transcript does not contain the expected phrase");
  // SMOKE_MIN_WORDS guards against an engine that silently drops parts of a longer recording.
  const count = words(text).trim().split(" ").length;
  const least = Number(process.env.SMOKE_MIN_WORDS ?? 0);
  if (count < least) throw new Error(`transcript has ${count} words; at least ${least} expected`);
  step(`transcript decrypted; it contains the expected phrase (${count} words)`);
} else {
  const expected = createHash("sha256").update(bytes).digest("hex");
  if (!text.includes(expected)) throw new Error("transcript does not carry the file's fingerprint");
  step("transcript decrypted; fingerprint matches the uploaded file");
}

await api.deleteJob(job.id);
step("job deleted. PASS");
