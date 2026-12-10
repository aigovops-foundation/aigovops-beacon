"""
AiGovOps Foundation cryptokey-receipted audit logger.

Every meaningful action on this repo appends a signed JSON line to
audit/audit-log.jsonl. Each entry includes:
  - seq                : monotonic counter starting at 1
  - timestamp_utc      : ISO 8601 UTC
  - user, user_email   : human operator
  - model, platform    : AI assistant identity (if applicable)
  - thread_id          : conversational session id (if applicable)
  - action             : short verb like "build_lab_100"
  - prompt             : verbatim user request or summary
  - result             : short outcome
  - assets             : list of files touched
  - git_sha            : git commit SHA the entry refers to (if any)
  - prev_entry_sha256  : "GENESIS" for entry 1, else previous entry_sha256
  - entry_sha256       : SHA-256 over canonical JSON of the entry,
                         excluding entry_sha256 / signature_ed25519 / key_fingerprint
  - signature_ed25519  : Ed25519 signature over the canonical bytes (base64-url-no-pad)
  - key_fingerprint    : first 16 bytes of SHA-256(public_key_der) as base64-url-no-pad

Layout:
  audit/keys/public-key.pem    committed
  audit/keys/private-key.pem   gitignored
  audit/audit-log.jsonl        committed

Verify the chain without any non-stdlib deps other than `cryptography`:
  python -m src.audit_log verify

This file is the canonical Foundation pattern. Reuse across Foundation repos.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from src import beacon_verify, key_custody

try:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import (
        Ed25519PrivateKey,
        Ed25519PublicKey,
    )
except ImportError:  # pragma: no cover
    print(
        "ERROR: `cryptography` is required. Install with: pip install cryptography",
        file=sys.stderr,
    )
    sys.exit(2)


# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parent.parent
AUDIT_DIR = REPO_ROOT / "audit"
KEYS_DIR = AUDIT_DIR / "keys"
PRIVATE_KEY_PATH = KEYS_DIR / "private-key.pem"
PUBLIC_KEY_PATH = KEYS_DIR / "public-key.pem"
LOG_PATH = AUDIT_DIR / "audit-log.jsonl"

# Fields excluded from the canonical hash. Their values are produced AFTER
# the hash, so they must not be inputs to it.
HASH_EXCLUDED_FIELDS = {"entry_sha256", "signature_ed25519", "key_fingerprint"}

GENESIS = "GENESIS"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def b64u(data: bytes) -> str:
    """URL-safe base64 with no padding (RFC 4648 section 5)."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def canonical_json(obj: Any) -> bytes:
    """Deterministic JSON serialization: sorted keys, no whitespace, UTF-8."""
    return json.dumps(
        obj,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")


def now_iso_utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def git_sha_for(path: Path | None = None) -> str | None:
    """Return the current git HEAD SHA, or None if not a git repo."""
    try:
        cmd = ["git", "-C", str(REPO_ROOT), "rev-parse", "HEAD"]
        out = subprocess.check_output(cmd, stderr=subprocess.DEVNULL).decode().strip()
        return out or None
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Keys
# ---------------------------------------------------------------------------


def init_keys(force: bool = False) -> dict:
    """Generate a new Ed25519 keypair and write PEM files."""
    KEYS_DIR.mkdir(parents=True, exist_ok=True)

    if PRIVATE_KEY_PATH.exists() and not force:
        raise SystemExit(
            f"Refusing to overwrite existing key at {PRIVATE_KEY_PATH}. "
            "Pass --force to record a signed rotation."
        )

    secret = key_custody.passphrase()
    priv = Ed25519PrivateKey.generate()
    pub = priv.public_key()

    pub_pem = pub.public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )

    fp = fingerprint_of(pub)
    private_path = PRIVATE_KEY_PATH
    if PRIVATE_KEY_PATH.exists():
        existing = read_log()
        old_key = load_private_key(existing)
        private_path = _rotated_key_path(pub)
        key_custody.store_private_key(private_path, priv, secret)
        raw = pub.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        _append_entry(existing, old_key, action="key.rotated", user="audit-log",
                      user_email="", prompt="Rotate Foundation log key", result=b64u(raw))
    else:
        if LOG_PATH.exists() and LOG_PATH.stat().st_size:
            raise ValueError("Cannot initialize over an existing Foundation log without its enrolled key")
        key_custody.store_private_key(private_path, priv, secret)
        PUBLIC_KEY_PATH.write_bytes(pub_pem)

    return {
        "private_key": str(private_path),
        "public_key": str(PUBLIC_KEY_PATH),
        "fingerprint": fp,
    }


