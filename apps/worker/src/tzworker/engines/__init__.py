"""Speech engines. An engine turns a stream of audio bytes into text."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Protocol


class Engine(Protocol):
    name: str

    def transcribe(self, audio: Iterable[bytes]) -> str:
        """Consume the audio and return the transcript as plain text."""
        ...


class InputError(Exception):
    """The audio itself cannot be transcribed (unsupported format, no speech, too long)."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def load(name: str) -> Engine:
    if name == "fake":
        from .fake import FakeEngine

        return FakeEngine()
    raise ValueError(f"unknown engine: {name}")
