import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function passphrase(): string {
  const secret = process.env.BEACON_KEYSTORE_PASSPHRASE;
  if (!secret) throw new Error("BEACON_KEYSTORE_PASSPHRASE is required for Lab signing keys");
  return secret;
}

function keyPath(tenantId: string): string {
  const data = process.env.BEACON_DATA_DIR || (fs.existsSync("/data") ? "/data" : path.resolve("./.data"));
  const id = crypto.createHash("sha256").update(tenantId).digest("hex");
  return path.join(data, "tenant-keys", id + ".pem");
}

export function storeTenantKey(tenantId: string, key: crypto.KeyObject, expectedPublicKey: string): void {
  const filename = keyPath(tenantId);
  if (!fs.existsSync(filename)) {
    const pem = key.export({ format: "pem", type: "pkcs8", cipher: "aes-256-cbc", passphrase: passphrase() });
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    fs.writeFileSync(filename, pem, { mode: 0o600, flag: "wx" });
  }
  loadTenantKey(tenantId, expectedPublicKey);
}

export function getOrCreateTenantKey(tenantId: string): crypto.KeyObject {
  if (fs.existsSync(keyPath(tenantId))) return loadTenantKey(tenantId);
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  storeTenantKey(tenantId, privateKey, publicKey.export({ format: "der", type: "spki" }).toString("base64"));
  return privateKey;
}

export function loadTenantKey(tenantId: string, expectedPublicKey?: string): crypto.KeyObject {
  const pem = fs.readFileSync(keyPath(tenantId), "utf8");
  if (!pem.startsWith("-----BEGIN ENCRYPTED PRIVATE KEY-----")) {
    throw new Error("Expected encrypted Lab tenant key");
  }
  const key = crypto.createPrivateKey({ key: pem, passphrase: passphrase() });
  const pub = crypto.createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64");
  if (key.asymmetricKeyType !== "ed25519" || (expectedPublicKey !== undefined && pub !== expectedPublicKey)) {
    throw new Error("Lab tenant key does not match public key metadata");
  }
  return key;
}
