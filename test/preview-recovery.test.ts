import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, lstatSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { clearStaleSocket, probeUnixHealth, probeServicePair } from "../src/server/runtime/service-health.js";

test("a socket inode survives a crash but cannot satisfy readiness", async t => {
  const root = mkdtempSync(join(tmpdir(), "prev-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "preview.sock");
  execFileSync(process.execPath, ["-e",
    "require('node:net').createServer().listen(process.argv[1],()=>process.exit(0))", path]);
  assert.ok(lstatSync(path).isSocket());
  assert.equal(await probeUnixHealth(path), false);
  await clearStaleSocket(path);
  assert.equal(lstatSync(path, {throwIfNoEntry:false}), undefined);
  await clearStaleSocket(path);
});

test("preview cleanup preserves other files, links and listeners, even an unhealthy worker", async t => {
  const root = mkdtempSync(join(tmpdir(), "prev-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "preview.sock");
  const file = join(root, "file");
  const link = join(root, "link");
  writeFileSync(file, "keep");
  symlinkSync(file, link);
  for (const other of [file, link]) await assert.rejects(clearStaleSocket(other), /Expected/);
  assert.ok(lstatSync(link).isSymbolicLink() && lstatSync(file).isFile());
  let healthy = false;
  const server = http.createServer((req,res) => {
    assert.equal(req.url, "/__aloha_internal_health");
    res.writeHead(healthy ? 200 : 503).end();
  });
  await new Promise<void>(resolve => server.listen(path, resolve));
  t.after(() => server.close());
  assert.equal(await probeUnixHealth(path), false);
  await assert.rejects(clearStaleSocket(path), /in use/);
  healthy = true;
  assert.equal(await probeUnixHealth(path), true);
});

test("a long preview repair cannot hold live health hostage", async () => {
  let finish!: (ready: boolean) => void;
  const repair = new Promise<boolean>(resolve => { finish = resolve; });
  assert.deepEqual(await probeServicePair(Promise.resolve(true), repair, 10), { live: true, preview: false });
  finish(true);
  assert.deepEqual(await probeServicePair(Promise.resolve(false), repair), { live: false, preview: true });
});
