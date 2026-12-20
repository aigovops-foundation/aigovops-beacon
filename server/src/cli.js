#!/usr/bin/env node
// Beacon command-line companion. Five verbs, no surprises.
//
//   beacon init                Create ~/.beacon and the first signing key
//   beacon keygen [--rotate]   Mint a new Ed25519 key
//   beacon serve               Same as `npm start`
//   beacon seed                Insert example inventory + attestations
//   beacon verify <bundle>     Independently verify an exported bundle

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { loadConfig } from "./lib/config.js";
import { ensureLayout } from "./lib/layout.js";
import { openDatabase } from "./services/db.js";
import {
  loadOrCreateActiveKey,
  generateAndPersistKey,
  fingerprintSpellings,
  verify,
} from "./services/keys.js";
import { verifyBundle } from "./services/export.js";

const cmd = process.argv[2];

async function main() {
  const config = loadConfig();
  await ensureLayout(config);

  switch (cmd) {
    case "init": {
      const db = openDatabase(config);
      const key = await loadOrCreateActiveKey(config, db);
      console.log(`Beacon initialized.`);
      console.log(`  data dir: ${config.dataDir}`);
      console.log(`  key fpr:  ${key.fingerprint}`);
      break;
    }
    case "keygen": {
      const key = generateAndPersistKey(config);
      console.log(`New active key: ${key.fingerprint}`);
      console.log(`Created at:     ${key.createdAt}`);
      console.log(
        `Remember: a T3 human must sign the rotation receipt in the Studio.`
      );
      break;
    }
    case "serve": {
      const { bootstrap } = await import("./index.js");
      await bootstrap();
      break;
    }
    case "seed": {
      await runSeed(config);
      break;
    }
    case "verify": {
      const bundlePath = process.argv[3];
      if (!bundlePath) {
        console.error("Usage: beacon verify <bundle_dir>");
        process.exit(2);
      }
      const args = process.argv.slice(4);
      if (args.length && (args.length !== 2 || args[0] !== "--public-key")) {
        throw new Error("Usage: beacon verify <bundle_dir> [--public-key <pem>]");
      }
      runVerify(bundlePath, args[1]);
      break;
    }
    default:
      console.error(
        "Usage: beacon <init|keygen|serve|seed|verify <bundle_dir>>"
      );
      process.exit(2);
  }
}

async function runSeed(config) {
  const db = openDatabase(config);
  const key = await loadOrCreateActiveKey(config, db);

  const { createInventoryService } = await import("./services/inventory.js");
  const { createReceiptService } = await import("./services/receipts.js");
  const inv = createInventoryService({ db });
  const rec = createReceiptService({ config, db, activeKey: key });

  const user = {
    sub: "demo|alice",
    email: "alice@example.org",
    oidc_issuer: "https://accounts.example.org",
  };

  const rows = [
    { vendor: "OpenAI", model: "gpt-4o-mini", version: "2024-07-18", environment: "production" },
    { vendor: "Anthropic", model: "claude-sonnet-4", version: "2025-02-20", environment: "production" },
    { vendor: "Google", model: "gemini-2.5-pro", version: "2025-03-25", environment: "staging" },
    { vendor: "Mistral", model: "mistral-large", version: "2407", environment: "dev" },
  ];
  for (const r of rows) {
    const row = inv.upsert({ ...r, discoverySrc: "seed" });
    rec.write({
      user,
      vendor: row.vendor,
      model: row.model,
      version: row.version,
      environment: row.environment,
      event_type: "discovery",
      inventory_id: row.id,
      attributes: { source: "seed" },
    });
    rec.write({
      user,
      vendor: row.vendor,
      model: row.model,
      version: row.version,
      environment: row.environment,
      event_type: "invocation",
      inventory_id: row.id,
      prompt: "Summarize the AiGovOps Foundation operating thesis.",
      result:
        "Agents do the bureaucracy; humans hold moral legitimacy.",
      latency_ms: 412,
      tokens: { in: 18, out: 11 },
    });
  }
  console.log(`Seeded ${rows.length} inventory rows and ${rows.length * 2} receipts.`);
}

function runVerify(bundlePath, publicKeyPath) {
  const manifestBytes = fs.readFileSync(path.join(bundlePath, "manifest.json"));
  const manifest = JSON.parse(manifestBytes);
  console.log(`Bundle generated at: ${manifest.generated_at_utc}`);
  console.log(`Active key fpr:      ${manifest.active_key_fingerprint}`);

  const dir = path.join(bundlePath, "public_keys");
  const paths = publicKeyPath ? [publicKeyPath] :
    fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".pem")).map((f) => path.join(dir, f)) : [];
  const keys = paths.map((filename) => {
    const pub = crypto.createPublicKey(fs.readFileSync(filename));
    if (pub.asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 public key");
    return { publicKey: pub.export({ format: "der", type: "spki" }).subarray(-32) };
  });
  if (!keys.length) throw new Error("No public keys found; supply --public-key <pem>");
  console.log(`Key trust:           ${publicKeyPath ? "externally_supplied" : "self_asserted"}`);
  const sigPath = path.join(bundlePath, "manifest.sig");
  if (fs.existsSync(sigPath) || manifest.manifest_signature != null) {
    const key = keys.find(({ publicKey }) =>
      fingerprintSpellings(publicKey).includes(manifest.active_key_fingerprint)
    );
    if (manifest.manifest_signature !== "Ed25519" || !key || !fs.existsSync(sigPath) ||
        !verify(key.publicKey, manifestBytes, fs.readFileSync(sigPath, "utf8").trim())) {
      throw new Error("Manifest signature is missing, invalid or signed by an unavailable key");
    }
    console.log("Manifest signature: valid");
  } else {
    console.log("Manifest signature: unsigned (legacy)");
  }
  const { receipts_verified, receipts_failed } = verifyBundle(bundlePath, keys);
  console.log(`Receipts verified: ${receipts_verified}, failed: ${receipts_failed}`);
  if (receipts_failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
