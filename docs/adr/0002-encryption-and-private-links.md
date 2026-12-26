# 0002 — Client-side encryption and private links

**Status:** accepted, implemented. Format: [crypto-format.md](../crypto-format.md).

## Decision

- Audio is encrypted in the browser with AES-256-GCM, per part, under a per-job key that is
  wrapped with age to the worker pool's public key.
- The worker seals the transcript with age to a per-job key pair made by the browser.
- **The private link's secret is that key pair's private key (an age identity).** The job's
  access token is a hash of it. The architecture document said both would be derived from a
  separate secret; using the identity directly removes a key-derivation step and a bech32
  encoder, with the same properties: the server stores only a hash of the token and cannot
  derive the key.

## Why these primitives

- AES-GCM is in every browser's WebCrypto, so the bulk encryption needs no library code.
- age gives public-key encryption with a small, audited format and compatible
  implementations in TypeScript and Java (see 0007). Both sides are tested against one vector file.
- Part number as nonce is safe because a key serves one job. Job id, part number and part
  count are authenticated, so parts cannot be moved, reordered or dropped unnoticed.

## Costs

- The age library is the largest part of the page script (125 kB gzip in total), partly post-quantum code this
  project does not use.
- Transcripts are encrypted but not signed (see the format document).
- Losing the link and the browser's storage loses the transcript. The interface says so.
