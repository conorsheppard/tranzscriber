# 0004 — Local development substitutes

**Status:** accepted.

## Object store

Locally and in tests, the audio store is Miniflare's R2 simulator behind the same
`AudioStore` interface the Oracle adapter will implement. It was chosen because it gives a
real multipart implementation on disk with no account. **It is never deployed:** R2 needs a
payment card and bills overage, which the project's cost rule excludes. The binding exists
only in the `dev` environment of `wrangler.jsonc`.

Risk: the simulator may accept things Oracle rejects (minimum part size, headers). The
Oracle adapter gets its own tests against a real bucket in milestone 4.

## VM image

The Mac cluster's VM runs Ubuntu 24.04, not the current LTS. On an Intel Mac, Apple's
virtualisation framework cannot boot Linux 6.12 or later before macOS 15.5
([lima-vm/lima#3334](https://github.com/lima-vm/lima/issues/3334)); Ubuntu 26.04 hung at
boot on this machine (macOS 14.8). Ubuntu 24.04 (kernel 6.8) boots in about 40 seconds.

Consequence: the Mac node's kernel is older than the cloud node's will be. That matters for
the decoder sandbox (Landlock features depend on kernel version), which must therefore be
verified on the cloud node, not only here.

## Architecture

This Mac is x86-64; the cloud node will be ARM. The worker image is built for one
architecture so far. Multi-architecture builds arrive with the real engine in milestone 2.
