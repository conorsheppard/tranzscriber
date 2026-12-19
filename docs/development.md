# Development

Everything here runs on your own machine. No cloud account is needed or touched.

## Tools

| Tool | Version used | For |
|---|---|---|
| Node.js, pnpm | 26, 12 | control plane, interface, tests |
| Docker | 29 | building and testing the worker image |
| Lima, Flux CLI, kubectl | 2.3, 2.10, 1.36 | the Mac cluster |
| k3d | 5.9 | the throwaway test cluster |
| Google Chrome | any | browser tests |

## First run

```sh
pnpm install
node scripts/dev-setup.mjs            # local keys and token in .dev/ (never committed), local database
pnpm --filter @tranzscriber/web build # the control plane serves the built interface
(cd apps/api && pnpm dev --env dev)   # control plane at http://localhost:8787
```

Then start a worker, either way:

```sh
# A: plain container (quickest)
docker build -t tzworker:dev apps/worker
docker run --rm -v "$PWD/.dev":/secrets:ro \
  -e TZ_API_URL=http://host.docker.internal:8787 \
  -e TZ_TOKEN_FILE=/secrets/worker-token.txt -e TZ_IDENTITY_FILE=/secrets/pool-identity.txt tzworker:dev

# B: the Mac cluster (K3s in a Lima VM, deployed by Flux)
scripts/mac-cluster up       # once: VM, K3s, Flux, namespace, secret
scripts/mac-cluster promote  # build image, push, pin digest, let Flux roll it out
scripts/mac-cluster status
```

Open http://localhost:8787 and upload any file. With the placeholder engine the
"transcript" is the SHA-256 of the audio the worker decrypted; compare with `shasum -a 256 <file>`.

For interface work with hot reload, also run `pnpm --filter @tranzscriber/web dev` and use http://localhost:5173.

## Tests

| Command | What it checks | Needs |
|---|---|---|
| `pnpm -r typecheck` | types | nothing |
| `pnpm -r test` | control plane in the real Workers runtime with local D1 (lease protocol, upload, access rules, query plan); client encryption against shared vectors; upload resume | nothing |
| `docker build --target test apps/worker` | worker tests inside its image | Docker |
| `(cd apps/smoke && node src/smoke.ts http://localhost:8787)` | full path without a browser | control plane + a worker |
| `(cd apps/web && pnpm exec playwright test)` | full journey in Chrome; no plaintext or link secret reaches the server; no third-party requests | control plane + a worker |
| `scripts/ci-cluster-test` | deploys the real manifests to a throwaway cluster, runs the smoke test, asserts pod security, network policy and RBAC, deletes the cluster | control plane, Docker, k3d |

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
