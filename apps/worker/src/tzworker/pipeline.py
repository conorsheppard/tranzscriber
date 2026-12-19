"""Process one claimed job: fetch, decrypt, transcribe, seal, submit."""

from __future__ import annotations

import time

import httpx
import pyrage

from .client import ControlPlane, Job, LeaseLost, SourceLost
from .crypto import DecryptionError, decrypt_parts, seal_transcript, unwrap_content_key
from .engines import Engine, InputError
from .log import log


def process(job: Job, cp: ControlPlane, engine: Engine, identities: list[pyrage.x25519.Identity]) -> str:
    """Run one job and report its outcome to the control plane. Returns the outcome for logging and tests.

    Each kind of failure is reported as the class the control plane should act on:
    `input` is the file's fault and is not retried; `infrastructure` is retried without
    counting against the job; anything unexpected is `worker` and counts.
    """
    started = time.monotonic()
    try:
        key = unwrap_content_key(job.key_envelope, identities)
        with cp.audio(job) as chunks:
            plaintext = decrypt_parts(
                chunks, key=key, job_id=job.id, source_bytes=job.source_bytes,
                part_bytes=job.part_bytes, part_count=job.part_count,
            )
            text = engine.transcribe(plaintext)
        sealed = seal_transcript(text, job.transcript_recipient)
        outcome = cp.complete(job, sealed)
    except (LeaseLost, SourceLost) as exc:
        outcome = type(exc).__name__
    except DecryptionError as exc:
        # The upload cannot be decrypted, so no retry will help. Says which check failed, never content.
        cp.fail(job, "input", "undecryptable")
        outcome = f"input:undecryptable ({exc})"
    except InputError as exc:
        cp.fail(job, "input", exc.code)
        outcome = f"input:{exc.code}"
    except httpx.HTTPError as exc:
        _try_fail(cp, job, "infrastructure", "control_plane")
        outcome = f"infrastructure:{type(exc).__name__}"
    except Exception as exc:  # noqa: BLE001 - last resort; the job must not be left to time out silently
        _try_fail(cp, job, "worker", "exception")
        outcome = f"worker:{type(exc).__name__}"
    log("job_finished", job=job.id, epoch=job.epoch, outcome=outcome, seconds=round(time.monotonic() - started, 2))
    return outcome


def _try_fail(cp: ControlPlane, job: Job, failure_class: str, code: str) -> None:
    try:
        cp.fail(job, failure_class, code)
    except httpx.HTTPError:
        pass  # unreachable control plane: the lease will lapse and the job will be retried
