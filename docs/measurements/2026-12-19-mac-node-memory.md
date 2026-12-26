# Node memory with K3s and Flux — 2026-12-19

Lima VM, 2 CPU, 4 GB, Ubuntu 24.04, K3s v1.37.4 (Traefik, ServiceLB and metrics-server
disabled), Flux source and kustomize controllers, one idle worker pod (placeholder engine).
Read with `free -m` and `ps` about ten minutes after start. One reading, not a study.

| | MB |
|---|---|
| Used, whole VM | about 1,190 |
| k3s server process (resident) | 707 |
| containerd | 184 |
| Flux kustomize-controller | 120 |
| Flux source-controller | 90 |
| CoreDNS | 60 |

**What it means for the cloud node (8 GB):** the platform alone is roughly 1.2 GB, about
15% of the node. That is inside the 12–19% estimated in the architecture document, and
below the 20% memory line in Oracle's idle-instance rule, so the worker's resident model
is what keeps the node above that line. To be re-measured on ARM, on Oracle's image, with
a real engine loaded (milestone 2).
