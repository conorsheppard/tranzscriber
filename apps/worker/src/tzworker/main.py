"""Worker entry point: poll for a job, process it, repeat."""

from __future__ import annotations

import os
import platform
import secrets
import signal
import threading
from pathlib import Path

import httpx
import pyrage

from . import PIPELINE_VERSION
from .client import ControlPlane
from .engines import load
from .log import log
from .pipeline import process

IDLE_POLL_MIN_S = 5.0
IDLE_POLL_MAX_S = 30.0
READY_FILE = Path(os.environ.get("TZ_READY_FILE", "/tmp/tzworker-ready"))


def load_identities(path: str) -> list[pyrage.x25519.Identity]:
    """Read the audio pool's private keys: one age identity per line, `#` comments allowed."""
    lines = [ln.strip() for ln in Path(path).read_text().splitlines()]
    identities = [pyrage.x25519.Identity.from_str(ln) for ln in lines if ln and not ln.startswith("#")]
    if not identities:
        raise SystemExit(f"no identities in {path}")
    return identities


def main() -> None:
    base_url = os.environ["TZ_API_URL"]
    token = Path(os.environ["TZ_TOKEN_FILE"]).read_text().strip()
    identities = load_identities(os.environ["TZ_IDENTITY_FILE"])
    engine = load(os.environ.get("TZ_ENGINE", "fake"))

    # A fresh id per process. The token identifies the pool; this identifies the lease
    # holder, so a replacement pod can never be mistaken for the one it replaces.
    instance_id = f"{platform.node()}-{secrets.token_hex(4)}"
    cp = ControlPlane(base_url, token, instance_id, PIPELINE_VERSION)

    stop = threading.Event()

    def on_signal(signum: int, _frame: object) -> None:
        # Finish the job in hand, then exit. Kubernetes sends SIGTERM on every roll-out.
        log("shutdown_requested", signal=signal.Signals(signum).name)
        stop.set()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    log("worker_started", instance=instance_id, engine=engine.name, pipeline=PIPELINE_VERSION, arch=platform.machine())
    delay = IDLE_POLL_MIN_S
    while not stop.is_set():
        try:
            job = cp.claim(platform.machine())
            READY_FILE.touch()  # the control plane answered: the readiness probe may pass
        except httpx.HTTPError as exc:
            log("claim_failed", error=type(exc).__name__)
            job = None
        if job is None:
            stop.wait(delay)
            delay = min(delay * 1.5, IDLE_POLL_MAX_S)
            continue
        log("job_claimed", job=job.id, epoch=job.epoch, bytes=job.source_bytes)
        process(job, cp, engine, identities)
        delay = IDLE_POLL_MIN_S  # there may be more work: ask again soon

    cp.close()
    log("worker_stopped", instance=instance_id)


if __name__ == "__main__":
    main()
