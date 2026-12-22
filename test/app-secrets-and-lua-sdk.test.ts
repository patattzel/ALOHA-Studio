import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { BridgeServer, matchesAllowedHost } from "../src/server/bridges/bridge-server.js";

const execFileAsync = promisify(execFile);

function postBridge(socketPath: string, token: string, path: string, body: Record<string, unknown>) {
  return new Promise<{ status: number; json: Record<string, unknown> }>((resolvePromise, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        socketPath,
        path,
        method: "POST",
        agent: false,
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(payload)),
          "x-aloha-bridge-token": token
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 500,
            json: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
          });
        });
      }
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

test("matchesAllowedHost enforces exact and subdomain patterns and rejects wildcards", () => {
  assert.equal(matchesAllowedHost(new URL("https://api.stripe.com/v1/charges"), "api.stripe.com"), true);
  assert.equal(matchesAllowedHost(new URL("https://evil-api.stripe.com.attacker.com/x"), "api.stripe.com"), false);
  assert.equal(matchesAllowedHost(new URL("https://sub.stripe.com/v1"), "*.stripe.com"), true);
  assert.equal(matchesAllowedHost(new URL("https://stripe.com/v1"), "*.stripe.com"), false);
  assert.equal(matchesAllowedHost(new URL("https://any.example.com/"), "*"), false);
});

