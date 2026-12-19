"""HTTP client for the control plane's worker protocol (/internal/v1)."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass

import httpx


@dataclass(frozen=True)
class Job:
    id: str
    epoch: int
    source_bytes: int
    part_count: int
    part_bytes: int
    key_envelope: str
    transcript_recipient: str


class LeaseLost(Exception):
    """Another worker holds the job now, or the job no longer exists."""


class SourceLost(Exception):
    """The job's audio is gone; the control plane has already failed the job."""


class ControlPlane:
    def __init__(self, base_url: str, token: str, instance_id: str, pipeline_version: str, *, transport: httpx.BaseTransport | None = None) -> None:
        self._instance_id = instance_id
        self._pipeline_version = pipeline_version
        self._http = httpx.Client(
            base_url=base_url.rstrip("/") + "/internal/v1",
            headers={"Authorization": f"Bearer {token}"},
            # No overall deadline: a download may take minutes. Stalls are caught by the read timeout.
            timeout=httpx.Timeout(connect=10, read=60, write=60, pool=10),
            transport=transport,
        )

    def close(self) -> None:
        self._http.close()

    def claim(self, arch: str) -> Job | None:
        res = self._http.post("/claim", json={"instance_id": self._instance_id, "pipeline_version": self._pipeline_version, "arch": arch})
        if res.status_code == 204:
            return None
        res.raise_for_status()
        j = res.json()["job"]
        return Job(
            id=j["id"], epoch=j["epoch"], source_bytes=j["source_bytes"], part_count=j["part_count"],
            part_bytes=j["part_bytes"], key_envelope=j["key_envelope"], transcript_recipient=j["transcript_recipient"],
        )

    @contextmanager
    def audio(self, job: Job) -> Iterator[Iterator[bytes]]:
        """Stream the job's encrypted audio. Nothing is written to disk."""
        with self._http.stream("GET", f"/jobs/{job.id}/audio", params={"epoch": job.epoch}) as res:
            if res.status_code == 409:
                raise LeaseLost(job.id)
            if res.status_code == 404:
                raise SourceLost(job.id)
            res.raise_for_status()
            yield res.iter_bytes(chunk_size=1024 * 1024)

    def heartbeat(self, job: Job, progress: float | None = None) -> str:
        res = self._http.post(f"/jobs/{job.id}/heartbeat", json={"epoch": job.epoch, "progress": progress})
        res.raise_for_status()
        return res.json()["state"]

    def complete(self, job: Job, sealed_transcript: bytes) -> str:
        """Submit the result. Returns 'stored', 'duplicate' or 'gone'; all three mean 'do not retry'."""
        res = self._http.post(
            f"/jobs/{job.id}/complete",
            content=sealed_transcript,
            headers={"Content-Type": "application/octet-stream", "X-Pipeline-Version": self._pipeline_version},
        )
        if res.status_code == 410:
            return "gone"
        res.raise_for_status()
        return res.json()["result"]

    def fail(self, job: Job, failure_class: str, code: str) -> None:
        res = self._http.post(f"/jobs/{job.id}/fail", json={"epoch": job.epoch, "class": failure_class, "code": code})
        if res.status_code != 409:  # 409: we lost the lease, so it is not ours to fail
            res.raise_for_status()

    def release(self, job: Job) -> None:
        res = self._http.post(f"/jobs/{job.id}/release", json={"epoch": job.epoch})
        if res.status_code != 409:
            res.raise_for_status()
