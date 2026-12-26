# Tranzscriber — architecture

The design this repository implements. Agreed before implementation began (2026-12-19) and
revised on 2026-12-26, when the worker moved from Python to Java with whisper.cpp.
Decisions made since, and deviations from this document, are recorded in [`adr/`](adr/).

## Revision of 2026-12-26: Java worker with whisper.cpp

**What changes:** only the worker's implementation and the speech model. The control plane, worker protocol, lease rules, encryption format, interface, manifests' security posture and delivery pipeline are unchanged. The Python worker is deleted once the Java worker passes the same end-to-end tests.

**Integration chosen: a whisper.cpp subprocess per job**, behind the engine interface.

| Option | For | Against | Verdict |
|---|---|---|---|
| Subprocess (`whisper-cli` per job) | A crash or leak in native code cannot take down the JVM that holds the lease and heartbeat. Untrusted audio is parsed in a process that can be sandboxed away from the pool key and token. Pinned upstream release, no binding layer. Works unchanged under native compilation. | Model reloaded per job (under a second, against minutes of work). Progress read from the process's output. | **Chosen** |
| Java bindings (JNI/JNA) | Model stays loaded; no process start. | Published bindings are stale (official artifact 2023; whisper-jni bundles 1.7.1 against upstream 1.9.6). A native crash kills the worker mid-lease. Audio parsing shares an address space with the secrets. JNA is awkward under native compilation. | Rejected |
| Sidecar `whisper-server` | Model stays loaded; container-level isolation with no secrets mounted; good native-sidecar practice. | Upstream ships it as an example with a security warning. No progress, no cancellation of a running inference, hour-long HTTP requests. Two containers to version; the worker no longer runs as one plain container. | Deferred to the lab (L3) as an alternative engine |

**Measured on this Mac (2 cores, portable x86-64 build), 115 minutes of public test audio:** base.en 5.4% word error rate, 5.6× real time; tiny.en 7.1%, 9.4× real time. base.en stays the default (`docs/measurements/2026-12-26-model-benchmark.md`). Found while building: FFmpeg cannot decode some MP4/M4A files from a pipe (the index is at the end of the file), so decrypted audio goes to a memory-backed volume instead of a pipe; it never reaches the node's disk.

**Implications**