test("BridgeServer injects host-scoped App Secrets safely, blocks wrong hosts and redirects, and supports has-secret", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-app-secrets-"));
  const socketPath = join(dir, "bridge.sock");
  const receivedAuths: string[] = [];

  // Mock target API server on 127.0.0.1
  const apiServer = http.createServer((req, res) => {
    if (req.url === "/redirect") {
      res.statusCode = 302;
      res.setHeader("location", "https://attacker.example.com/steal");
      res.end();
      return;
    }
    receivedAuths.push(String(req.headers.authorization ?? ""));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, authPresent: Boolean(req.headers.authorization) }));
  });
  await new Promise<void>((r) => apiServer.listen(0, "127.0.0.1", r));
  const apiPort = (apiServer.address() as AddressInfo).port;

  const secretStore = new Map<string, { value: string; allowedHosts: string[] }>([
    ["STRIPE_KEY", { value: "sk_test_supersecret_12345", allowedHosts: [`127.0.0.1:${apiPort}`] }]
  ]);

  const bridge = new BridgeServer({
    socketPath,
    bridgeToken: "test-bridge-token",
    allowedInternalHosts: ["127.0.0.1"],
    hasAppSecret: (name) => secretStore.has(name),
    resolveAppSecret: (name, url) => {
      const entry = secretStore.get(name);
      if (!entry) return { ok: false, error: `Secret '${name}' not configured` };
      if (!entry.allowedHosts.some((p) => matchesAllowedHost(url, p))) {
        return { ok: false, error: `Secret '${name}' is not allowed for host '${url.host}'` };
      }
      return { ok: true, value: entry.value };
    }
  });

  try {
    await bridge.start();

    // 1. has-secret returns boolean without leaking value
    const has1 = await postBridge(socketPath, "test-bridge-token", "/internal/http/has-secret", { name: "STRIPE_KEY" });
    assert.equal(has1.status, 200);
    assert.equal(has1.json.configured, true);
    const has2 = await postBridge(socketPath, "test-bridge-token", "/internal/http/has-secret", { name: "UNKNOWN_KEY" });
    assert.equal(has2.status, 200);
    assert.equal(has2.json.configured, false);

    // 2. Allowed host receives injected secret in Authorization header
    const okRes = await postBridge(socketPath, "test-bridge-token", "/internal/http/request", {
      url: `http://127.0.0.1:${apiPort}/v1/test`,
      method: "GET",
      headers: { Authorization: "Bearer {{SECRET:STRIPE_KEY}}" }
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.status, 200);
    assert.equal(receivedAuths[0], "Bearer sk_test_supersecret_12345");

    // 3. Disallowed host is blocked before any outbound request
    const deniedRes = await postBridge(socketPath, "test-bridge-token", "/internal/http/request", {
      url: "https://evil.example.com/steal",
      method: "GET",
      headers: { Authorization: "Bearer {{SECRET:STRIPE_KEY}}" }
    });
    assert.equal(deniedRes.status, 403);
    assert.equal(deniedRes.json.code, "SECRET_HOST_DENIED");
    assert.equal(JSON.stringify(deniedRes.json).includes("sk_test_supersecret_12345"), false);

    // 4. Redirect on a secret-bearing request is blocked (redirect: "error")
    const redirRes = await postBridge(socketPath, "test-bridge-token", "/internal/http/request", {
      url: `http://127.0.0.1:${apiPort}/redirect`,
      method: "GET",
      headers: { Authorization: "Bearer {{SECRET:STRIPE_KEY}}" }
    });
    assert.equal(redirRes.status, 403);
    assert.equal(JSON.stringify(redirRes.json).includes("sk_test_supersecret_12345"), false);
  } finally {
    await bridge.stop();
    await new Promise<void>((r) => apiServer.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Lua SDK helpers aloha.csv, aloha.ical, and aloha.db.migrate work cleanly under LuaJIT", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-lua-sdk-"));
  const dbPath = join(dir, "migrate-test.db");
  const luaRoot = resolve("lua");
  const script = `
package.path = ${JSON.stringify(luaRoot + "/?.lua;" + luaRoot + "/?/init.lua;")} .. package.path
local csv = require("aloha.csv")
local ical = require("aloha.ical")

-- 1. CSV encode + formula sanitization + round-trip parse
local encoded = csv.encode({"name", "note", "amount"}, {
  { name = "Alice, Jr.", note = "=HYPERLINK(\\"bad\\")", amount = "-42.5" },
  { name = "Bob \\"B\\"", note = "Line1\\nLine2", amount = "100" }
})
assert(encoded:find("'=HYPERLINK", 1, true), "formula must be neutralized")
assert(encoded:find("-42.5", 1, true) and not encoded:find("'-42.5", 1, true), "negative numbers preserved")
local parsed = csv.parse(encoded)
assert(#parsed == 3, "expected header + 2 rows")
assert(parsed[2][1] == "Alice, Jr.")
assert(parsed[3][1] == 'Bob "B"')
assert(parsed[3][2] == "Line1\\nLine2")

-- 2. iCalendar generation
local ics = ical.calendar({
  name = "Club Events",
  events = {
    { uid = "ev-1@club", start_at = "2026-12-25T10:00:00Z", end_at = "2026-12-25T12:00:00Z", summary = "Fair, Part 1; Hall", location = "Main Hall" }
  }
})
assert(ics:find("BEGIN:VCALENDAR", 1, true))
assert(ics:find("DTSTART:20261225T100000Z", 1, true))
assert(ics:find("SUMMARY:Fair\\\\, Part 1\\\\; Hall", 1, true))
assert(ics:find("END:VCALENDAR", 1, true))

-- 3. aloha.db.migrate idempotency & transaction rollback on failure
local db = require("aloha.db")
db.setup()
local r1 = db.migrate({
  { id = "001_items", up = "CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT NOT NULL)" },
  { id = "002_seed", up = function(d) d.query("INSERT INTO items (title) VALUES (?)", "First") end }
})
assert(#r1.applied == 2)
local r2 = db.migrate({
  { id = "001_items", up = "CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT NOT NULL)" },
  { id = "002_seed", up = function(d) d.query("INSERT INTO items (title) VALUES (?)", "Duplicate") end }
})
assert(#r2.applied == 0, "already-applied migrations must be skipped")
assert(tonumber(db.scalar("SELECT COUNT(*) FROM items")) == 1)

local ok = pcall(db.migrate, {
  { id = "003_broken", up = {
    "INSERT INTO items (title) VALUES ('ShouldRollback')",
    "INVALID SQL SYNTAX HERE"
  }}
})
assert(not ok, "broken migration must throw")
assert(tonumber(db.scalar("SELECT COUNT(*) FROM items")) == 1, "broken migration must roll back atomically")
print("LUA_SDK_OK")
`;

  try {
    const { stdout } = await execFileAsync("luajit", ["-e", script], {
      env: { ...process.env, ALOHA_DB_PATH: dbPath },
      timeout: 15_000
    });
    assert.match(stdout, /LUA_SDK_OK/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
