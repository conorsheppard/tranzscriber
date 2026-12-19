from __future__ import annotations

import base64
import json
from pathlib import Path

import pyrage
import pytest
from conftest import encrypt_parts

from tzworker.crypto import DecryptionError, decrypt_parts, seal_transcript, unwrap_content_key

KEY = bytes(range(32))
PLAIN = bytes(i % 251 for i in range(2500))  # 3 parts of 1000: 1000, 1000, 500


def decrypt(stored: bytes, *, job_id: str = "job-1", count: int = 3, source_bytes: int = len(PLAIN), chunk: int = 333) -> bytes:
    pieces = [stored[i : i + chunk] for i in range(0, len(stored), chunk)]
    return b"".join(decrypt_parts(pieces, key=KEY, job_id=job_id, source_bytes=source_bytes, part_bytes=1000, part_count=count))


def test_round_trip_whatever_the_network_chunking():
    stored, count = encrypt_parts(PLAIN, key=KEY, job_id="job-1", part_bytes=1000)
    assert count == 3 and len(stored) == 2500 + 3 * 16
    for chunk in (1, 7, 1016, 5000):
        assert decrypt(stored, chunk=chunk) == PLAIN


def test_single_part_and_exact_multiple():
    stored, count = encrypt_parts(PLAIN[:1000], key=KEY, job_id="job-1", part_bytes=1000)
    assert count == 1
    assert decrypt(stored, count=1, source_bytes=1000) == PLAIN[:1000]


def test_a_flipped_bit_is_rejected():
    stored, _ = encrypt_parts(PLAIN, key=KEY, job_id="job-1", part_bytes=1000)
    tampered = bytearray(stored)
    tampered[1500] ^= 1
    with pytest.raises(DecryptionError, match="part 2"):
        decrypt(bytes(tampered))


def test_reordered_parts_are_rejected():
    stored, _ = encrypt_parts(PLAIN, key=KEY, job_id="job-1", part_bytes=1000)
    swapped = stored[1016:2032] + stored[:1016] + stored[2032:]
    with pytest.raises(DecryptionError, match="part 1"):
        decrypt(swapped)


def test_a_part_from_another_job_is_rejected():
    stored, _ = encrypt_parts(PLAIN, key=KEY, job_id="job-2", part_bytes=1000)
    with pytest.raises(DecryptionError):
        decrypt(stored, job_id="job-1")


def test_a_dropped_last_part_is_rejected():
    stored, _ = encrypt_parts(PLAIN, key=KEY, job_id="job-1", part_bytes=1000)
    two_parts = stored[:2032]
    # Whether the job row still says 3 parts or was changed to say 2, it fails.
    with pytest.raises(DecryptionError, match="truncated"):
        decrypt(two_parts)
    with pytest.raises(DecryptionError):
        decrypt(two_parts, count=2, source_bytes=2000)


def test_trailing_bytes_are_rejected():
    stored, _ = encrypt_parts(PLAIN, key=KEY, job_id="job-1", part_bytes=1000)
    with pytest.raises(DecryptionError, match="trailing"):
        decrypt(stored + b"x")


def test_no_plaintext_of_a_bad_part_is_released():
    stored, _ = encrypt_parts(PLAIN, key=KEY, job_id="job-1", part_bytes=1000)
    tampered = bytearray(stored)
    tampered[-1] ^= 1  # last part's tag
    got = []
    with pytest.raises(DecryptionError):
        for part in decrypt_parts([bytes(tampered)], key=KEY, job_id="job-1", source_bytes=2500, part_bytes=1000, part_count=3):
            got.append(part)
    assert b"".join(got) == PLAIN[:2000]  # only the authenticated parts


def test_key_envelope_and_transcript_sealing():
    pool, other = pyrage.x25519.Identity.generate(), pyrage.x25519.Identity.generate()
    envelope = base64.urlsafe_b64encode(pyrage.encrypt(KEY, [pool.to_public()])).decode().rstrip("=")
    assert unwrap_content_key(envelope, [other, pool]) == KEY  # any key in the pool works (rotation)
    with pytest.raises(DecryptionError):
        unwrap_content_key(envelope, [other])

    browser = pyrage.x25519.Identity.generate()
    sealed = seal_transcript("héllo", str(browser.to_public()))
    assert pyrage.decrypt(sealed, [browser]).decode() == "héllo"
    assert b"h\xc3\xa9llo" not in sealed


def test_shared_vectors():
    """The browser's tests read the same file: both sides must agree on the format."""
    v = json.loads((Path(__file__).parent / "vectors.json").read_text())
    stored = bytes.fromhex(v["stored_hex"])
    out = b"".join(
        decrypt_parts([stored], key=bytes.fromhex(v["key_hex"]), job_id=v["job_id"], source_bytes=v["source_bytes"],
                      part_bytes=v["part_bytes"], part_count=v["part_count"])
    )
    assert out.hex() == v["plaintext_hex"]
    identity = pyrage.x25519.Identity.from_str(v["age_identity"])
    assert str(identity.to_public()) == v["age_recipient"]
    assert pyrage.decrypt(base64.b64decode(v["age_sealed_b64"]), [identity]).decode() == v["age_plaintext"]
