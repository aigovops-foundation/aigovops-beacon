from pathlib import Path

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from src import audit_log, beacon_verify, key_custody


def test_existing_plaintext_key_is_migrated_without_rekeying(tmp_path):
    path = tmp_path / "legacy.pem"
    key = Ed25519PrivateKey.generate()
    path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                      serialization.NoEncryption()))
    secret = key_custody.passphrase()
    migrated = key_custody.load_private_key(path, secret)
    assert migrated.public_key().public_bytes_raw() == key.public_key().public_bytes_raw()
    assert path.read_bytes().startswith(b"-----BEGIN ENCRYPTED PRIVATE KEY-----")
    assert path.stat().st_mode & 0o777 == 0o600
    with pytest.raises(ValueError):
        key_custody.load_private_key(path, b"wrong-fixture-passphrase")


def test_foundation_rotation_preserves_trust_root_and_verifies_new_entries(tmp_path, monkeypatch):
    for name, value in {
        "AUDIT_DIR": tmp_path,
        "KEYS_DIR": tmp_path,
        "PRIVATE_KEY_PATH": tmp_path / "private-key.pem",
        "PUBLIC_KEY_PATH": tmp_path / "public-key.pem",
        "LOG_PATH": tmp_path / "audit.jsonl",
    }.items():
        monkeypatch.setattr(audit_log, name, value)
    audit_log.init_keys()
    root = audit_log.PUBLIC_KEY_PATH.read_bytes()
    fields = dict(action="test", user="fixture", user_email="", prompt="", result="")
    before = audit_log.append_entry(**fields)
    new = audit_log.init_keys(force=True)
    after = audit_log.append_entry(**fields)
    assert after["key_fingerprint"] != before["key_fingerprint"]
    assert Path(new["private_key"]).read_bytes().startswith(b"-----BEGIN ENCRYPTED PRIVATE KEY-----")
    assert audit_log.PUBLIC_KEY_PATH.read_bytes() == root
    records = audit_log.read_log()
    assert records[1]["action"] == "key.rotated"
    assert records[1]["key_fingerprint"] == before["key_fingerprint"]
    assert audit_log.verify()["ok"]
    records[1]["result"] = "tampered"
    result = beacon_verify._verify_foundation(records, public_key_path=audit_log.PUBLIC_KEY_PATH)
    assert not result["ok"]
