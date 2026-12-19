from __future__ import annotations

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def encrypt_parts(plaintext: bytes, *, key: bytes, job_id: str, part_bytes: int) -> tuple[bytes, int]:
    """Reference encryptor: what the browser does. Returns (stored object, part count)."""
    count = max(1, -(-len(plaintext) // part_bytes))
    out = b""
    for n in range(1, count + 1):
        chunk = plaintext[(n - 1) * part_bytes : n * part_bytes]
        nonce = b"\x00" * 8 + n.to_bytes(4, "big")
        out += AESGCM(key).encrypt(nonce, chunk, f"tz1|{job_id}|{n}|{count}".encode())
    return out, count