def _rotated_key_path(pub: Ed25519PublicKey) -> Path:
    return KEYS_DIR / f"private-key-{fingerprint_of(pub)}.pem"


def load_private_key(entries: list[dict] | None = None) -> Ed25519PrivateKey:
    if not PRIVATE_KEY_PATH.exists():
        raise SystemExit(
            f"Private key not found at {PRIVATE_KEY_PATH}. "
            "Run: python -m src.audit_log init-keys"
        )
    entries = read_log() if entries is None else entries
    pub = load_public_key()
    path = PRIVATE_KEY_PATH
    if any(entry.get("action") == "key.rotated" for entry in entries):
        report = beacon_verify._verify_foundation(entries, public_key_path=PUBLIC_KEY_PATH)
        if not report["ok"]:
            raise ValueError("Cannot sign after an invalid Foundation audit-log rotation")
        pub = Ed25519PublicKey.from_public_bytes(bytes.fromhex(report["active_public_key_hex"]))
        path = _rotated_key_path(pub)
    key = key_custody.load_private_key(path, key_custody.passphrase())
    if fingerprint_of(key.public_key()) != fingerprint_of(pub):
        raise ValueError("Foundation audit-log signing key does not match the enrolled key")
    return key


def load_public_key() -> Ed25519PublicKey:
    if not PUBLIC_KEY_PATH.exists():
        raise SystemExit(
            f"Public key not found at {PUBLIC_KEY_PATH}. "
            "Run: python -m src.audit_log init-keys"
        )
    pem = PUBLIC_KEY_PATH.read_bytes()
    key = serialization.load_pem_public_key(pem)
    if not isinstance(key, Ed25519PublicKey):
        raise SystemExit("Public key is not Ed25519.")
    return key


def fingerprint_of(pub: Ed25519PublicKey) -> str:
    """First 16 bytes of SHA-256(public_key_DER) as URL-safe base64 no-pad."""
    der = pub.public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    digest = hashlib.sha256(der).digest()
    return b64u(digest[:16])


# ---------------------------------------------------------------------------
# Chain
# ---------------------------------------------------------------------------


def read_log() -> list[dict]:
    if not LOG_PATH.exists():
        return []
    entries: list[dict] = []
    with LOG_PATH.open("r", encoding="utf-8") as f:
        for line_no, raw in enumerate(f, 1):
            raw = raw.strip()
            if not raw:
                continue
            try:
                entries.append(json.loads(raw))
            except json.JSONDecodeError as e:
                raise SystemExit(f"Corrupt log at line {line_no}: {e}")
    return entries


def hash_of_canonical(entry: dict) -> tuple[str, bytes]:
    """Return (hex_digest, canonical_bytes) excluding hash/sig/key fields."""
    clean = {k: v for k, v in entry.items() if k not in HASH_EXCLUDED_FIELDS}
    cbytes = canonical_json(clean)
    digest = hashlib.sha256(cbytes).hexdigest()
    return digest, cbytes


def append_entry(
    **fields: Any,
) -> dict:
    if fields.get("action") == "key.rotated":
        raise ValueError("Use init-keys --force to rotate the Foundation log key")
    existing = read_log()
    return _append_entry(existing, load_private_key(existing), **fields)


