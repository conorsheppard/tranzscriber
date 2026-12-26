# 0007 — The worker is Java (Quarkus) and runs whisper.cpp as a child process

**Status:** accepted, 2026-12-26. Replaces the Python worker of milestone 1 at the owner's request.

## Decision

- The worker is a Quarkus 4 application on Java 25, in JVM mode.
- Speech recognition is whisper.cpp (v1.9.6), started as a child process for each job, with
  `ffprobe` and `ffmpeg` in front of it.
- The default model is Whisper `base.en`. The model is a setting (`TZ_MODEL`).
- Nothing outside the worker changed: protocol, lease rules, encryption format, manifests'
  security posture and the delivery pipeline are as before.

## How the worker reaches whisper.cpp

| Option | For | Against |
|---|---|---|
| **Child process per job (chosen)** | A crash or leak in C/C++ code that parses untrusted audio cannot take down the JVM, which holds the lease and sends the heartbeat. The child gets an empty environment and can later be sandboxed. A pinned upstream release with no binding layer in between. Works unchanged if the worker is compiled natively. | The model is loaded for every job (well under a second; a job takes minutes). Progress is read from the child's error output. |
| Java bindings (JNI/JNA) | Model stays loaded. | The published bindings lag upstream by a year or more. A native crash kills the worker mid-lease. Audio parsing would share memory with the pool key and token. |
| Sidecar container running `whisper-server` | Model stays loaded; container-level isolation. | Upstream describes it as an example, not a hardened server. No progress, no way to cancel a running job, hour-long HTTP requests, two containers to version. Kept as an exercise for the multi-node lab. |

## What it costs

- **Accuracy.** `base.en` is a small model. It is clearly less accurate than large models on
  accents, noise and overlapping voices. See the benchmark in `docs/measurements/`.
- **Decrypted audio is written to a file.** The earlier design kept audio in pipes. FFmpeg
  cannot decode some files from a pipe (MP4 and M4A recordings that keep their index at the
  end, which phones commonly produce), so the worker writes the decrypted upload to a
  **memory-backed** volume, never the node's disk, and deletes it as soon as it is decoded.
  It counts against the pod's memory limit.
- **Image size.** About 1.5 GB: a Java runtime, FFmpeg with its libraries, and the model.
  A slimmer FFmpeg build is the obvious reduction and has not been done.
- **Memory profile and Oracle's idle rule.** Memory is used only while a job runs, and then
  a lot of it: about 1 GB in whisper.cpp for a 65-minute recording, so the pod's limit is 2 GiB.
  An idle 8 GB node would sit under Oracle's 20% memory line, so the node will be sized to
  the workload instead (4 to 6 GB, decided from measurement in milestone 4).
- **A second language in the repository** (TypeScript and Java). The encryption format is the
  shared surface; one vector file is read by both test suites, so they cannot drift apart silently.

## Details worth knowing

- **Do not pass `-nt` to whisper.cpp.** It looks like a display option and silently drops
  parts of longer recordings. The benchmark found this; see `docs/measurements/2026-12-26-model-benchmark.md`.
- **Voice detection is on.** Without it Whisper invents text for audio that has no speech
  (measured: silence gave "you", noise gave "(machine whirring)"). With whisper.cpp's
  built-in Silero detector both give nothing, and the job fails with the reason `no_speech`.
- **Formats are allow-listed** by container name from `ffprobe` before anything is decoded.
- **The age library** is `jagged` 1.0.0 (Apache-2.0, one maintainer). AES-GCM and HTTP come
  from the JDK. If `jagged` were abandoned, the fallback is the reference `age` program as
  another child process; the vector tests would tell us whether a replacement is compatible.
- **Graceful shutdown** relies on Quarkus delivering its shutdown event and waiting for the
  observer: the worker's loop stops claiming, the job in hand finishes and is submitted.
  Tested by stopping the container six seconds into a five-minute recording; the transcript
  was delivered 44 seconds later and the process then exited.
- **Liveness and readiness are different questions.** Liveness is "does the loop exist"
  (a restart fixes it). Readiness is "is the control plane answering" (a restart does not).

## Not done yet

- The **sandbox launcher** (seccomp and Landlock around the child processes). Until it
  exists the children are limited by an empty environment, the pod's restricted security
  context, a read-only root filesystem, the network policy and the attempt deadline.
  They can still read the pool key and token files, which the sandbox is meant to prevent.
- Native compilation (GraalVM). The `native` Maven profile is in place and untested.
- Image builds for ARM. The Dockerfile has nothing architecture-specific; it has only been
  built and run on x86-64.