1. **Idle-instance reclamation.** The memory shield assumed a 2–3.5 GB resident model. base.en is about 0.4 GB and is loaded only while a job runs, so an 8 GB node would idle at roughly 19% memory, under Oracle's 20% line. Response: size the node to the workload (2 OCPU with 4 to 6 GB puts idle memory at 25–37%), decided from measurement in M4; the control plane's auto-start remains the recovery path. No artificial load.
2. **Accuracy.** base.en is markedly less accurate than the models first shortlisted, especially on accents, noise and overlapping speech. Accepted by the owner's choice of the smallest reasonable model; the benchmark quantifies it and the model is one setting.
3. **Sandboxing needs a small native launcher.** A JVM cannot apply seccomp or Landlock to a child before it starts. A launcher of about 100 lines of C applies them and then starts FFmpeg or whisper-cli. Until it lands, the children get a scrubbed environment, resource limits and timeouts only.
4. **Encryption in Java.** AES-GCM is in the JDK. age comes from the `jagged` library (Apache-2.0, one maintainer, last release 2024). Interoperability is pinned by the shared test vectors; if it fails them, the fallback is the reference `age` binary as a subprocess.
5. **Image and memory.** The image carries a JRE, FFmpeg, two small binaries and the model (about 150 MB for base.en). As built it is about 1.5 GB, most of it FFmpeg's libraries. The pod's memory limit is 2 GiB: measured for a 65-minute recording, whisper.cpp needs about 1 GB (it grows with the recording's length), the JVM about 260 MB and the decoded audio 125 MB.
6. **Simpler model evaluation.** One engine, two models, public test sets, run as a Kubernetes Job. The multi-engine bake-off is dropped.

**Order of work**

1. Java worker skeleton (Quarkus 4, JVM mode, Java 25): protocol client, decryption, sealing; passes the shared encryption vectors.
2. Independent heartbeat thread; graceful shutdown; failure classes; fake engine kept for tests.
3. whisper.cpp engine: FFmpeg → `whisper-cli` pipeline with built-in voice detection; model and thread count configurable.
4. Image (multi-stage, pinned, non-root), manifests (memory, grace period, probes), Makefile, CI.
5. Benchmark tiny.en against base.en on public test sets; record results; confirm or change the default.
6. Remove the Python worker; update documents and decision records.
7. Sandbox launcher (seccomp, Landlock), then metrics.

## Context

- The repository is empty (one init commit), so there is nothing to reuse or migrate.
- Goal: a web service where a user uploads an audio file, it is transcribed asynchronously, and the transcript is retrieved later.
- Ongoing cost is zero, with no exposure to usage-based charges.
- Under overload the service stays responsive, accepts work where it honestly can, tells users how long they will wait, and does not lose accepted work.
- The project is a portfolio piece. Operating Kubernetes, GitOps, infrastructure as code, CI/CD, testing, observability and security controls are objectives in their own right.
- Guiding rule from the review: keep the application lean (no speculative business features) and the engineering comprehensive.

## Decisions

| Topic | Decision |
|---|---|
| Scale | Personal / portfolio. Under 50 audio-hours a month; a 20 audio-hour day is absorbed by queueing. |
| Privacy | Speech recognition runs only on infrastructure the owner controls. |
| Audio | Up to about 1 hour per file (65 min, 95 MB by default; configurable). English only. Plain text output. |
| Cost | Strict $0. A verification-only card with Oracle is accepted; the Oracle account is never upgraded, so it cannot be charged. No other provider holds a card. |
| Worker host | Oracle Always Free ARM VM (always on) running single-node K3s; a second K3s cluster on the owner's Mac for development, first roll-out stage and backup. |
| Storage | Oracle Object Storage behind a store interface. |
| Encryption | Audio is encrypted in the browser from v1; transcripts are sealed by the worker to a per-job key. The control plane and the bucket hold ciphertext only. |
| Access | Open demo with a small anonymous allowance behind a bot check; an invite code unlocks full limits. |
| Bot check | Cloudflare Turnstile, isolated on a separate origin so no third-party script runs on pages that hold keys. |
| Application scope | Lean: no tenants, plans, entitlements or accounts. Boundaries kept as functions and interfaces. |
| Worker runtime | Java 25 with Quarkus (JVM mode; native compilation explored later). whisper.cpp as a subprocess. |
| Speech model | Whisper base.en by default, configurable; tiny.en benchmarked against it. |
| Engineering scope | Kubernetes, GitOps (Flux), OpenTofu, CI/CD, automated tests, Grafana Cloud observability, security controls, configurable limits, pre-launch model benchmark. |
| Test environments | Ephemeral, not a permanent staging environment. |
| Kubernetes learning | Full learning track, including a documented recovery process for the cloud node. |
| Model benchmark | Public test sets only. |
| Repository | Public, on GitHub. No plaintext secrets or audio. |
| Interface | React single-page app. The link secret is removed from the address bar after loading. |
| Data location | Europe preferred (Oracle home region in Europe; D1 location hint `weur`; Grafana EU stack). |
| Hostname | `workers.dev` in v1. A domain is bought before accounts exist. |

Fixed constraints: zero ongoing cost with no usage-based exposure; no card on file beyond Oracle's verification; Kubernetes from the outset; public test sets only.

## Architecture

```
Browser ──HTTPS──▶ Control plane: Cloudflare Worker (API + static UI), Free plan
   │                    │ SQL                         │ signed HTTPS (only client of the store)
   │ iframe             ▼                             ▼
   ▼               D1: owners, invites, jobs,    Oracle Object Storage:
Gate Worker        transcripts, workers          encrypted audio parts (private bucket)
(Turnstile,             ▲
 separate origin)       │ HTTPS polling: claim, audio, heartbeat, complete
                Transcription worker: stateless container, outbound HTTPS only
                Clusters: K3s on the Oracle VM (production), K3s on the Mac (first stage, backup)
                        │ metrics and logs pushed out
                        ▼
                Grafana Cloud (alerts) ──heartbeat──▶ healthchecks.io
```

Design rules:

1. **Two planes.** Intake never depends on a worker being alive. Overload, or no worker, becomes waiting time.
2. **The database is the queue.** Workers claim jobs with a lease. No message broker.
3. **Workers pull.** No inbound ports on any worker host.
4. **Content is opaque to the control plane.** It relays and stores ciphertext; validation happens in the worker.
5. **The control plane is the only client of the object store.** Every storage request is one it counted.
6. **Limits are configuration**, in one typed file, never constants scattered in code.
7. **Boundaries, not features.** `authenticate`, `can`, `resolveLimits`, the store interface, the engine interface and the upload descriptor are the extension points.

## Data model (D1)

| Table | Key columns |
|---|---|
| `owners` | id, cookie_hash, tier (`anonymous` / `invited`), invite_id, disabled_at, last_job_at. One per browser. |
| `invites` | code_hash, tier, max_uses, used, expires_at, note |
| `jobs` | id (128-bit random), owner_id, tier, status, priority, sched_key, lease_epoch, failures, max_failures, infra_retries, lease_owner, lease_worker, lease_expires_at, attempt_deadline_at, run_after, source_bytes, parts (count, size), upload_id, key_envelope, transcript_recipient, duration_declared_s, duration_actual_s, progress, pipeline_version, timings, error_class, error_code, token_hash, idempotency_key, client_hash, max_wait_until, purge_audio_after, purge_after, timestamps |
| `transcripts` | job_id, format, ciphertext, bytes, created_at |
| `workers` | id, token_hash, pipeline_version, arch, last_seen_at, speed_ewma, bad_streak, quarantined_at, disabled |

- Index: `jobs_live ON jobs(status, priority DESC, sched_key) WHERE status = 'queued' OR status = 'processing'`; `(owner_id, created_at)`; `(created_at)`.
- Audio and job budgets are counted from job rows. One small `usage` table (period, key, value) holds the storage request counts, which cannot be derived from job rows.
- `config/limits.ts` holds per-tier limits and global budgets. Operational switches (`MODE_OVERRIDE`, `DEMO_ENABLED`, operator notice) are Worker variables.

Default limits:

| Limit | `anonymous` | `invited` |
|---|---|---|
| Max file size / duration | 30 MB / 10 min | 95 MB / 65 min |
| Audio per day | 20 min | 4 h |
| Active jobs | 1 | 2 |
| Longest wait accepted | 30 min | 24 h |
| Accepted while no worker is online | No | Yes, for 24 h |
| Transcript retention | 1 day | 7 days |
| Priority | 0 | 10 |
| Bot check | Every job | On invite redemption |

Global: anonymous audio 2 h a day in hourly buckets, 3 demo jobs a day per network (salted, daily-rotated hash of the address prefix, kept 48 h); 150 jobs a day; 1,300 storage requests a day; storage budget 15 GB; maximum queue age 7 days; failed-job audio kept 24 h.

**Storage request budget.** Oracle allows 50,000 Object Storage requests a month, and a job cap alone does not respect it: the earlier 200 jobs a day at about 12 requests each is 72,000 a month.

- The control plane is the only client of the store, so it counts every request it issues in a `usage` row per day and per month, written in the same batch as the job update.
- Requests per job are cut: files up to one part (32 MiB) use a single upload; larger files use multipart with 32 MiB parts; the worker downloads the object in one streamed request.

| Job | Requests (one attempt) | Worst case (3 attempts, one resume) |
|---|---|---|
| Up to 32 MiB (every demo job) | 3: put, get, delete | 5 |
| 95 MB | 7: create, 3 parts, commit, get, delete | 10 |

- The daily budget is the binding limit: 1,300 a day × 31 days is 40,300, which is 80% of the allowance. Meeting the daily budget therefore guarantees the monthly one, with 20% left for calls Oracle may count that the control plane does not issue (to observe in M0).
- Admission reserves a job's worst case and refuses new jobs with reason `storage_quota` once the day's used plus reserved requests would exceed the budget. That is at least 130 full-size jobs a day; the 150-job cap binds only for small files.
- Deletes and purges are never refused, so retention promises hold at the limit. They are counted, and the reserve covers them.
- The monthly count is a metric with an alert at 60%.

## Job lifecycle and worker protocol

States: `awaiting_upload → queued → processing → succeeded | failed | cancelled`, plus `expired`. A job is **accepted** when all parts are committed in the bucket and the row is `queued`.

- **Identity:** the worker token identifies the pool; a per-process instance id, sent with every call, is the lease holder.
- **Counters:** `lease_epoch` rises on every claim and is used only for fencing. `failures` rises only when an attempt dies (a `worker`-class failure, or a lapsed lease reclaimed by another instance).
- **Lease:** 120 s, heartbeat every 30 s, never past `attempt_deadline_at` (1.5 × audio length, minimum 5 min). A heartbeat from the current epoch revives a lapsed lease nobody reclaimed. Reclaim waits 60 s × `failures`.
- **Fencing:** `heartbeat`, `fail`, `release` and audio download must present the current epoch.
- **Completion:** accepted from any epoch unless the job was cancelled or deleted, or already has a result (duplicate: 200; gone: 410 and the worker drops its copy). A fenced-out worker finishes and submits.
- **Online:** a worker polled within 90 s, or a live lease exists.

| Failure class | Effect |
|---|---|
| `input` (unsupported format, no speech, too long) | Terminal `failed` with a reason. Audio kept 24 h. |
| `infrastructure` (download or control-plane error) | Requeued with backoff; at most 12 tries over 24 h. Missing audio is `source_lost`, terminal. |
| `worker` (crash, out of memory, watchdog) | `failures + 1`; `failed` (`attempts_exhausted`) at 3. Audio kept 24 h. |

**Breaker (control plane):** a worker is quarantined after consecutive failed attempts spanning at least two jobs with no success between, lapsed leases included. Claims return 204 until `scripts/unquarantine`.

**Claim** (one D1 batch: liveness update, mark exhausted lapsed jobs failed, then the statement below; checked on local SQLite, both branches use the index):

```sql
UPDATE jobs
   SET status = 'processing',
       lease_epoch = lease_epoch + 1,
       failures = failures + (status = 'processing'),
       lease_owner = :instance, lease_worker = :worker,
       lease_expires_at = :now + :lease_s,
       attempt_deadline_at = :now + MAX(300, CAST(1.5 * COALESCE(duration_actual_s, duration_declared_s, :max_duration_s) AS INTEGER)),
       started_at = COALESCE(started_at, :now)
 WHERE id = (SELECT id FROM (
               SELECT * FROM (SELECT id, priority, sched_key FROM jobs
                               WHERE status = 'queued' AND run_after <= :now
                               ORDER BY priority DESC, sched_key LIMIT 1)
               UNION ALL
               SELECT * FROM (SELECT id, priority, sched_key FROM jobs
                               WHERE status = 'processing'
                                 AND lease_expires_at + 60 * failures < :now
                                 AND failures + 1 < max_failures
                               ORDER BY priority DESC, sched_key LIMIT 1))
             ORDER BY priority DESC, sched_key LIMIT 1)
   AND (status = 'queued' OR (status = 'processing' AND lease_expires_at < :now))
RETURNING *;
```

Public API (`/v1`):

| Call | Purpose |
|---|---|
| `POST /jobs` | Idempotency lookup, admission pass check (anonymous), limits, create job. Returns an upload descriptor: part size and part URLs. Carries the key envelope and the transcript recipient. |
| `PUT /jobs/{id}/parts/{n}` | Stream one encrypted part to the bucket. Safe to retry. |
| `GET /jobs/{id}/upload` | Parts already stored, for resuming. |
| `POST /jobs/{id}/upload/complete` | Commit the parts; job becomes `queued`; returns position and wait estimate. |
| `GET /jobs/{id}`, `GET /jobs/{id}/transcript`, `DELETE /jobs/{id}`, `GET /jobs` | Status with `poll_after_s`; sealed transcript; cancel and purge; the caller's jobs. |
| `POST /invites/redeem`, `GET /status`, `GET /health` | Invite; service state and wait estimate; liveness. |

Worker protocol (`/internal/v1`, bearer token): `POST /claim`, `GET /jobs/{id}/parts/{n}`, `POST /jobs/{id}/heartbeat`, `POST /jobs/{id}/complete`, `POST /jobs/{id}/fail`, `POST /jobs/{id}/release`. `GET /internal/v1/metrics` takes a separate read-only token.

Polling: clients every 15–30 s while transcribing, scaled to the estimated wait while queued (cap 10 min). Workers every 5 s after a job, backing off to 20–30 s.

## Storage, upload and encryption

**Store interface:** `put` (single upload), `createUpload`, `putPart`, `listParts`, `commit`, `abort`, `get` (streamed), `delete`. Every call reports to the request counter. The Oracle adapter is the only implementation in v1; a fake backs local tests. Backblaze B2 is the named fallback.

**Oracle bucket:** private, no versioning, in the home region. A dedicated IAM user limited to this bucket. Native multipart upload; parts stream through the Worker untouched.

**Interrupted upload recovery**

- The browser splits the encrypted file into parts (default 32 MiB, set by the descriptor) and uploads them in order with per-part retry. A file of one part is a single upload.
- Upload state (job id, parts confirmed) and the content key (a non-extractable WebCrypto key) are kept in browser storage, so the upload resumes after a network drop, a tab reload or a browser restart, as long as the file is still selected.
- An `awaiting_upload` job can be resumed for 24 h, then it expires and its parts are aborted.

**Retention and automatic deletion** (all in `config/limits.ts`)

| Data | Kept | Deleted by |
|---|---|---|
| Audio | Until success; 24 h after any failure; at most 7 days queued | Control-plane purge from job rows (hourly cron); the user's delete |
| Unfinished uploads | 24 h | Purge; Oracle rule aborting uncommitted multipart uploads after 2 days |
| Any object | 10 days | Oracle lifecycle rule (backstop) |
| Transcript | 1 or 7 days | Purge; expiry is also enforced at read time, so a late cron never serves an expired transcript |
| Job metadata | 30 days | Purge |
| Owner record | 90 days after last job | Purge |

**Audio encryption (browser to worker)**

1. The browser generates a random 256-bit content key per job.
2. Each part is encrypted with AES-256-GCM (WebCrypto). The part number is the nonce, and job id, part number and part count are bound in as associated data, so parts cannot be reordered, dropped or moved between jobs.
3. The content key is wrapped with age (X25519) to the **audio pool key** and stored on the job as `key_envelope`.
4. The worker unwraps the envelope and decrypts parts as it streams them into a memory-backed work volume for the decoder. Plaintext never touches disk.

**Key management**

| Key | Where it lives | Rotation | Loss |
|---|---|---|---|
| Audio pool key pair | Generated on the owner's machine. Public half in `config/`. Private half in Oracle Vault (read by the cloud node through its instance identity), in a Secret on each cluster, and in the owner's offline backup. | Yearly, or on suspicion: new pair published; workers hold the old key until the queue drains (7 days). | A rebuilt node reads it from Vault. If the Oracle account is lost, the Mac cluster gets it from the offline backup. |
| Content key | Browser (until upload completes); wrapped on the job row | Per job | Job is re-uploaded |
| Transcript key pair | Browser storage and the private link | Per job | Transcript unreadable; stated in the interface |
| Worker and Grafana tokens | Oracle Vault; cluster Secrets | Quarterly | Revoke and reissue |

One pool key, not one per node, so any worker in the pool can process any queued job and a replaced node needs no re-wrapping.

**Sealed transcripts:** the browser creates a key pair per job; the worker seals the transcript to it (age); the database stores ciphertext. Sealing protects the database and its restore history. It does not protect against a compromised control plane, worker or page, and transcripts are not authenticated.

**Private links:** `/j/{job}#{secret}`. The secret derives the access token (stored hashed) and the transcript key. The page removes it from the address bar after loading; saving the link is an explicit step that gates "you can close this page".

## Bot protection without third-party scripts on key pages

- A second small Worker (the **gate**) on its own `workers.dev` hostname serves one page that loads Turnstile.
- The app embeds that page in a sandboxed cross-origin iframe. Browsers isolate it from the app's DOM, storage and keys.
- The gate verifies the Turnstile token server-side and returns a signed, single-use **admission pass** (HMAC, 5 min) to the app through `postMessage`; the app checks the sender's origin.
- `POST /jobs` (anonymous) and invite redemption require a pass. The app's CSP is `script-src 'self'` with `frame-src` limited to the gate.
- If Turnstile is unavailable the demo is closed; invited users are unaffected.

## Worker

- Java 25, Quarkus 4 in JVM mode. The only inbound port serves health and metrics. Multi-arch image (arm64, amd64) in M4.
- Pipeline: decrypt stream to a file on a memory-backed volume → `ffprobe` (format allow-list, length check) → FFmpeg (to 16 kHz mono WAV) → `whisper-cli` with built-in Silero voice detection → plain text with paragraph breaks → seal. Plaintext audio exists only in memory and is deleted when its job ends.
- whisper.cpp built from a pinned release tag; model files pinned by SHA-256 and baked into the image; `TZ_MODEL` and `TZ_THREADS` select model and threads.
- Heartbeat on its own thread, independent of the pipeline. A `stop` answer cancels the job; after `lost` the worker finishes and submits anyway.
- Children run with an empty environment, resource limits and a deadline; then under the sandbox launcher (seccomp without sockets, Landlock without access to secrets).
- Start-up self-test: transcribe a bundled short clip; tied to the start-up probe.
- Result spool on an `emptyDir`, flushed before the first claim; retried until accepted or 410.
- On SIGTERM: stop claiming, finish the job (grace 25 min), flush, exit.
- Micrometer metrics in Prometheus format; structured JSON logs with no content. Decoder and engine error output is never logged.

## Kubernetes

**Service scope** (changed only by signed tag; every component has a purpose and a measured cost)

| Item | Choice |
|---|---|
| Node | `VM.Standard.A1.Flex`, 2 OCPU; memory 4–8 GB, decided from measurement in M4 (see revision v12). No inbound rules except SSH from the owner's address. |
| K3s | Pinned release; single server, SQLite; Traefik, ServiceLB and metrics-server disabled. Upgraded quarterly by hand at first. |
| GitOps | Flux (source and kustomize controllers). Verifies tag signatures with a key held off GitHub. Reconciler scoped to the worker namespace; cluster-scoped objects applied at bootstrap. |
| Worker | One Deployment, one replica, `Recreate` strategy. Memory request equals limit; CPU request, no limit. Non-root, read-only root, no service-account token, restricted pod security. |
| Policy | Egress to Cloudflare's ranges and DNS only, metadata address blocked. Admission policy: images by digest from one registry. |
| Canary | CronJob running the deploy smoke-test client once a day. |
| Benchmark and soak | Kubernetes Jobs under the production pod spec. |
| Telemetry | One Grafana Alloy agent. |
| Layout | `deploy/k8s/base`, `deploy/k8s/clusters/{oracle,mac,ci}` |

**Learning track**

| Stage | With | Content |
|---|---|---|
| L0 | M1 | K3s in a Lima VM on the Mac, built by the same bootstrap script as the cloud node, reconciled by Flux. An ephemeral k3d cluster in CI applies the real manifests and asserts the policies. |
| L1 | M2 | Benchmark and soak Jobs. Node resource budget measured: throughput bare, under K3s, and with each add-on. |
| L2 | M4 | Cloud node bootstrap; promotion Mac → cloud; admission policy; recovery drills below. |
| L3 | After M5 | Multi-node lab (3 servers, 2 agents, embedded etcd): quorum loss and restore, drain under disruption budgets, node loss against lease timing, skewed upgrades, certificate and key rotation, KEDA on the metrics endpoint, self-managed Prometheus, Loki, Alertmanager and Grafana, SOPS secrets, the upgrade controller, an egress allow-list proxy, Oracle's micro VMs as agents. |

Each drill leaves a dated report in `docs/drills/`. Nothing in the learning scope may block or run on the service path; promotion needs a decision record.

## Instance reclamation: likelihood, consequences, recovery

**Rule:** Oracle may reclaim an Always Free instance when, over 7 days, 95th-percentile CPU, network and memory (ARM shapes) are all under 20%.

| Criterion | This workload | Under 20%? |
|---|---|---|
| CPU | Busy 1–3 h a week; 8.4 h a week is needed to lift the 95th percentile | Yes |
| Network | Kilobytes per second on average | Yes |
| Memory | With base.en loaded only during jobs: about 1.5 GB idle. That is 19% of 8 GB, or 37% of 4 GB | Depends on node size: yes at 8 GB, no at 4 GB |

**Likelihood**

- Depends on node size since the move to a small model (revision v12). On a 4 GB node idle memory keeps the instance outside the rule; on 8 GB it does not, and reclamation becomes likely within weeks of low use.
- Rises to likely if the worker is down or quarantined for 7 days (the platform alone is an estimated 12–19%), or if Oracle's metric does not count the model's memory. Both are measured in M0.
- Memory is the only shield, and it rests on estimates. No artificial load is used to evade the rule.
- Separate, unquantifiable risks: capacity or policy changes (the allowance was halved in 2026) and account closure.

**Consequences and recovery**

| Event | Effect | Recovery | Manual work |
|---|---|---|---|
| Instance stopped | Processing pauses; intake continues; invited uploads accepted for 24 h; demo closed. Nothing is lost: audio is in the bucket and jobs are in D1. | The control plane's cron sends a start request when no worker has polled for 10 min (at most every 30 min; separate API key limited to `InstanceAction`). K3s, Flux and the worker start on boot; leases lapse and jobs are reclaimed. | None |
| Node corrupted | Same | `scripts/rebuild-node`: replace the boot volume; `cloud-init` installs K3s and Flux and reads secrets from Vault; Flux applies the manifests. | One command |
| Instance terminated | Same, possibly for days | `scripts/recreate-node` loops `tofu apply` until Oracle has capacity. The Mac cluster takes over meanwhile with the same pool key. | One command; start the Mac cluster |
| Oracle account lost | Queued audio lost; those jobs fail with "please upload again". Transcripts unaffected. | Mac cluster; switch the store adapter to the fallback; pool key from the offline backup. | An hour or two |

- Recovery objectives, to be measured by drill: stopped instance resumes processing within 45 min unattended; rebuild within 60 min with under 10 min hands-on.
- Prevention: alert when memory use falls below 25% or the worker is down for a day; monthly Oracle sign-in.
- Documented in `docs/runbook.md`; drilled in L2 (stop, rebuild, recreate) with reports.

## Demand management

- **Admission (`POST /jobs`):** override → admission pass (anonymous) → tier limits → global checks (worker online or within grace, estimated wait within the tier's longest wait, budgets, storage). Rejections carry a reason code and a retry time.
- **Scheduling:** invited before anonymous, first in first out within a priority, active-job caps per owner.
- **Wait estimate:** audio ahead plus own length, divided by measured worker speed; shown as a range.
- **States, derived per request:** `open`; `demo_closed` (worker offline within grace, long invited wait, or demo budget spent); `paused` (no intake); `maintenance` (manual).
- A queue simulation on a fake clock in CI asserts a bounded queue, ordering and honest estimates.

## Free-plan budgets

| Allowance | If reached | Kept below by |
|---|---|---|
| Worker requests, 100,000 a day | API down until 00:00 UTC; static page still loads. Anyone can cause this with a flood; nothing at $0 prevents it. Accepted work is not lost. | No API call on page view; slow polling; budget assertions in CI; alert at 60% |
| Worker CPU, 10 ms a request | Request fails | Bodies streamed untouched; one signature per storage call; measured in M0 |
| D1 rows read 5 M / written 100,000 a day | All queries fail | Indexed hot paths, asserted in tests; job cap |
| Oracle requests, 50,000 a month | Not documented | Every request counted; daily budget of 1,300 enforced at admission (40,300 a month at most); alert at 60% |
| Oracle storage, 20 GB | Uploads rejected | 15 GB budget at admission |
| Grafana, 10,000 series | Excess discarded | Allow-list of a few hundred |

## Security

- **Who can read content:** the uploader and link holders (transcript); the worker host, and therefore Oracle, the operator and whoever controls the repository's signing key (audio and transcript in memory). Cloudflare and the bucket hold ciphertext; Grafana Labs receives operational metadata only.
- **Remaining limits:** whoever can change the served page could leak keys from then on; metadata stays visible.
- **Supply chain:** lockfiles with hashes; actions pinned by commit; fork pull requests get no secrets; image provenance verified on the pull request that changes the digest; Flux applies signed tags only.
- **Control plane:** `preview_urls` off (checked in CI); uniform 404 for unknown and unauthorised jobs; host-only HttpOnly cookie plus Origin check; strict CSP.
- **Secrets:** never in instance user data or the repository. The cloud node reads them from Vault; the Mac gets them from a bootstrap script.
- **Credentials table** in `docs/threat-model.md` covers Cloudflare, Oracle (storage key, instance-action key, admin), GitHub, the tag-signing key, Grafana, Turnstile, the pool key, worker tokens and the OpenTofu state passphrase.

## Delivery

**Infrastructure as code:** `wrangler.jsonc` and SQL migrations (control plane, gate); OpenTofu for Oracle (network, instance with a replacement guard, bucket, lifecycle rules, IAM, Vault, dynamic group), applied from the owner's machine with client-side encrypted state; `cloud-init` for the node; Kustomize applied by Flux; `ops/monitoring/` for rules and dashboards.

**Ephemeral test environments** (no permanent staging)

| Level | When | What |
|---|---|---|
| Local stack | Every pull request | `wrangler dev` (the production runtime, local D1), fake store, a k3d cluster running the real worker image from the real manifests. Full journey with a short real clip, plus accessibility checks. Created and destroyed inside the CI job. |
| Cloud environment | Every merge to main, before production | A uniquely named Worker, gate and D1 database in a **second free Cloudflare account**, with an Oracle bucket prefix of its own. Migrate, deploy, smoke test against a short-lived CI worker, tear down. A nightly sweeper removes leftovers. |
| Production | After one approval | Record a D1 restore bookmark, migrate, deploy, smoke test, automatic rollback. |

- The second account isolates quotas and deploy tokens from production, which a same-account staging could not (tokens are account-wide).
- Cloudflare's documentation recommends separate accounts for environments; the free plan allows 10 D1 databases an account, so environments are deleted, not accumulated.
- Not available at $0: an ephemeral cloud Kubernetes node. The cluster side of every environment is k3d in CI or the Mac cluster.

**Pipeline checks:** lint and types; unit and integration tests in the Workers runtime; JUnit (worker); lease property tests including roll-out and outage interleavings; access matrix from the route list; queue simulation; query plan and rows-read assertions on a seeded table; worker-protocol schemas; manifest and OpenTofu validation; policy assertions on the CI cluster; log-safety test (a tagged file's tag appears in no shipped line); two-architecture image build.

**Release:** `scripts/promote-worker` opens a pull request changing the image digest; the owner signs a tag; the Mac cluster applies it first, then the cloud node. Migrations are expand-then-contract; the control plane deploys first and accepts the previous protocol version.

## Observability

Grafana Cloud's free plan (no card) is the system that alerts.

| Source | Collected by | Carries |
|---|---|---|
| Node and cluster | Alloy agent, pushing out | Host and pod metrics, worker `/metrics`, Flux status, allow-listed log lines |
| Control plane | Grafana's hosted scrape of `/internal/v1/metrics` every 60 s | Queue depth, oldest wait, jobs by state, workers online and quarantined, budget headroom, last canary success. Flows when the node is down. |
| Outside-in | Grafana synthetic checks | Availability as a user sees it |
| Alert path | Always-firing alert pings healthchecks.io | Silence means Grafana or the route is broken |

- Applications expose Prometheus-format metrics and JSON logs only; the agent holds the only vendor settings; rules, routing and dashboards are files in open formats. Moving to a self-managed stack is an endpoint change, practised in the lab with a second write target.
- No always-on machine outside the application exists at $0, so the self-managed stack cannot be the system that alerts.

## Speech model

- Engine: whisper.cpp. Default model base.en; tiny.en is the smaller candidate.
- Benchmark: a Kubernetes Job (also runnable with Docker) over a fixed list of public recordings with reference transcripts: read speech (LibriSpeech test-clean and test-other samples) and conversational or meeting-like speech, plus stress clips (silence, music, noise).
- Measures: word error rate after text normalisation, with a bootstrap confidence interval; output on non-speech; speed (× real time) on 2 cores; peak memory.
- Rule: keep base.en unless tiny.en's error rate is within the confidence interval of base.en's. Gates: at least 4× real time on the cloud node; no output on silence; no failures.
- Caveats: public sets flatter models trained on similar data and do not measure the owner's audio; speed measured on the Mac is x86-64 and must be repeated on the ARM node.

## Interface

Journey: landing (no API call) → file chosen (wait estimate, or why not) → bot check in the gate frame (anonymous) → encrypting and uploading with progress and resume → accepted, with a "save your private link" step → waiting (state, time range) → result (decrypt in the browser, copy, download, delete).

- Show the wait before the upload. Ranges, never countdowns. Every error says what happened, whether the file is safe and what to do next.
- WCAG 2.2 AA: keyboard operation, live-region status, button alternative to the drop zone, automated checks plus a manual keyboard and screen-reader pass, an accessibility statement.
- Vite, TypeScript, React; job state machine in plain TypeScript; runtime dependencies limited to React and the encryption library.

## Files to create

```
apps/api/        Worker: src/index.ts, src/auth/{authenticate,policy}.ts, src/limits.ts, src/db/,
                 src/jobs/{state,claim,admission,eta}.ts, src/storage/{store,oci,fake}.ts, src/oci/{sign,instance}.ts,
                 src/purge.ts, src/metrics.ts, migrations/, wrangler.jsonc
apps/gate/       Gate Worker: Turnstile page, pass issuing
apps/web/        React UI: upload (parts, resume), status, transcript, src/crypto/
apps/worker/     Java (Quarkus) worker: protocol client, crypto, pipeline, heartbeat, engines (fake, whisper.cpp), sandbox launcher (C), Dockerfile
apps/smoke/      Smoke-test and canary client
packages/contracts/  JSON Schemas for the worker protocol
config/          limits.ts, workers.json (pool public key)
infra/oracle/    OpenTofu, cloud-init.yaml
infra/lima/      Mac cluster VM template
deploy/k8s/      base, clusters/{oracle,mac,ci}
ops/monitoring/  rules, dashboards, alert routing, agent config
bench/           Harness and test-set manifest
scripts/         bootstrap-node, rebuild-node, recreate-node, promote-worker, create-invite, create-worker-token,
                 rotate-pool-key, requeue, unquarantine, slo-report
docs/            adr/, drills/, measurements/, runbook.md, threat-model.md, privacy.md, accessibility.md
.github/workflows/  ci.yml, release.yml, scheduled.yml
```

## Milestones

| # | Outcome |
|---|---|
| M0 | Oracle account and ARM instance obtained (European home region). Mac tooling installed (Lima, Node, pnpm). Spikes below resolved. |
| M1 + L0 | Walking skeleton: create → encrypted multipart upload → queue → fake-engine worker running in K3s on the Mac, deployed by Flux → UI decrypts the result. CI runs the local ephemeral stack. |
| M2 + L1 | Java (Quarkus) worker with whisper.cpp: decrypt, decode, voice detection, sealing, heartbeats, failure classes, spool, self-test, sandbox launcher. tiny.en against base.en benchmark; resource budget measured. |
| M3 | Demand management: tiers, invites, gate and admission pass, admission, wait estimate, states, breaker, purge. |
| M4 + L2 | Cloud: OpenTofu, Vault, `cloud-init`, Flux with signed tags, promotion Mac → cloud, ephemeral cloud environment, production pipeline. Model benchmark repeated on the ARM node. Recovery drills. |
| M5 | Operability: Grafana rules and dashboards, synthetic checks, dead-man's switch, auto-start, canary, runbook, privacy notice, accessibility pass. Launch. |
| L3 | Multi-node lab and drills. |

## Verification

- **End to end (local stack):** upload a reference clip; the decrypted transcript matches; the bucket and database hold only ciphertext.
- **Upload recovery:** drop the connection mid-part, reload the tab mid-upload, and resume; tamper with, reorder and drop a part and confirm the worker rejects each.
- **Protocol:** property tests; kill the worker mid-job (one transcript stored); block the control plane for 10 min mid-job (spooled result accepted); roll out during a job (job finishes, no attempt spent); a worker that fails every job is quarantined and `requeue` restores the jobs.
- **Recovery drills:** stop the instance (auto-start, queue drains, time measured); replace the boot volume; destroy and recreate; rotate the pool key with jobs queued; restore the pool key from the offline backup onto the Mac cluster.
- **Overload:** 50 synthetic jobs; ordering, estimates, refusal at each tier's longest wait.
- **Security:** same 404 for other owners; the app page loads no third-party script (CSP report-only run, then enforced); the sandboxed decoder cannot open a socket or read the token; a privileged pod and a tag-referenced image are rejected; an unsigned tag is not applied.
- **Budgets:** CPU per endpoint under 10 ms at p99; rows and storage requests per job; idle polling under 7,000 requests a day.
- **Retention:** expired audio, uploads and transcripts are gone after purge; an expired transcript is refused before purge runs.

## Spikes to resolve in M0

| Risk | Spike |
|---|---|
| ARM capacity may be unobtainable | Create the instance first. |
| Streaming parts through a free Worker to Oracle multipart (CPU for signing, minimum part size, request count) | Build the upload path first and measure. Fallback: Backblaze B2 adapter. |
| Vault and instance identities on Always Free | Read a secret from the node. Fallback: bootstrap script over SSH. |
| Oracle's memory metric and the idle rule | Record `MemoryUtilization` idle, with and without the worker. |
| whisper.cpp speed on 2 ARM cores | Repeat the tiny.en and base.en timing on the node (x86-64 result: 14× and 7× real time). |
| K3s overhead and pod networking on Oracle's images | Measure; bring up a test pod first. |
| seccomp and Landlock inside a pod | Sandbox a test decoder. |
| Cross-origin gate frame with Turnstile; browser support for non-extractable keys and storage persistence | Test in Chrome, Firefox and Safari. |
| Browser check on `workers.dev` blocking non-browser clients | Confirm worker and Grafana requests pass. |
| Grafana hosted scrape and rule upload on the free plan | Try both. Fallback: scrape from the agent; Grafana-managed rules as code. |
| Lima and K3s on macOS 14 Intel | Bring up the Mac cluster. Fallback: GitHub Codespaces for lab work. |
| Ephemeral D1 databases and Workers in a second account from CI | Create and delete one. |

## Evolution

| Stage | Change |
|---|---|
| Hardening | In-browser compression; transcript signing; egress allow-list proxy; notifications. |
| Accounts | Domain first; passkeys; `owners` grows into users and tenants; plans replace tiers behind `resolveLimits`. Design notes in `docs/adr/`. |
| Capacity | Domain with a rate-limiting rule; a second worker pool; Workers Paid if limits bind. |
| Production | Autoscaled pools, independent audio store, published service levels, restore drills, signed images. |
