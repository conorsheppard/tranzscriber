# Tranzscriber

Upload an audio file, have it transcribed, read the transcript. Built to run at zero
ongoing cost, with audio and transcripts encrypted so that the hosting providers hold
only ciphertext.

**Status: milestone 2 in progress.** The whole path works end to end on a local machine and
transcribes English speech with Whisper (`base.en`) through whisper.cpp. Nothing is deployed
to any cloud yet.

## How it fits together

```
Browser ── encrypts audio ──▶ Control plane (Cloudflare Worker + D1 + object store)
                                    ▲  holds ciphertext, the job queue and nothing readable
                                    │  outbound HTTPS only: claim, download, complete
                             Worker (container on Kubernetes)
                                decrypts, transcribes, seals the result to the browser's key
```

- **`apps/api`** control plane: public API, worker protocol, job queue with leases (TypeScript, Hono, D1)
- **`apps/worker`** transcription worker (Java, Quarkus; whisper.cpp and FFmpeg as child processes)
- **`apps/web`** interface (React)
- **`packages/client`** encryption, API client and resumable upload, shared by the interface and the smoke test
- **`apps/smoke`** end-to-end test client
- **`bench/`** speech model benchmark on public test sets
- **`deploy/k8s`** Kubernetes manifests; **`infra/`** VM and node bootstrap; **`scripts/`** tooling
- **`config/limits.ts`** every operational limit, in one file

## Documentation

- [Architecture](docs/architecture.md): the design and its reasoning
- [Development](docs/development.md): run and test everything locally
- [Encryption format](docs/crypto-format.md)
- [Decision records](docs/adr/): decisions and deviations, with their reasons
- [Drills](docs/drills/) and [measurements](docs/measurements/)
