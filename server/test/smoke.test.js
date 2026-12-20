// Smoke test — the lowest rung of the pyramid for the Node server.
//
// Its job is narrow on purpose: prove the test runner discovers this
// directory and that a Beacon instance boots and answers a trivial
// request. This is the guard that keeps `npm test` from failing with
// "cannot find module .../server/test" the way it did before (issue #8).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { bootTestServer } from "./helpers/server.js";
import { bootstrap } from "../src/index.js";

test("server boots and answers GET /api/v1/health", async (t) => {
  const { app, cleanup } = await bootTestServer();
  t.after(cleanup);

  const res = await request(app).get("/api/v1/health");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
});

test("root endpoint reports name and version", async (t) => {
  const { app, cleanup } = await bootTestServer();
  t.after(cleanup);

  const res = await request(app).get("/");
  assert.equal(res.status, 200);
  assert.equal(res.body.name, "AiGovOps Beacon");
  assert.match(res.body.version, /^\d+\.\d+\.\d+$/);
});

test("bootstrap rejects when the configured port is already in use", async (t) => {
  const blocker = net.createServer();
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, "127.0.0.1", resolve);
  });
  const { port } = blocker.address();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "beacon-bind-test-"));
  const saved = {
    BEACON_DATA_DIR: process.env.BEACON_DATA_DIR,
    BEACON_HOST: process.env.BEACON_HOST,
    BEACON_PORT: process.env.BEACON_PORT,
    BEACON_NO_LISTEN: process.env.BEACON_NO_LISTEN,
    BEACON_KEYSTORE_PASSPHRASE: process.env.BEACON_KEYSTORE_PASSPHRASE,
    BEACON_COMMITMENT_KEY_HEX: process.env.BEACON_COMMITMENT_KEY_HEX,
  };
  t.after(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await new Promise((resolve) => blocker.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  process.env.BEACON_DATA_DIR = dataDir;
  process.env.BEACON_HOST = "127.0.0.1";
  process.env.BEACON_PORT = String(port);
  process.env.BEACON_KEYSTORE_PASSPHRASE = "synthetic-beacon-test-passphrase";
  process.env.BEACON_COMMITMENT_KEY_HEX = "a1".repeat(32);
  delete process.env.BEACON_NO_LISTEN;

  await assert.rejects(() => bootstrap(), { code: "EADDRINUSE" });
});