def _append_entry(
    existing: list[dict],
    priv: Ed25519PrivateKey,
    *,
    action: str,
    user: str,
    user_email: str,
    prompt: str,
    result: str,
    model: str | None = None,
    platform: str | None = None,
    thread_id: str | None = None,
    assets: list[str] | None = None,
    git_sha: str | None = None,
) -> dict:
    """Append one signed entry. Returns the entry as written."""
    AUDIT_DIR.mkdir(parents=True, exist_ok=True)
    seq = (existing[-1]["seq"] + 1) if existing else 1
    prev = existing[-1]["entry_sha256"] if existing else GENESIS

    pub = priv.public_key()
    fp = fingerprint_of(pub)

    entry: dict[str, Any] = {
        "seq": seq,
        "timestamp_utc": now_iso_utc(),
        "user": user,
        "user_email": user_email,
        "model": model,
        "platform": platform,
        "thread_id": thread_id,
        "action": action,
        "prompt": prompt,
        "result": result,
        "assets": assets or [],
        "git_sha": git_sha if git_sha is not None else git_sha_for(),
        "prev_entry_sha256": prev,
    }

    digest, cbytes = hash_of_canonical(entry)
    sig = priv.sign(cbytes)

    entry["entry_sha256"] = digest
    entry["signature_ed25519"] = b64u(sig)
    entry["key_fingerprint"] = fp

    with LOG_PATH.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")

    return entry


# ---------------------------------------------------------------------------
# Verify
# ---------------------------------------------------------------------------


def verify(strict: bool = True) -> dict:
    entries = read_log()
    if not entries:
        return {"ok": True, "count": 0, "message": "Empty log."}

    report = beacon_verify._verify_foundation(entries, public_key_path=PUBLIC_KEY_PATH)
    errors = report["errors"]
    if errors and strict:
        for e in errors:
            print(f"  ! {e}", file=sys.stderr)
        return {"ok": False, "count": len(entries), "errors": errors}

    pub = Ed25519PublicKey.from_public_bytes(bytes.fromhex(report["active_public_key_hex"]))
    return {"ok": True, "count": len(entries), "fingerprint": fingerprint_of(pub)}


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _cmd_init_keys(args: argparse.Namespace) -> int:
    info = init_keys(force=args.force)
    print(json.dumps(info, indent=2))
    return 0


def _cmd_append(args: argparse.Namespace) -> int:
    entry = append_entry(
        action=args.action,
        user=args.user,
        user_email=args.user_email,
        prompt=args.prompt,
        result=args.result,
        model=args.model,
        platform=args.platform,
        thread_id=args.thread_id,
        assets=args.assets or [],
        git_sha=args.git_sha,
    )
    print(json.dumps({"seq": entry["seq"], "entry_sha256": entry["entry_sha256"]}, indent=2))
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    result = verify()
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 1


def _cmd_fingerprint(args: argparse.Namespace) -> int:
    pub = load_public_key()
    print(fingerprint_of(pub))
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="audit_log", description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("init-keys", help="Generate a new Ed25519 keypair")
    sp.add_argument("--force", action="store_true", help="Rotate the key with a signed audit-log entry")
    sp.set_defaults(func=_cmd_init_keys)

    sp = sub.add_parser("append", help="Append a signed entry")
    sp.add_argument("--action", required=True)
    sp.add_argument("--user", required=True)
    sp.add_argument("--user-email", required=True)
    sp.add_argument("--prompt", required=True)
    sp.add_argument("--result", required=True)
    sp.add_argument("--model", default=None)
    sp.add_argument("--platform", default=None)
    sp.add_argument("--thread-id", default=None)
    sp.add_argument("--assets", nargs="*", default=None)
    sp.add_argument("--git-sha", default=None)
    sp.set_defaults(func=_cmd_append)

    sp = sub.add_parser("verify", help="Verify chain and signatures")
    sp.set_defaults(func=_cmd_verify)

    sp = sub.add_parser("fingerprint", help="Print public key fingerprint")
    sp.set_defaults(func=_cmd_fingerprint)

    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
