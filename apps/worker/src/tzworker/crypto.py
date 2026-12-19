"""Audio decryption and transcript sealing. The format is specified in docs/crypto-format.md."""

from __future__ import annotations

import base64
from collections.abc import Iterable, Iterator

import pyrage
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

TAG_BYTES = 16


class DecryptionError(Exception):
    """The upload is not what the browser encrypted: tampered, truncated, reordered or wrongly keyed."""


def unwrap_content_key(envelope_b64: str, identities: list[pyrage.x25519.Identity]) -> bytes:
    """Recover the job's content key from its age envelope using the audio pool's private keys."""
    try:
        key = pyrage.decrypt(_b64decode(envelope_b64), identities)
    except Exception as exc:  # pyrage raises its own error types
        raise DecryptionError("key envelope cannot be opened with this pool's keys") from exc
    if len(key) != 32:
        raise DecryptionError("content key has the wrong length")
    return key


def decrypt_parts(
    chunks: Iterable[bytes], *, key: bytes, job_id: str, source_bytes: int, part_bytes: int, part_count: int
) -> Iterator[bytes]:
    """Yield the plaintext of each part, in order.

    `chunks` is the stored object as it arrives from the network, in pieces of any size.
    Every part is authenticated before any of its plaintext is yielded, and the total
    must match exactly, so a consumer never acts on unauthenticated or truncated audio
    without this raising.
    """
    aead = AESGCM(key)
    buffer = bytearray()
    part = 1

    def expected_len(n: int) -> int:
        plain = part_bytes if n < part_count else source_bytes - part_bytes * (part_count - 1)
        return plain + TAG_BYTES

    def open_part(n: int, sealed: bytes) -> bytes:
        try:
            return aead.decrypt(_nonce(n), sealed, _aad(job_id, n, part_count))
        except InvalidTag as exc:
            raise DecryptionError(f"part {n} failed authentication") from exc

    for chunk in chunks:
        buffer += chunk
        while part <= part_count and len(buffer) >= expected_len(part):
            size = expected_len(part)
            sealed, buffer = bytes(buffer[:size]), buffer[size:]
            yield open_part(part, sealed)
            part += 1

    if part <= part_count:
        raise DecryptionError(f"upload is truncated: part {part} of {part_count} is incomplete")
    if buffer:
        raise DecryptionError("upload has trailing bytes")


def seal_transcript(text: str, recipient: str) -> bytes:
    """Encrypt the transcript so that only the uploader's browser can read it."""
    return pyrage.encrypt(text.encode("utf-8"), [pyrage.x25519.Recipient.from_str(recipient)])


def _nonce(part_number: int) -> bytes:
    return b"\x00" * 8 + part_number.to_bytes(4, "big")


def _aad(job_id: str, part_number: int, part_count: int) -> bytes:
    return f"tz1|{job_id}|{part_number}|{part_count}".encode()


def _b64decode(value: str) -> bytes:
    value = value.replace("-", "+").replace("_", "/")
    return base64.b64decode(value + "=" * (-len(value) % 4))
