# 0001 — Lease protocol

**Status:** accepted, implemented (`apps/api/src/jobs/`).

## Decision

The database table is the queue. A worker claims a job with one SQL statement that takes a
time-limited lease, and renews it by heartbeat. Three rules:

1. **`lease_epoch` rises on every claim and is only a fencing token.** `heartbeat`, `fail`,
   `release` and the audio download must present the current epoch, so a worker that lost
   its lease cannot disturb the worker that now holds it.
2. **`failures` rises only when an attempt dies** (a lapsed lease taken over, or a reported
   worker failure). A graceful release or an infrastructure retry costs nothing.
3. **A finished transcript is accepted from any epoch**, unless the job was cancelled or
   already has a result.

## Why

- One counter for both jobs (an earlier draft) meant a clean hand-back during a roll-out
  used up the job's retry budget.
- Rejecting a late result throws away up to an hour of computation to protect against a
  duplicate that is harmless: the first result wins and the second is reported as a duplicate.
- The claim statement is two sub-selects joined by `UNION ALL`, each filtering on one status
  value, so each can use the partial index. A single `OR` query cannot, and every idle poll
  would scan finished jobs against D1's daily rows-read limit. A test asserts the query plan.

## Consequences

- A job can occasionally be transcribed twice (lease lapses, both workers finish). Accepted:
  wasted CPU, never a wrong result.
- Lease holders are identified by a per-process instance id, not by the shared pool token,
  so a replacement pod is never mistaken for the pod it replaces.
