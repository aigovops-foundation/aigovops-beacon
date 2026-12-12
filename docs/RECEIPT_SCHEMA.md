# Receipt schema — OVERT envelope, Beacon profile

A Beacon receipt is the wire format for an **OVERT attestation envelope** as specified in [OVERT 1.0](https://overt.is/) (Glacis Technologies, 25 March 2026). It is the atomic unit of evidence: every observed interaction produces exactly one; every governance decision produces exactly one. If something happened and there is no receipt, it did not happen as far as the audit is concerned.

This document describes Beacon records in the OVERT evidence format. Fields tagged `[profile]` are Beacon-specific extensions; profile registration is pending — see [`PROFILE_REGISTRATION.md`](PROFILE_REGISTRATION.md).

This document is wire-compatible with [`aigovops-Replay`](https://github.com/aigovops-foundation/aigovops-Replay).

> **Authority of this document:** advisory under the Foundation; the [OVERT 1.0 specification](https://overt.is/) is normative. Where this document diverges from OVERT, OVERT wins and the divergence is a bug here. Steward review (Glacis Technologies) is pending; see [`../STEWARD.md`](../STEWARD.md).

---

## The fields you asked for

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string (ULID) | ✓ | sortable by time, globally unique |
| `ts_utc` | string (RFC 3339) | ✓ | always UTC, millisecond precision |
| `user` | object | ✓ | `{ sub, email, oidc_issuer }` from the OIDC token at observation time |
| `vendor` | string | ✓ | normalized: `openai`, `anthropic`, `google`, `meta`, `microsoft`, `nvidia`, `aws`, `databricks`, `in-house`, `other` |
| `model` | string | ✓ | the vendor's model id, verbatim |
| `version` | string | ✓ | the pinned version string. **Never** `latest` |
| `prompt` | string \| `null` | conditional | full text when capture is on, omitted when off |
| `prompt_hash` | string | ✓ | prompt commitment; see migration notes for current and legacy formats |
| `result` | string \| `null` | conditional | as above |
| `result_hash` | string | ✓ | result commitment; see migration notes for current and legacy formats |
| `event_type` | enum | ✓ | see table below |
| `environment` | enum | ✓ | `cloud_saas`, `private_cloud`, `on_prem`, `edge`, `hybrid` |
| `latency_ms` | integer | optional | observed end-to-end |
| `tokens_in` / `tokens_out` | integer | optional | when known |
| `evidence_id` | string (ULID) | optional | back-reference to the underlying capture |
| `parent_receipt_id` | string (ULID) | optional | chains receipts (e.g., a `gate.evaluated` referencing the `inference.observed` it ran against) |
| `signature` | object | ✓ | see below |

## Event types

| Type | When |
|---|---|
| `discovery.session.started` | Studio Step 1 fired |
| `discovery.session.completed` | scan finished |
| `discovery.model.found` | a model was detected |
| `inventory.model.added` | new row in inventory |
| `inventory.trust.changed` | trust-tier promotion/demotion (requires approver) |
| `inference.observed` | one observed model call |
| `gate.evaluated` | a checklist control was run |
| `gate.failed` | a control failed |
| `exception.granted` | human-approved exception |
| `checklist.published` | the bundle was emitted |
| `bundle.signed` | a signing event |
| `key.rotated` | signing-key rotation |

---

## Signature block

```json
"signature": {
  "alg": "Ed25519",
  "key_fpr": "SHA256:9p2x…",
  "sig_b64": "MEUCIQ…",
  "canonical_form": "json/c14n-rfc8785"
}
```

- **Canonicalization:** [RFC 8785 JSON Canonicalization Scheme](https://datatracker.ietf.org/doc/html/rfc8785). No room for ambiguity about what was signed.
- **Algorithm:** Ed25519. Fast, small signatures (88 bytes b64), excellent library support.
- **Key fingerprint format:** SSH-style SHA-256 of the public key (`ssh-keygen -lf` compatible).

The signature covers every field of the receipt *except* the `signature` object itself.

### RESOLVED in schema_version 1.1.0 — the Node server's spelling

The Node server in `server/` used to write `canonical_form: "RFC8785"` for the
identical canonicalization, and a `key_fpr` that was the first 16 hex characters
of the same SHA-256 digest rather than the SSH-style string. `beacons/_common.py`
always emitted the block exactly as specified above.

**As of `schema_version` 1.1.0 the Node server emits the specified spellings.**
The bytes being *signed* never changed — only the labels around the signature —
which is why correcting it could not invalidate anything.

A key now carries two names for the same digest, and the split is deliberate:

| | Form | Used for |
|---|---|---|
| `fingerprint` | first 16 hex chars | **storage** — `keys/ed25519-<fpr>.json`, `public_keys/<fpr>.pem` |
| `key_fpr` | `SHA256:<base64>` | **wire** — what receipts carry, per this document |

They cannot be one string: the SSH-style form is base64 and can contain `/`,
which is not a filename.

**Receipts written before 1.1.0 remain verifiable, permanently.** Nothing
rewrites them. Every verifier in the project indexes a key under *every*
spelling — [`src/beacon_verify.py`](../src/beacon_verify.py) (`fingerprints()`),
`server/src/services/export.js` and `server/src/cli.js`
(`fingerprintSpellings()`) — so a bundle whose range spans the upgrade, and
which therefore names one key two different ways, verifies as a whole.

That promise is held by a frozen fixture rather than by intent:
`tests/fixtures/bundle-schema-1.0.0/` is a checked-in 1.0.0 bundle signed by a
fixed key, asserted by `tests/unit/test_schema_version_compat.py`. If that test
ever goes red, evidence real organisations already hold has stopped verifying,
and the change that did it should be reverted rather than the fixture updated.

Only these two canonical-form spellings are accepted, and both name RFC 8785.
The signature check itself is not relaxed.

### One canonical form, measured across implementations

Beacon has more than one canonicalizer and cannot collapse to a single file:
`server/src/lib/canonical.js` is the reference, `beacons/_common.py` is the
Python producer, and [`src/beacon_verify.py`](../src/beacon_verify.py) carries
its own copy *on purpose* — it ships into every audit bundle as one
self-contained file an auditor can read in full before running it.

So agreement is measured. [`tests/vectors/canonicalization.json`](../tests/vectors/canonicalization.json)
is the published set of RFC 8785 test vectors, asserted byte-for-byte by every
implementation:

- `tests/unit/test_canonicalization_vectors.py` → `beacons/_common.py`, `src/beacon_verify.py`
- `server/test/unit/canonical-vectors.test.js` → `server/src/lib/canonical.js`, `lab-service/shared/canonical.js`

A new implementation in any language is expected to pass that file before it
signs anything. Editing it is a signing-format change and needs its own
`schema_version` bump: any edit invalidates existing signatures.

---

## Example — inference observed

```json
{
  "id": "01HXYZ8K3F2N5Q1R7S9V3W4Y6B",
  "ts_utc": "2026-05-13T15:04:22.318Z",
  "user": {
    "sub": "reviewer@example.org",
    "email": "reviewer@example.org",
    "oidc_issuer": "https://login.microsoftonline.com/.../v2.0"
  },
  "vendor": "openai",
  "model": "gpt-4o",
  "version": "gpt-4o-2024-08-06",
  "prompt": null,
  "prompt_hash": "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "result": null,
  "result_hash": "sha256:84a516841ba77a5b4648de2cd0dfcb30ea46dbb4a37cb6e69d6b7c1c0e1d8a9c",
  "event_type": "inference.observed",
  "environment": "cloud_saas",
  "latency_ms": 612,
  "tokens_in": 1240,
  "tokens_out": 318,
  "evidence_id": "01HXYZ8K3F2N5Q1R7S9V3W4Y6B",
  "signature": {
    "alg": "Ed25519",
    "key_fpr": "SHA256:9p2xK7vQ8mN3rL5tY6uA1bC4dE7fG2hJ9kM0pQ3sT8vY",
    "sig_b64": "kP9X4Q==(…)",
    "canonical_form": "json/c14n-rfc8785"
  }
}
```

---

## Example — checklist published

```json
{
  "id": "01HXYZ9K3F2N5Q1R7S9V3W4Y6C",
  "ts_utc": "2026-05-13T16:18:09.044Z",
  "user": { "sub": "auditor@acme.com", "email": "auditor@acme.com", "oidc_issuer": "…" },
  "event_type": "checklist.published",
  "packs": ["nist-ai-rmf.v1", "eu-ai-act-art13.v1", "human-flourishing.v1"],
  "bundle_hash": "sha256:b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
  "destination": "github://acme/governance#pr-payload",
  "signature": { "alg": "Ed25519", "key_fpr": "SHA256:9p2x…", "sig_b64": "MEUCIQ…", "canonical_form": "json/c14n-rfc8785" }
}
```

---

## Append-only stream layout

Receipts are written to daily NDJSON files:

```
~/.beacon/receipts/
├── 2026-05-13.ndjson
├── 2026-05-12.ndjson
└── anchors.ndjson
```

Each line is exactly one receipt, canonicalized per RFC 8785, then `\n`. `fsync` is called after every write. The process holds an exclusive write lock on the active day file.

## Hourly Merkle anchor (planned, not implemented)

Today, each runtime receipt is individually signed by one producer key. Beacon does not currently verify receipt ordering, completeness, or independently established receipt times. The following command and output are planned examples only:

```bash
beacon verify --day 2026-05-13
# → 4,118 receipts · 24 anchors · all signatures OK · merkle chain intact
```

There is no established public evidence that AI has broken correctly implemented RSA or elliptic-curve cryptography at production key sizes. Beacon is tightening verification and key custody now and planning independently anchored evidence and a post-quantum signature migration.

---

## Redaction and capture modes

Operators choose one of three modes per source:

| Mode | `prompt`/`result` | When to use |
|---|---|---|
| **Hash-only** (default) | `null` | Default. The producer stores keyed commitments rather than raw prompt and result text. |
| **Redacted** | hashed → patterns scrubbed (PHI, PII, secrets) → stored | When auditors need text but compliance forbids raw capture. |
| **Full capture** | stored | Only with an `exception.granted` receipt from a human approver, scoped to a single source. |

Mode changes themselves emit receipts.

### Signing key and commitment migration

Set `BEACON_KEYSTORE_PASSPHRASE` before upgrading or provisioning a producer. On load, Beacon converts legacy Node private-key JSON or Python plaintext PEM to encrypted PKCS#8, retaining public fingerprints. The Lab migrates tenant keys out of its database into encrypted PEM files under `tenant-keys/` on its data volume. Stop all writers before migrating, back up the data securely, and keep the passphrase in a separate secret manager. Legacy snapshots, database journals or filesystem history may still contain old plaintext; treat them as sensitive and rotate keys if exposure is suspected.

Set `BEACON_COMMITMENT_KEY_HEX` to a different deployer-held random 32-byte key encoded as 64 hex characters. New Node and Python producer receipts that include content commitments sign `commitment_scheme: "hmac-sha256"` and the relevant `prompt_hash`, `result_hash` or `evidence_sha256` fields. Each digest is lowercase hex over HMAC-SHA-256 of the field's domain (`prompt`, `result` or `evidence`), a zero byte, and the UTF-8 value (RFC 8785 bytes for structured evidence). Old receipts are unchanged. Checking a commitment requires the deployer's key; verifying a receipt signature does not.

New exports from those producers carry a detached base64 Ed25519 `manifest.sig` over the exact `manifest.json` bytes. Bundle-supplied keys are `self_asserted`; an out-of-band `--public-key` replaces them rather than supplementing them. Legacy unsigned manifests remain readable and are reported as unsigned.

Foundation log key rotation via `python -m src.audit_log init-keys --force` writes a `key.rotated` entry signed by the previous key. Keep the enrolled public key as the trust root; the verifier follows the signed rotations.

---

## Verification flow

```
                       beacon verify <receipt-id>
                              │
                              ▼
              ┌───────────────────────────────┐
              │ 1. Load receipt JSON          │
              │ 2. Canonicalize (RFC 8785)    │
              │ 3. Verify Ed25519 signature   │
              │    against trusted pubkey     │
              │ 4. Locate hourly anchor       │
              │ 5. Walk merkle path           │
              │ 6. Compare anchor signature   │
              └───────────────┬───────────────┘
                              │
                              ▼
                         PASS / FAIL
```

Anyone with the public key can run this. No network calls. No phone-home.

---

## Why this set of fields, exactly

Because this is the field set Bob asked for in the brief:

> *logged in user, date, time, model, version, prompt, result of prompt, and cryptographic signature*

…with the additions every real audit will demand: an event type, an environment, a chain reference (`parent_receipt_id`), a content-hash that survives redaction, and a canonical signing format that doesn't depend on JSON key order.

If a field doesn't appear here, ask whether the audit truly needs it. If it does, propose it via PR; the schema is versioned and the version is signed into every receipt.
