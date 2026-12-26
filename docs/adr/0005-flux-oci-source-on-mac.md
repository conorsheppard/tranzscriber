# 0005 — The Mac cluster reconciles from an OCI artifact

**Status:** accepted for the Mac cluster; the cloud cluster will differ.

## Context

The design has Flux pull manifests from the public Git repository and apply only signed
tags. The repository has no remote yet, and publishing needs the owner's approval.

## Decision

On the Mac, `scripts/mac-cluster push` packs `deploy/k8s` into an OCI artifact and pushes it
to a registry container on the Mac. Flux's `OCIRepository` source pulls it. The same
registry holds the worker image.

## Why this and not something else

- Flux's Git source speaks HTTP(S) and SSH only, so serving the local repository would need
  an SSH or smart-HTTP Git server: more moving parts than a registry, which is needed
  anyway for the image.
- OCI artifacts are a supported Flux source in their own right, so this exercises a real
  delivery path, not a workaround.
- The pull model is preserved: nothing pushes into the cluster, and the cluster needs no
  inbound access.

## Costs

- The registry is plain HTTP and unauthenticated, bound to the Mac's loopback address.
  Acceptable only because it never leaves this machine.
- Artifacts are not signed, so the signed-tag control is not yet exercised anywhere.
- The image digest is written into a tracked file by `promote`, so a local roll-out leaves
  a diff to commit. That is deliberate: the deployed digest is always in Git history.
