# Development

Everything here runs on your own machine. No cloud account is needed or touched.

## Tools

| Tool | Version used | For |
|---|---|---|
| Node.js, pnpm | 26, 12 | control plane, interface, tests |
| Docker | 29 | building, testing and running the worker image (Java and Maven run inside it; no local JDK is needed) |
| Lima, Flux CLI, kubectl | 2.3, 2.10, 1.36 | the Mac cluster |
| k3d | 5.9 | the throwaway test cluster |
| Google Chrome | any | browser tests |

## First run

`make help` lists every command. The short version:

```sh
make install   # dependencies
make dev       # set up local keys and database, build the interface, start the control plane at http://localhost:8787
```

Then start a worker, either way:

```sh
# A: plain container (quickest). First build takes several minutes: it compiles whisper.cpp and downloads the model.
make worker                  # Whisper base.en
make worker MODEL=tiny.en    # another model (must be in the image; see below)
make worker ENGINE=fake      # placeholder engine: returns a fingerprint of the audio, no speech recognition

# B: the Mac cluster (K3s in a Lima VM, deployed by Flux)
make cluster-up              # once: VM, K3s, Flux, namespace, secret
make cluster-promote         # build image, push, pin digest, let Flux roll it out
make cluster-status
```

Open http://localhost:8787 and upload a recording (MP3, M4A, WAV, FLAC, Ogg or WebM; English).
`apps/smoke/samples/jfk.wav` is an 11-second example.

For interface work with hot reload, also run `make dev-web` and use http://localhost:5173.

## The worker

| Setting | Default | Meaning |
|---|---|---|
| `TZ_ENGINE` | `whisper` | `fake` skips speech recognition (used by the browser tests) |
| `TZ_MODEL` | `base.en` | Whisper model; the file `ggml-<model>.bin` must be in the image |
| `TZ_THREADS` | `2` | whisper.cpp threads; set to the number of cores available |
| `TZ_API_URL`, `TZ_TOKEN_FILE`, `TZ_IDENTITY_FILE` | none | control plane address and the two secrets |

- Which models an image contains is a build argument: `docker build --build-arg MODELS="base.en tiny.en" apps/worker`.
  Each model file is checked against `apps/worker/models.sha256`.
- While it runs, the worker serves `http://localhost:8080/q/health` (also `/started`, `/live`, `/ready`)
  and `http://localhost:8080/q/metrics`. Nothing else is served, and nothing about jobs is accepted on that port.
- Stopping it (`Ctrl-C`, `docker stop -t 1500`, a Kubernetes roll-out) lets the job in hand finish first.

## Tests

| Command | What it checks | Needs |
|---|---|---|
| `make typecheck` | types | nothing |
| `make test` | control plane in the real Workers runtime with local D1 (lease protocol, upload, access rules, query plan); client encryption against shared vectors; upload resume | nothing |
| `make test-worker` | worker tests (JUnit) inside its image build: encryption against the shared vectors, the pipeline against a local HTTP server, heartbeats, cancellation, the result spool, health and metrics endpoints | Docker |
| `make smoke` | full path without a browser: a real recording goes in, its words come back | control plane + `make worker` |
| `make smoke-fake` | the same with random bytes and the placeholder engine | control plane + `make worker ENGINE=fake` |
| `make e2e` | full journey in Chrome; no plaintext or link secret reaches the server; no third-party requests | control plane + `make worker ENGINE=fake` |
| `make cluster-test` | deploys the real manifests to a throwaway cluster, transcribes the sample through it, asserts pod security, network policy and RBAC, deletes the cluster | control plane, Docker, k3d |
| `bench/run` | compares speech models on public test sets (downloads about 675 MB once; takes about half an hour) | Docker |

## Working with the Mac cluster

```sh
export KUBECONFIG=$PWD/.dev/kubeconfig
kubectl -n tranzscriber get pods
kubectl -n tranzscriber logs deploy/worker -f
flux -n tranzscriber get all
limactl shell tz                      # a shell on the node
limactl stop tz / limactl start tz    # the cluster and worker come back on their own
scripts/mac-cluster down              # delete the VM and registry
```

How a change reaches the cluster: `promote` builds the image and pushes it to a local
registry, writes its digest into `deploy/k8s/clusters/mac/kustomization.yaml`, packs
`deploy/k8s` as an OCI artifact and pushes that too. Flux, running in the cluster, pulls
the artifact and applies it. Nothing pushes into the cluster; the cluster pulls.

## Where the secrets are

`.dev/` holds the local audio pool key and worker token. `apps/api/.dev.vars` holds the
pool's public key. All are ignored by git. The cluster gets them as a Kubernetes Secret
created by `scripts/mac-cluster up`; they are not in the manifests or the OCI artifact.
