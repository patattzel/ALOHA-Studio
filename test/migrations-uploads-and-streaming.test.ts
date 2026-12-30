import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { WebSocket, WebSocketServer } from "ws";
import { createAlohaPlatform } from "../src/server/index.js";
import { AppRouterServer } from "../src/server/app-router.js";
import { StudioAuth } from "../src/server/security/studio-auth.js";
import { SecretVault } from "../src/server/security/vault.js";
import type { SiteConfig } from "../src/shared/types.js";

const execFileAsync = promisify(execFile);

test("TimeMachine snapshots and restores uploads alongside SQLite, Live->Preview sync works, and live-DB migration check blocks broken schema updates", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-mig-uploads-"));
  const platform = await createAlohaPlatform({
    dataDir: join(dir, "data"),
    runDir: join(dir, "run"),
    studioPort: 0,
    livePort: 0,
    host: "127.0.0.1",
    devAuth: true
  });

  try {
    const loginRes = await fetch(`${platform.studioUrl}/auth/dev-login`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1" },
      body: JSON.stringify({ username: "owner", name: "Owner" })
    });
    const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0];

    const liveDbPath = join(dir, "data", "app", "data", "app.db");
    const uploadsDir = join(dir, "data", "app", "uploads");
    mkdirSync(uploadsDir, { recursive: true });
    writeFileSync(join(uploadsDir, "hello.txt"), "upload-v1", "utf8");
    await execFileAsync("sqlite3", [
      liveDbPath,
      "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL); INSERT INTO notes (body) VALUES ('v1-row');"
    ]);

    // Create checkpoint capturing DB + uploads v1
    const v1App = `
local lapis = require("lapis")
local aloha = require("aloha")
local app = lapis.Application()
app:get("/", function()
  local cnt = aloha.db.scalar("SELECT COUNT(*) FROM sqlite_master WHERE type='table'") or 0
  return "<!doctype html><html><body><h1>V1</h1><p>Tables: " .. tostring(cnt) .. "</p></body></html>"
end)
return app
`;
    const saveV1 = await fetch(`${platform.studioUrl}/api/files/content`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie },
      body: JSON.stringify({ path: "app.lua", content: v1App })
    });
    assert.equal(saveV1.status, 200);
    const v1Json = (await saveV1.json()) as { checkpoint: { sha: string; snapshotUploads?: string | null } };
    assert.ok(v1Json.checkpoint.snapshotUploads, "Checkpoint must include companion uploads snapshot");

    // Mutate live DB + uploads to v2
    writeFileSync(join(uploadsDir, "hello.txt"), "upload-v2-changed", "utf8");
    writeFileSync(join(uploadsDir, "extra.txt"), "should-disappear-on-full-restore", "utf8");
    await execFileAsync("sqlite3", [liveDbPath, "INSERT INTO notes (body) VALUES ('v2-row');"]);

    // Test Live -> Preview sync (schema_only vs full)
    const syncSchema = await fetch(`${platform.studioUrl}/api/data/sync-preview`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie },
      body: JSON.stringify({ mode: "schema_only" })
    });
    assert.equal(syncSchema.status, 200);
    const previewDbPath = join(dir, "data", "app", "preview", "test.db");
    const schemaCount = await execFileAsync("sqlite3", [previewDbPath, "SELECT COUNT(*) FROM notes;"]);
    assert.equal(schemaCount.stdout.trim(), "0");

    const syncFull = await fetch(`${platform.studioUrl}/api/data/sync-preview`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie },
      body: JSON.stringify({ mode: "full" })
    });
    assert.equal(syncFull.status, 200);
    const fullCount = await execFileAsync("sqlite3", [previewDbPath, "SELECT COUNT(*) FROM notes;"]);
    assert.equal(fullCount.stdout.trim(), "2");

    const blockedFull = await fetch(`${platform.studioUrl}/api/restore`, {
      method: "POST", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ sha: v1Json.checkpoint.sha, mode: "code_and_data" })
    });
    assert.equal(blockedFull.status, 400);
    assert.match(await blockedFull.text(), /Turbo/);
    assert.equal(readFileSync(join(uploadsDir, "hello.txt"), "utf8"), "upload-v2-changed");
    platform.eventsDb.saveSiteConfig({ ...platform.eventsDb.getSiteConfig()!, publishMode: "turbo" });
    // Restore code_and_data to v1 -> both DB row count AND uploads/hello.txt must roll back!
    const restoreRes = await fetch(`${platform.studioUrl}/api/restore`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie },
      body: JSON.stringify({ sha: v1Json.checkpoint.sha, mode: "code_and_data" })
    });
    assert.equal(restoreRes.status, 200);
    const afterRestoreRows = await execFileAsync("sqlite3", [liveDbPath, "SELECT COUNT(*) FROM notes;"]);
    assert.equal(afterRestoreRows.stdout.trim(), "1");
    assert.equal(readFileSync(join(uploadsDir, "hello.txt"), "utf8"), "upload-v1");
    assert.equal(existsSync(join(uploadsDir, "extra.txt")), false);

    // Live-DB migration compatibility check:
    // Candidate works on empty SQLite (no 'notes' table yet), but crashes on existing live DB where 'notes' has rows!
    const brokenOnLiveApp = `
local lapis = require("lapis")
local aloha = require("aloha")
local app = lapis.Application()
app:get("/", function()
  local existing = aloha.db.scalar("SELECT name FROM sqlite_master WHERE type='table' AND name='notes'")
  if existing then
    error("Incompatible migration on existing notes table!")
  end
  return "<!doctype html><html><body><h1>Fresh OK</h1></body></html>"
end)
return app
`;
    const blockedSave = await fetch(`${platform.studioUrl}/api/files/content`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie },
      body: JSON.stringify({ path: "app.lua", content: brokenOnLiveApp })
    });
    assert.equal(blockedSave.status, 400);
    const blockedJson = (await blockedSave.json()) as { error?: string };
    assert.match(blockedJson.error ?? "", /live database schema|migration/i);
  } finally {
    await platform.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AppRouterServer streams SSE chunks without buffering and proxies WebSocket upgrades cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-sse-ws-"));
  const sockPath = join(dir, "upstream.sock");

  const upstreamServer = http.createServer((req, res) => {
    if (req.url === "/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache"
      });
      res.write("data: chunk-1\n\n");
      setTimeout(() => {
        res.write("data: chunk-2\n\n");
        res.end();
      }, 80);
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });

  const wss = new WebSocketServer({ noServer: true });
  upstreamServer.on("upgrade", (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (msg) => ws.send(`echo:${msg.toString()}`));
    });
  });

  await new Promise<void>((r) => upstreamServer.listen(sockPath, r));

  const auth = new StudioAuth({ devAuth: true, sessionSecret: "test-secret-0123456789abcdef" });
  const vault = new SecretVault({ vaultPath: join(dir, "vault.enc"), masterKeyPath: join(dir, ".key") });
  const fakeConfig = {
    siteName: "StreamTest",
    accessMode: "public",
    studioOriginUrl: "http://127.0.0.1:3000",
    liveOriginUrl: "http://127.0.0.1:3001"
  } as SiteConfig;
  const router = new AppRouterServer({
    host: "127.0.0.1",
    port: 0,
    previewSocketPath: sockPath,
    getLiveSocketPath: () => sockPath,
    studioAuth: auth,
    vault,
    selfHeal: { reportError: async () => ({}) } as never,
    getSiteConfig: () => fakeConfig
  });

  try {
    const { port } = await router.start();

    // 1. Verify SSE streaming arrives in chunks with no-buffering headers
    const sseRes = await fetch(`http://127.0.0.1:${port}/events`);
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers.get("x-accel-buffering"), "no");
    assert.match(sseRes.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(decoder.decode(value));
    }
    const full = chunks.join("");
    assert.match(full, /data: chunk-1/);
    assert.match(full, /data: chunk-2/);

    // 2. Verify WebSocket upgrade proxying
    const reply = await new Promise<string>((resolvePromise, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/live-ws`);
      ws.on("open", () => ws.send("hello-aloha"));
      ws.on("message", (data) => {
        ws.close();
        resolvePromise(data.toString());
      });
      ws.on("error", reject);
    });
    assert.equal(reply, "echo:hello-aloha");
  } finally {
    await router.stop();
    wss.close();
    await new Promise<void>((r) => {
      upstreamServer.close(() => r());
      upstreamServer.closeAllConnections?.();
    });
    rmSync(dir, { recursive: true, force: true });
  }
});
