import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { signJWT, verifyJWT } from "./jwt.js";

test("JWT signing fails closed without an explicitly configured RSA keypair", () => {
  delete process.env.JWT_PRIVATE_KEY;
  delete process.env.JWT_PUBLIC_KEY;
  assert.throws(() => signJWT({ sub: "fixture" }), /required for RS256/);
});

test("JWT verification only accepts RS256", () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.JWT_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.JWT_PUBLIC_KEY = publicKey.export({ type: "spki", format: "pem" }).toString();
  assert.equal(verifyJWT(signJWT({ sub: "fixture" })).ok, true);
  const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString("base64url");
  const claims = Buffer.from('{"sub":"fixture"}').toString("base64url");
  assert.deepEqual(verifyJWT(`${header}.${claims}.unsigned-fixture`), {
    ok: false, reason: "Unexpected algorithm (expected RS256)",
  });
});
