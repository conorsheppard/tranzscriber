# 0006 — What milestone 1 leaves out

**Status:** accepted. Milestone 1 is a walking skeleton: every component exists and the
path works end to end, with the least behaviour that proves it.

| Not in milestone 1 | Arrives in | Until then |
|---|---|---|
| Speech recognition, audio decoding, sandbox | M2 | Placeholder engine returns the audio's SHA-256 |
| Worker heartbeats, result spool, start-up self-test, liveness probe | M2 | A job longer than the 120 s lease would be taken over; none is, with the placeholder engine |
| Invites, bot check, admission budgets, wait estimates, service states | M3 | Everyone is anonymous tier; per-owner active-job limit and size limits only |
| Purge of expired audio, transcripts and rows | M3 | Expiry is enforced when a transcript is read; nothing is deleted on a schedule |
| Worker quarantine (breaker) | M3 | Columns exist; no logic |
| `GET /v1/jobs` (list), metrics endpoint | M3, M5 | The interface keeps its own list in browser storage |
| Oracle store adapter, OpenTofu, Vault, cloud node | M4 | Local store simulator; Mac cluster only |
| Signed tags, image provenance, multi-architecture image | M4 | Local registry, unsigned |

The `invites` and `workers` breaker columns are in the first migration so that later
milestones add behaviour, not schema changes to live tables.

## Update, 2026-12-26

The first two rows are done except for the sandbox: the worker transcribes speech, sends
heartbeats on its own thread, spools results, runs a start-up self-test and has start-up,
liveness and readiness probes. See [0007](0007-java-worker-whisper-cpp.md).
