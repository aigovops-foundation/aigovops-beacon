import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../../extension/background.js", import.meta.url), "utf8");
const popupSource = readFileSync(new URL("../../../extension/popup.js", import.meta.url), "utf8");

test("extension sends an explicit unsigned status when signing is unavailable", async () => {
  const sent = [];
  let onMessage;
  const subscribe = { addListener() {} };
  const context = {
    crypto: webcrypto,
    TextEncoder,
    chrome: {
      storage: { managed: { async get() { return {}; } }, local: { async set() {} }, onChanged: subscribe },
      tabs: { onUpdated: subscribe },
      alarms: { create() {}, onAlarm: subscribe },
      runtime: { onMessage: { addListener(listener) { onMessage = listener; } } },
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

  const recent = await renderPopup((message, respond) => onMessage(message, null, respond));
  assert.match(recent, /<span class="host">example\.com<\/span><span class="muted">unsigned<\/span>/);
});

async function renderPopup(sendMessage) {
  const recent = { innerHTML: "" };
  runInNewContext(popupSource, {
    chrome: { runtime: { sendMessage } },
    document: {
      getElementById(id) {
        return id === "recent" ? recent : { addEventListener() {} };
      },
    },
    setInterval() {},
  });
  await Promise.resolve();
  return recent.innerHTML;
}

test("extension popup labels signed events and does not infer legacy status from sig", async () => {
  const ts = "2026-01-01T00:00:00Z";
  const recent = await renderPopup((_message, respond) => respond({
    counter: 2,
    recent: [
      { ts, host: "signed.example", signature_status: "signed" },
      { ts, host: "legacy.example", sig: "legacy-signature" },
    ],
  }));
  assert.match(recent, /<span class="host">signed\.example<\/span><span class="muted">signed<\/span>/);
  assert.match(recent, /<span class="host">legacy\.example<\/span><span class="muted">unknown<\/span>/);
});

test("extension popup keeps the empty recent events message", async () => {
  const recent = await renderPopup((_message, respond) => respond({ counter: 0, recent: [] }));
  assert.match(recent, /none yet/);
});
