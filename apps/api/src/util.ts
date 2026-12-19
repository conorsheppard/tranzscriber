
export function nowS(): number {
  return Math.floor(Date.now() / 1000);
}

/** 128 bits from the platform CSPRNG, as 22 URL-safe characters. */
export function randomId(bytes = 16): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return toBase64Url(buf);
}

export function toBase64Url(buf: Uint8Array): string {
  let s = "";
  for (const b of buf) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Tokens are stored only as SHA-256 hashes. They are 128+ bit random values,
 * so a fast hash is appropriate (there is nothing to brute-force) and a
 * database leak does not reveal usable credentials.
 */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function utcDay(now: number): string {
  return new Date(now * 1000).toISOString().slice(0, 10);
}

export function utcMonth(now: number): string {
  return new Date(now * 1000).toISOString().slice(0, 7);
}
