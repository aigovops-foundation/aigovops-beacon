import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../../extension/background.js", import.meta.url), "utf8");

test("extension sends an explicit unsigned status when signing is unavailable", async () => {
  const sent = [];
  const subscribe = { addListener() {} };
  const context = {
    crypto: webcrypto,
    TextEncoder,
    chrome: {
      storage: { managed: { async get() { return {}; } }, local: { async set() {} }, onChanged: subscribe },
      tabs: { onUpdated: subscribe },
      alarms: { create() {}, onAlarm: subscribe },
      runtime: { onMessage: subscribe },
    },
    fetch: async (_url, options) => sent.push(JSON.parse(options.body)),
  };
  runInNewContext(source, context);
  await runInNewContext(`
    state.policy = {
      allowlist: ["example.com"], tenantId: "fixture",
      tenantSalt: "fixture", beaconUrl: "https://example.com", rateLimitPerMinute: 60,
    };
    emitReceipt({ hostname: "unlisted.example", source: "fixture", tabId: 1 })
  `, context);
  assert.equal(sent.length, 0);
  await runInNewContext('emitReceipt({ hostname: "example.com", source: "fixture", tabId: 1 })', context);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].signature_status, "unsigned");
  assert.equal("sig" in sent[0], false);
});
