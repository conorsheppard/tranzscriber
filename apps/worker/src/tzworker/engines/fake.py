"""A stand-in engine for the walking skeleton.

It does no speech recognition. Its output is a fingerprint of the decrypted audio, which
proves the whole path end to end: if the SHA-256 shown in the browser matches the file the
user chose, the audio was encrypted, stored, fetched and decrypted intact.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterable


class FakeEngine:
    name = "fake"

    def transcribe(self, audio: Iterable[bytes]) -> str:
        digest = hashlib.sha256()
        size = 0
        for chunk in audio:
            digest.update(chunk)
            size += len(chunk)
        return (
            "This is a placeholder transcript from the fake engine.\n\n"
            f"Audio received: {size} bytes\n"
            f"SHA-256: {digest.hexdigest()}\n"
        )
