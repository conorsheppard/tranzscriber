# Drills on the Mac cluster — 2026-12-19

Cluster: K3s v1.37.4 in a Lima VM (2 CPU, 4 GB, Ubuntu 24.04), Flux 2.10, worker with the
placeholder engine. Control plane: `wrangler dev` on the Mac.

| Drill | What was done | Result |
|---|---|---|
| Node outage with work queued | `limactl stop tz`; submitted a job while the node was down; `limactl start tz`; no other action | VM up in 21 s; worker ready 26 s and the job finished 27 s after the start command. The job waited as `queued` and was not lost. |
| Drift correction | Deleted the `default-deny` NetworkPolicy by hand; asked Flux to reconcile | Policy recreated within 2 s. (Unprompted, Flux would restore it at its next 10-minute interval.) |
| Pod deletion | Deleted the idle worker pod | Pod exited within 1 s of SIGTERM; the Deployment started a replacement, which became ready. |
| Network policy | From inside the worker pod, opened TCP connections | Control plane port: open. Host registry port, a public address, the Kubernetes API: all refused. |
| Pod security | Tried to start a default `busybox` pod in the namespace | Refused by the API server (`violates PodSecurity "restricted"`). |
| Reconciler rights | `kubectl auth can-i` as Flux's service account | Can create Deployments in `tranzscriber`; cannot in `kube-system`; cannot create Namespaces. |

## What these did not test

- A node outage **during** a job: the placeholder engine finishes in under a second, so
  there is no window. Lease takeover is covered by the control plane's tests only.
- Graceful shutdown with a job in hand, for the same reason.
- "Service state" during the outage still read `open` 20 s in, because a worker counts as
  online for 90 s after its last poll. Correct by design, but worth seeing once.
