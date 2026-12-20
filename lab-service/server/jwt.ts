/**
 * server/jwt.ts — JWT sign/verify using Node's built-in `crypto` (no new dep).
 *
 * Requires an RSA keypair in JWT_PRIVATE_KEY and JWT_PUBLIC_KEY (PEM).
 *
 * JWT structure: standard three-part base64url(header).base64url(payload).sig
 * All tokens carry `iat` (issued-at) and `exp` (expiry) claims.
 */

import crypto from "node:crypto";

// ── Key resolution ────────────────────────────────────────────────────────────

let signingKeys: { privateKey: crypto.KeyObject; publicKey: crypto.KeyObject } | undefined;

export function initializeJwtKeys() {
  if (signingKeys) return signingKeys;

  const privPem = process.env.JWT_PRIVATE_KEY;
  const pubPem = process.env.JWT_PUBLIC_KEY;

  if (!privPem || !pubPem) {
    throw new Error("JWT_PRIVATE_KEY and JWT_PUBLIC_KEY are required for RS256");
  }
  const privateKey = crypto.createPrivateKey(privPem);
  const publicKey = crypto.createPublicKey(pubPem);
  if (privateKey.asymmetricKeyType !== "rsa" || publicKey.asymmetricKeyType !== "rsa" ||
      (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
      !publicKey.equals(crypto.createPublicKey(privateKey))) {
    throw new Error("JWT keys must be a matching RSA keypair of at least 2048 bits");
  }
  signingKeys = { privateKey, publicKey };
  return signingKeys;
}

// ── Base64url helpers (no Buffer.from shorthand for browser-compat parity) ───

function b64urlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function b64urlDecode(str: string): Buffer {
  const padded = str + "=".repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(padded.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

// ── Core sign/verify ──────────────────────────────────────────────────────────

const DEFAULT_TTL_SEC = 60 * 60 * 24; // 24h

/**
 * Sign a JWT carrying `payload` with an `iat` and `exp` claim.
 * @param payload  Arbitrary JSON-serialisable claims (sub, role, etc.)
 * @param ttlSec   Token lifetime in seconds (default 24h).
 */
export function signJWT(payload: object, ttlSec = DEFAULT_TTL_SEC): string {
  const { privateKey } = initializeJwtKeys();
  const now = Math.floor(Date.now() / 1000);

  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    ...payload,
    iat: now,
    exp: now + ttlSec,
  };

  const headerB64 = b64urlEncode(JSON.stringify(header));
  const payloadB64 = b64urlEncode(JSON.stringify(claims));
  const signingInput = `${headerB64}.${payloadB64}`;

  const signature = crypto.sign("sha256", Buffer.from(signingInput), privateKey);

  return `${signingInput}.${b64urlEncode(signature)}`;
}

/**
 * Verify a JWT.  Returns { ok: true, payload } or { ok: false, reason }.
 * Does NOT rely on exceptions for the normal "expired / invalid sig" path —
 * callers can branch cleanly without try/catch.
 */
export function verifyJWT(
  token: string,
): { ok: true; payload: Record<string, unknown> } | { ok: false; reason: string } {
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "Malformed JWT (expected 3 parts)" };

  const [headerB64, payloadB64, sigB64] = parts;

  // Decode header to confirm algorithm.
  let header: Record<string, unknown>;
  try {
    header = JSON.parse(b64urlDecode(headerB64).toString("utf8"));
  } catch {
    return { ok: false, reason: "Header decode failed" };
  }

  if (header?.alg !== "RS256") {
    return { ok: false, reason: "Unexpected algorithm (expected RS256)" };
  }

  // Verify signature.
  const signingInput = `${headerB64}.${payloadB64}`;
  const sigBuf = b64urlDecode(sigB64);

  let sigValid: boolean;
  try {
    sigValid = crypto.verify("sha256", Buffer.from(signingInput), initializeJwtKeys().publicKey, sigBuf);
  } catch {
    return { ok: false, reason: "Signature verification threw" };
  }

  if (!sigValid) return { ok: false, reason: "Invalid signature" };

  // Decode payload claims.
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(b64urlDecode(payloadB64).toString("utf8"));
  } catch {
    return { ok: false, reason: "Payload decode failed" };
  }

  // Check expiry.
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp === "number" && claims.exp < now) {
    return { ok: false, reason: "Token expired" };
  }

  return { ok: true, payload: claims };
}
