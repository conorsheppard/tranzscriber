/**
 * Client-side encryption. The format is specified in docs/crypto-format.md.
 * Uses only WebCrypto and the age library, so it runs unchanged in browsers and in Node.
 */
import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from "age-encryption";

export const TAG_BYTES = 16;

export interface ContentKey {
  /** AES-GCM key that cannot be exported again, so page scripts cannot read its bytes back. */
  key: CryptoKey;
  /** The key wrapped to the audio pool, for the server to store. */
  envelope: string;
}

/** Make a fresh content key for one job and wrap it to the audio pool's public keys. */
export async function newContentKey(poolRecipients: string[]): Promise<ContentKey> {
  if (poolRecipients.length === 0) throw new Error("no audio pool recipients");
  const raw = crypto.getRandomValues(new Uint8Array(32));
  try {
    const enc = new Encrypter();
    for (const r of poolRecipients) enc.addRecipient(r);
    const envelope = toBase64(await enc.encrypt(raw));
    const key = await importContentKey(raw);
    return { key, envelope };
  } finally {
    raw.fill(0); // best effort: do not leave the raw key lying in memory
  }
}

export function importContentKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, ["encrypt"]);
}

/** Encrypt one part. Returns ciphertext followed by the 16-byte tag. */
export async function encryptPart(
  key: CryptoKey,
  part: { jobId: string; number: number; count: number },
  plaintext: BufferSource,
): Promise<Uint8Array> {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setUint32(8, part.number); // big-endian part number in the last 4 bytes
  const additionalData = new TextEncoder().encode(`tz1|${part.jobId}|${part.number}|${part.count}`);
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, plaintext));
}

export interface TranscriptIdentity {
  /** age identity (`AGE-SECRET-KEY-1…`). The secret of the private link; never sent to the server. */
  identity: string;
  /** age recipient (`age1…`) the worker seals the transcript to. */
  recipient: string;
  /** Proves possession of the link to the server, without revealing the identity. */
  accessToken: string;
}

export async function newTranscriptIdentity(): Promise<TranscriptIdentity> {
  return fromIdentity(await generateX25519Identity());
}

export async function fromIdentity(identity: string): Promise<TranscriptIdentity> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("tz1-access|" + identity));
  return {
    identity,
    recipient: await identityToRecipient(identity),
    accessToken: toBase64(new Uint8Array(digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  };
}

export async function openTranscript(identity: string, sealed: Uint8Array): Promise<string> {
  const dec = new Decrypter();
  dec.addIdentity(identity);
  return dec.decrypt(sealed, "text");
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
