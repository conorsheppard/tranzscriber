import { createHash, randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";

const audio = randomBytes(150_000);
const fingerprint = createHash("sha256").update(audio).digest("hex");

test("upload, wait, read the transcript, reopen from the private link, delete", async ({ page, browser, baseURL }) => {
  // Everything the page loads must come from its own origin: no third-party code near the keys.
  const foreign: string[] = [];
  page.on("request", (r) => {
    const url = r.url();
    if (!url.startsWith(baseURL!) && !url.startsWith("data:") && !url.startsWith("blob:")) foreign.push(url);
  });
  const cspErrors: string[] = [];
  page.on("console", (m) => { if (m.text().includes("Content Security Policy")) cspErrors.push(m.text()); });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await page.getByLabel("Audio file", { exact: true }).setInputFiles({ name: "clip.mp3", mimeType: "audio/mpeg", buffer: audio });
  await page.getByRole("button", { name: "Encrypt and upload" }).click();

  // The transcript shows the fake engine's fingerprint of the decrypted audio: it equals
  // the file's own SHA-256 only if encryption, storage and decryption were all intact.
  await expect(page.locator(".transcript")).toContainText(fingerprint, { timeout: 90_000 });

  // The address bar never shows the secret.
  expect(page.url()).toMatch(/\/j\/[A-Za-z0-9_-]+$/);

  // A reload still works: the key is remembered by this browser.
  await page.reload();
  await expect(page.locator(".transcript")).toContainText(fingerprint);

  // The private link opens the transcript in a browser that has never seen it...
  await page.getByRole("button", { name: "Copy private link" }).click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(/#AGE-SECRET-KEY-1/);
  const other = await browser.newContext();
  const visitor = await other.newPage();
  await visitor.goto(link);
  await expect(visitor.locator(".transcript")).toContainText(fingerprint);
  expect(visitor.url()).not.toContain("AGE-SECRET-KEY"); // ...and hides its secret after loading

  // ...while the bare address without the secret does not.
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(page.url());
  await expect(stranger.getByRole("alert")).toContainText("does not hold the key");
  await other.close();

  page.on("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("heading", { name: "Transcribe an audio file" })).toBeVisible();
  // The content is gone; only a contentless "cancelled" record remains for the owner.
  const jobUrl = link.split("#")[0]!.replace("/j/", "/v1/jobs/");
  expect(await (await page.request.get(jobUrl)).json()).toMatchObject({ status: "cancelled" });
  expect((await page.request.get(jobUrl + "/transcript")).status()).toBe(409);

  expect(foreign).toEqual([]);
  expect(cspErrors).toEqual([]);
});

test("the server never receives the link secret or plaintext audio", async ({ page }) => {
  const bodies: Buffer[] = [];
  const urls: string[] = [];
  page.on("request", (r) => { urls.push(r.url()); const b = r.postDataBuffer(); if (b) bodies.push(b); });

  await page.goto("/");
  await page.getByLabel("Audio file", { exact: true }).setInputFiles({ name: "clip.mp3", mimeType: "audio/mpeg", buffer: audio });
  await page.getByRole("button", { name: "Encrypt and upload" }).click();
  await expect(page.locator(".transcript")).toBeVisible({ timeout: 90_000 });

  const sent = Buffer.concat(bodies);
  expect(sent.includes(audio.subarray(0, 64))).toBe(false);
  expect(sent.includes("AGE-SECRET-KEY")).toBe(false);
  expect(urls.join("\n")).not.toContain("AGE-SECRET-KEY");

  // The content key was stored so that its bytes cannot be read back, and is dropped after upload.
  const record = await page.evaluate(async () => {
    const db: IDBDatabase = await new Promise((res) => { const r = indexedDB.open("tranzscriber"); r.onsuccess = () => res(r.result); });
    const all: { contentKey?: CryptoKey; uploaded: boolean }[] = await new Promise((res) => {
      const r = db.transaction("jobs").objectStore("jobs").getAll(); r.onsuccess = () => res(r.result);
    });
    return all.map((j) => ({ uploaded: j.uploaded, hasKey: !!j.contentKey }));
  });
  expect(record).toEqual([{ uploaded: true, hasKey: false }]);
});
