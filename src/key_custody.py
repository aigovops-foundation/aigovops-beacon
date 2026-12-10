import os
import tempfile
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


def passphrase() -> bytes:
    secret = os.environ.get("BEACON_KEYSTORE_PASSPHRASE")
    if not secret:
        raise ValueError("BEACON_KEYSTORE_PASSPHRASE is required for Beacon signing keys")
    return secret.encode()


def store_private_key(path: Path, key: Ed25519PrivateKey, secret: bytes) -> None:
    pem = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
        serialization.BestAvailableEncryption(secret),
    )
    fd, pending = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(pem)
            out.flush()
            os.fsync(out.fileno())
        os.replace(pending, path)
    finally:
        Path(pending).unlink(missing_ok=True)


def load_private_key(path: Path, secret: bytes) -> Ed25519PrivateKey:
    pem = path.read_bytes()
    encrypted = pem.startswith(b"-----BEGIN ENCRYPTED PRIVATE KEY-----")
    key = serialization.load_pem_private_key(pem, password=secret if encrypted else None)
    if not isinstance(key, Ed25519PrivateKey):
        raise ValueError("Private key is not Ed25519")
    if not encrypted:
        store_private_key(path, key, secret)
    return key
