# Decision records

Short records of decisions that shape the system, and of every deviation from
[the architecture document](../architecture.md). Each says what was decided, why, and what it costs.

| # | Decision |
|---|---|
| [0001](0001-lease-protocol.md) | Lease protocol: fence with an epoch, count failures separately, accept any finished result |
| [0002](0002-encryption-and-private-links.md) | Client-side encryption; the private link's secret is the transcript key |
| [0003](0003-storage-requests.md) | Store requests are counted in the control plane; whole-object download; 32 MiB parts |
| [0004](0004-local-development-substitutes.md) | Local substitutes: object store simulator, Ubuntu 24.04 VM |
| [0005](0005-flux-oci-source-on-mac.md) | The Mac cluster reconciles from an OCI artifact, not Git |
| [0006](0006-milestone-1-scope.md) | What milestone 1 leaves out |
| [0007](0007-java-worker-whisper-cpp.md) | The worker is Java (Quarkus) and runs whisper.cpp as a child process |
