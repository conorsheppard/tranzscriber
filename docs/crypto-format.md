# Encryption format (version 1)

Both the browser (`apps/web/src/crypto`) and the worker (`apps/worker/src/tzworker/crypto.py`)
implement this. `apps/worker/tests/vectors.json` holds test vectors that both sides check.

## Audio (browser → worker)

- **Content key:** 32 random bytes per job, from the browser's CSPRNG.
- **Parts:** the file is cut into parts of `part_bytes` plaintext bytes (the last may be shorter).
- **Cipher:** AES-256-GCM per part. Each stored part is `ciphertext || 16-byte tag`.
- **Nonce (12 bytes):** eight zero bytes, then the part number (from 1) as a 4-byte big-endian integer.
  A key is used for one job only, so a part number never repeats under a key.
  Re-uploading a part re-encrypts identical plaintext, which yields identical bytes.
- **Associated data:** the UTF-8 string `tz1|{job_id}|{part_number}|{part_count}`.
  GCM authenticates it, so a part cannot be moved to another job or position, and dropping
  the last part changes `part_count` for every part that remains.
- **Stored object:** the parts concatenated in order.
- **Key envelope:** the content key encrypted with [age](https://age-encryption.org/v1) to the audio
  pool's X25519 recipients, base64-encoded, sent as `key_envelope` when the job is created.

## Transcript (worker → browser)

- The browser generates an age X25519 identity per job. Its recipient (`age1…`) is sent as
  `transcript_recipient`; the identity never leaves the browser.
- The worker encrypts the UTF-8 transcript with age to that recipient. The control plane stores the bytes as given.

## Private link

`/j/{job_id}#{identity}` where `identity` is the age identity (`AGE-SECRET-KEY-1…`).
The fragment is never sent to a server. The job's access token is derived from it:

    access_token = base64url(SHA-256("tz1-access|" + identity))

The server stores only SHA-256 of the access token. Holding the link therefore gives both
access to the job and the ability to decrypt its transcript; the server holds neither.

## What this does not give

- Transcripts are encrypted but not signed: someone who controls the control plane could
  substitute a transcript encrypted to the same recipient.
- The served web page is trusted: whoever can change it can read keys from then on.
