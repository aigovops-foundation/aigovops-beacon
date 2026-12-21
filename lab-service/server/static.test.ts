/**
 * static.test.ts — what the service answers outside /api, with and without the lab's web app.
 *
 * Two shapes are supported and both are tested here:
 *
 *   - a web root that holds the vendored web app (web/, copied to dist/public by the build):
 *     `/` must be the app, hashed assets must be cached hard, and — the part that is easy to break —
 *     an unknown /api path must still 404 instead of answering with the app's HTML;
 *   - no web root at all: the service is API-only, and `/` is an honest 404.
 *
 * The app shell answering for an API typo is the failure that once made a broken lab look
 * healthy, so it gets its own assertions.
 */

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

const WEB_DIR = path.resolve(import.meta.dirname, "..", "web");

/** Assemble a web root the way script/build.ts does: web/ without its README. */
function buildWebRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lab-static-test-"));
  fs.cpSync(WEB_DIR, root, { recursive: true, filter: (src) => !src.endsWith("README.md") });
  return root;
}

const servers: Server[] = [];
after(() => servers.forEach((s) => s.close()));

/** Boot an Express app with serveStatic() over `publicDir`, plus one real API route. */
async function boot(publicDir: string): Promise<string> {
  process.env.BEACON_PUBLIC_DIR = publicDir;
  // serveStatic reads the env at call time, so one import serves every case.
  const { serveStatic } = await import("./static.js");
  const app = express();
  app.get("/api/status", (_req, res) => res.json({ ok: true }));
  serveStatic(app);
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The hashed script name index.html points at, e.g. "index-CcqB1Yj-.js". */
function scriptName(): string {
  const html = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8");
  const m = html.match(/assets\/(index-[A-Za-z0-9_-]+\.js)/);
  assert.ok(m, "web/index.html must reference a hashed script under assets/");
  return m[1];
}

test("with the web app: / is the app, and its script is served with a hard cache", async () => {
  const base = await boot(buildWebRoot());

  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type") ?? "", /text\/html/);
  const html = await home.text();
  assert.match(html, /<div id="root"><\/div>/);
  assert.ok(html.includes(scriptName()), "the page must load the vendored bundle");

  const script = await fetch(`${base}/assets/${scriptName()}`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type") ?? "", /javascript/);
  assert.equal(script.headers.get("cache-control"), "public, max-age=31536000, immutable");
});

test("with the web app: an unknown /api path is a 404, never the app's HTML", async () => {
  const base = await boot(buildWebRoot());

  const known = await fetch(`${base}/api/status`);
  assert.equal(known.status, 200);
  assert.deepEqual(await known.json(), { ok: true });

  const typo = await fetch(`${base}/api/no-such-route`);
  assert.equal(typo.status, 404);
  assert.ok(!(await typo.text()).includes('<div id="root">'), "API typos must not get the app shell");

  // A write to a page path is not a page view either.
  const post = await fetch(`${base}/`, { method: "POST" });
  assert.equal(post.status, 404);
});

test("with the web app: the folder's README is not published", async () => {
  const base = await boot(buildWebRoot());
  const res = await fetch(`${base}/README.md`);
  // The single-page fallback answers with the app, which is fine; the markdown must not leak.
  assert.ok(!(await res.text()).includes("vendored already built"));
});

test("without a web root: the service is API-only and / is an honest 404", async () => {
  const base = await boot(path.join(os.tmpdir(), "lab-static-test-missing-" + process.pid));

  assert.equal((await fetch(`${base}/api/status`)).status, 200);
  assert.equal((await fetch(`${base}/`)).status, 404);
});
