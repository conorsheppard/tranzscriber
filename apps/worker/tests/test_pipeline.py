from __future__ import annotations

import base64
import hashlib
import json

import httpx
import pyrage
from conftest import encrypt_parts

from tzworker.client import ControlPlane
from tzworker.engines import InputError
from tzworker.engines.fake import FakeEngine
from tzworker.pipeline import process

KEY = bytes(range(32))
AUDIO = b"not really audio " * 300


class FakeControlPlane:
    """An in-memory control plane speaking the worker protocol, for one job."""

    def __init__(self, pool: pyrage.x25519.Identity, browser: pyrage.x25519.Identity, *, part_bytes: int = 2000) -> None:
        self.stored, count = encrypt_parts(AUDIO, key=KEY, job_id="job-1", part_bytes=part_bytes)
        self.job = {
            "id": "job-1", "epoch": 1, "source_bytes": len(AUDIO), "part_count": count, "part_bytes": part_bytes,
            "key_envelope": base64.b64encode(pyrage.encrypt(KEY, [pool.to_public()])).decode(),
            "transcript_recipient": str(browser.to_public()),
        }
        self.calls: list[tuple[str, object]] = []
        self.audio_status = 200
        self.completed: bytes | None = None

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["Authorization"] == "Bearer token"
        path = request.url.path.removeprefix("/internal/v1")
        if path == "/claim":
            self.calls.append(("claim", json.loads(request.content)))
            return httpx.Response(200, json={"job": self.job, "heartbeat_s": 30})
        if path.endswith("/audio"):
            self.calls.append(("audio", request.url.params["epoch"]))
            return httpx.Response(self.audio_status, content=self.stored if self.audio_status == 200 else b"{}")
        if path.endswith("/complete"):
            self.completed = request.content
            self.calls.append(("complete", len(request.content)))
            return httpx.Response(200, json={"result": "stored"})
        if path.endswith("/fail"):
            self.calls.append(("fail", json.loads(request.content)))
            return httpx.Response(200, json={"applied": True})
        raise AssertionError(f"unexpected call {path}")


def setup():
    pool, browser = pyrage.x25519.Identity.generate(), pyrage.x25519.Identity.generate()
    fake = FakeControlPlane(pool, browser)
    cp = ControlPlane("http://cp.test", "token", "pod-a", "fake-1", transport=httpx.MockTransport(fake.handler))
    return pool, browser, fake, cp


def test_job_runs_end_to_end_and_only_the_browser_can_read_the_result():
    pool, browser, fake, cp = setup()
    job = cp.claim("x86_64")
    assert fake.calls[0] == ("claim", {"instance_id": "pod-a", "pipeline_version": "fake-1", "arch": "x86_64"})

    assert process(job, cp, FakeEngine(), [pool]) == "stored"

    text = pyrage.decrypt(fake.completed, [browser]).decode()
    assert hashlib.sha256(AUDIO).hexdigest() in text  # the engine saw exactly the original bytes
    assert f"{len(AUDIO)} bytes" in text
    assert [c[0] for c in fake.calls] == ["claim", "audio", "complete"]


def test_tampered_audio_is_reported_as_an_input_failure():
    pool, _, fake, cp = setup()
    fake.stored = fake.stored[:100] + bytes([fake.stored[100] ^ 1]) + fake.stored[101:]
    outcome = process(cp.claim("x"), cp, FakeEngine(), [pool])
    assert outcome.startswith("input:undecryptable")
    assert fake.calls[-1] == ("fail", {"epoch": 1, "class": "input", "code": "undecryptable"})
    assert fake.completed is None


def test_wrong_pool_key_is_an_input_failure():
    _, _, fake, cp = setup()
    process(cp.claim("x"), cp, FakeEngine(), [pyrage.x25519.Identity.generate()])
    assert fake.calls[-1][1]["code"] == "undecryptable"


def test_engine_input_error_carries_its_code():
    pool, _, fake, cp = setup()

    class NoSpeech:
        name = "t"

        def transcribe(self, audio):
            for _ in audio:
                pass
            raise InputError("no_speech")

    assert process(cp.claim("x"), cp, NoSpeech(), [pool]) == "input:no_speech"
    assert fake.calls[-1] == ("fail", {"epoch": 1, "class": "input", "code": "no_speech"})


def test_engine_crash_is_a_worker_failure():
    pool, _, fake, cp = setup()

    class Broken:
        name = "t"

        def transcribe(self, audio):
            raise RuntimeError("boom")

    assert process(cp.claim("x"), cp, Broken(), [pool]) == "worker:RuntimeError"
    assert fake.calls[-1] == ("fail", {"epoch": 1, "class": "worker", "code": "exception"})


def test_lost_lease_and_lost_source_are_not_reported_as_failures():
    for status, name in ((409, "LeaseLost"), (404, "SourceLost")):
        pool, _, fake, cp = setup()
        fake.audio_status = status
        assert process(cp.claim("x"), cp, FakeEngine(), [pool]) == name
        assert [c[0] for c in fake.calls] == ["claim", "audio"]


def test_server_error_on_download_is_an_infrastructure_failure():
    pool, _, fake, cp = setup()
    fake.audio_status = 503
    assert process(cp.claim("x"), cp, FakeEngine(), [pool]).startswith("infrastructure:")
    assert fake.calls[-1] == ("fail", {"epoch": 1, "class": "infrastructure", "code": "control_plane"})


def test_logs_never_contain_content(capsys):
    pool, browser, fake, cp = setup()
    process(cp.claim("x"), cp, FakeEngine(), [pool])
    out = capsys.readouterr().out
    assert "job_finished" in out
    assert hashlib.sha256(AUDIO).hexdigest() not in out and "placeholder" not in out
