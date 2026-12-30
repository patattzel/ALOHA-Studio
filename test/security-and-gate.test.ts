import { parseOpenRestyErrorLine } from "../src/server/runtime/openresty-manager.js";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BridgeServer } from "../src/server/bridges/bridge-server.js";
import { MailService } from "../src/server/bridges/mail-service.js";
import { serializeCsv } from "../src/server/data-inspector.js";
import { LlmProxyServer } from "../src/server/security/llm-proxy.js";
import { validateAppDirectory, validateSingleFileContent } from "../src/server/security/lua-gate.js";
import { SsrfBlockedError, ssrfSafeFetch, validateOutboundUrl } from "../src/server/security/ssrf.js";
import { StudioAuth } from "../src/server/security/studio-auth.js";
import {
  SecretVault,
  exportEncryptedAiProfile,
  importEncryptedAiProfile
} from "../src/server/security/vault.js";
import { TimeMachine } from "../src/server/versioning/time-machine.js";

test("SecretVault encrypts with AES-256-GCM and exports/imports AI profile securely", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-vault-"));
  try {
    const vault = new SecretVault({
      vaultPath: join(dir, "vault.enc"),
      masterKeyPath: join(dir, ".master.key")
    });
    vault.setSecret("OPENAI_API_KEY", "sk-test-secret-12345");
    vault.setSecret("ANTHROPIC_API_KEY", "sk-ant-secret-67890");

    assert.equal(vault.getSecret("OPENAI_API_KEY"), "sk-test-secret-12345");
    assert.equal(vault.listSecrets().length, 2);

    const bundle = await exportEncryptedAiProfile("correct-horse-battery", {
      agentConfig: {
        adapter: "direct-llm",
        provider: "openai",
        builderModel: "gpt-4.1",
        guardModel: "gpt-4.1-mini",
        autoReviewEnabled: true,
        autoHealEnabled: true
      },
      dailyBudgetUsd: 3.5,
      allowedInternalHosts: ["ollama.cloudron.local:11434"],
      secrets: vault.getAllSecretsMap()
    });

    assert.ok(!bundle.includes("sk-test-secret-12345"));
    await assert.rejects(() => importEncryptedAiProfile("wrong-passphrase", bundle));

    const imported = await importEncryptedAiProfile("correct-horse-battery", bundle);
    assert.equal(imported.dailyBudgetUsd, 3.5);
    assert.equal(imported.secrets.OPENAI_API_KEY, "sk-test-secret-12345");
    assert.deepEqual(imported.allowedInternalHosts, ["ollama.cloudron.local:11434"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SSRF guard blocks private/loopback/metadata IPs and redirects while allowing explicit allowlist", async () => {
  for (const blocked of [
    "http://127.0.0.1:8080/secret",
    "http://10.0.0.1/admin",
    "http://172.18.0.5/cloudron",
    "http://192.168.1.10/router",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]:3000/",
    "http://[::ffff:127.0.0.1]/",
    "http://[fc00::1]/"
  ]) {
    await assert.rejects(
      () => validateOutboundUrl(blocked, []),
      (err: unknown) => err instanceof SsrfBlockedError
    );
  }

  // Start local server and test redirect bypass + allowlist
  const srv = http.createServer((req, res) => {
    if (req.url === "/redirect-local") {
      res.writeHead(302, { Location: "http://127.0.0.1:9999/internal" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as { port: number };
  const hostPort = `127.0.0.1:${addr.port}`;

  try {
    // Redirect target not in allowlist must be blocked even if hop 1 was allowed
    await assert.rejects(
      () => ssrfSafeFetch(`http://${hostPort}/redirect-local`, {}, [hostPort]),
      SsrfBlockedError
    );

    // Direct request in explicit allowlist works
    const res = await ssrfSafeFetch(`http://${hostPort}/ok`, {}, [hostPort]);
    assert.equal(res.status, 200);
    assert.match(res.body, /"ok":true/);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test("LuaGate passes valid code rapidly and blocks bytecode, syntax errors, and Safe Mode primitives", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-gate-"));
  try {
    mkdirSync(join(dir, "views"), { recursive: true });
    mkdirSync(join(dir, "static", "css"), { recursive: true });
    writeFileSync(
      join(dir, "app.lua"),
      `local lapis = require("lapis")\nlocal app = lapis.Application()\napp:get("/", function() return "Hello ALOHA" end)\nreturn app\n`
    );
    writeFileSync(
      join(dir, "views", "index.etlua"),
      `<h1><%= title %></h1>\n<p>Welcome</p>\n`
    );
    writeFileSync(
      join(dir, "static", "css", "theme.css"),
      `:root { --aloha-accent: #0f766e; }\n`
    );

    const validRes = await validateAppDirectory(dir, { safeMode: true });
    assert.equal(validRes.passed, true);
    assert.equal(validRes.blocks.length, 0);

    // Reject LuaJIT bytecode \x1bLJ
    const bytecode = Buffer.concat([Buffer.from([0x1b, 0x4c, 0x4a, 0x02]), Buffer.from("bad")]);
    writeFileSync(join(dir, "evil.lua"), bytecode);
    const bcRes = await validateAppDirectory(dir, { safeMode: true });
    assert.equal(bcRes.passed, false);
    assert.ok(bcRes.blocks.some((b) => b.code === "LUAJIT_BYTECODE"));
    rmSync(join(dir, "evil.lua"));

    // Reject Safe Mode forbidden primitives & syntax issues
    const badOs = await validateSingleFileContent(
      "bad.lua",
      `local x = os.execute("id")\nreturn x\n`,
      { safeMode: true }
    );
    assert.equal(badOs.passed, false);

    const badFfi = await validateSingleFileContent(
      "ffi.lua",
      `local ffi = require("ffi")\nreturn ffi\n`,
      { safeMode: true }
    );
    assert.equal(badFfi.passed, false);

    const badSql = await validateSingleFileContent(
      "sql.lua",
      `local db = require("lapis.db")\ndb.query("SELECT * FROM users WHERE name = " .. name)\n`,
      { safeMode: true }
    );
    assert.equal(badSql.passed, false);

    const badEtlua = await validateSingleFileContent(
      "views/bad.etlua",
      `<p><%- user_bio %></p>\n`,
      { safeMode: true }
    );
    assert.equal(badEtlua.passed, false);

    const brokenSyntax = await validateSingleFileContent(
      "broken.lua",
      `local function oops(\n`,
      { safeMode: true }
    );
    assert.equal(brokenSyntax.passed, false);

    // Warn (not block) on CDN & hardcoded hex outside theme.css
    const warnCheck = await validateSingleFileContent(
      "views/cdn.etlua",
      `<script src="https://cdn.example.com/lib.js"></script><div style="color:#ff0000"><%= ok %></div>`,
      { safeMode: true }
    );
    assert.equal(warnCheck.passed, true);
    assert.ok(warnCheck.warnings.length >= 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Safe Mode distinguishes fixed SQL and bound LIKE patterns from dynamic SQL", async () => {
  const check = (source: string) => validateSingleFileContent("app.lua", source, { safeMode: true });
  for (const source of [
    'db.query("SELECT * " .. "FROM users WHERE id = ?", id)',
    'local sql = ([[SELECT * ]] .. ([=[FROM users ]=] .. "WHERE name LIKE ?"))\nreturn db.query(sql, "%" .. term .. "%")',
    'db.select("* FROM users " .. -- comment\n "WHERE name LIKE ?", "%" .. term .. "%")',
    'db.query("SELECT ? AS name", prefix .. name)',
    'db.query("SELECT 1" .. " AS n")\ndb.query("SELECT 2")'
  ]) {
    assert.deepEqual((await check(source)).blocks, [], source);
  }
  for (const source of [
    'db.query("SELECT * " .. "FROM users WHERE id = " .. id)',
    'db.query("SELECT * FROM " .. ("users_%s"):format(name))',
    'db.query(("SELECT " .. " %s"):format(name))',
    'db["select"]([[* FROM users WHERE name = ]] .. self.params.name)',
    'local sql = "SELECT " .. name\nlocal alias = (sql)\ndb.query((alias), id)',
    'local sql = "SELECT " .. name\nreturn db.query(sql)',
    'local sql = "SELECT * FROM users"\nsql = sql .. filter\nreturn db.query(sql)',
    'local sql = "SELECT " .. name\nif sorted then sql = "SELECT " .. "name FROM users" end\nreturn db.query(sql)'
  ]) {
    const { blocks } = await check(source);
    assert.deepEqual(blocks.map(b => b.code), ["RAW_SQL_CONCAT"], source);
    assert.match(blocks[0].message, /WHERE id = \?/);
  }
});

test("LlmProxyServer injects Vault credentials for ephemeral tokens and enforces budget cap", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-proxy-"));
  let observedAuthHeader: string | undefined;
  const mockUpstream = http.createServer((req, res) => {
    observedAuthHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "ok" } }],
        usage: { prompt_tokens: 1000, completion_tokens: 500 }
      })
    );
  });
  await new Promise<void>((resolve) => mockUpstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = (mockUpstream.address() as { port: number }).port;

  let totalSpend = 0;
  const vault = new SecretVault({ vaultPath: join(dir, "vault.enc"), masterKeyPath: join(dir, ".key") });
  vault.setSecret("OPENAI_API_KEY", "sk-real-vault-key-999");

  const proxy = new LlmProxyServer({
    vault,
    upstreamBaseUrl: { openai: `http://127.0.0.1:${upstreamPort}` },
    getDailySpendUsd: () => totalSpend,
    onUsageRecorded: (ev) => {
      totalSpend += ev.costUsd;
    }
  });
  await proxy.start();

  try {
    const runToken = proxy.mintRunToken({
      runId: "run-1",
      provider: "openai",
      model: "gpt-4.1",
      dailyCapUsd: 1.0
    });

    const okRes = await fetch(`${proxy.getBaseUrl()}/openai/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${runToken}` },
      body: JSON.stringify({ model: "gpt-4.1", messages: [{ role: "user", content: "hi" }] })
    });
    assert.equal(okRes.status, 200);
    assert.equal(observedAuthHeader, "Bearer sk-real-vault-key-999");
    assert.ok(!observedAuthHeader?.includes(runToken));
    assert.ok(totalSpend > 0);

    const conflicting = await fetch(proxy.getBaseUrl()+"/openai/v1/chat/completions", {
      method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+runToken},
      body:JSON.stringify({model:"gpt-4.1",max_output_tokens:1,max_tokens:1000000})
    });
    assert.equal(conflicting.status,429);
    // Exhaust budget and ensure 429 enforcement
    totalSpend = 1.5;
    const capRes = await fetch(`${proxy.getBaseUrl()}/openai/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${runToken}` },
      body: JSON.stringify({ model: "gpt-4.1", messages: [{ role: "user", content: "hi" }] })
    });
    assert.equal(capRes.status, 429);

    proxy.revokeRunToken(runToken);
    const revokedRes = await fetch(`${proxy.getBaseUrl()}/openai/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${runToken}` },
      body: JSON.stringify({ model: "gpt-4.1", messages: [] })
    });
    assert.equal(revokedRes.status, 401);
  } finally {
    await proxy.stop();
    await new Promise<void>((resolve) => mockUpstream.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("BridgeServer handles scrypt auth hashing, rate limits, mail logging, and cron registration", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-bridge-"));
  const mailLogs: Array<{ subject: string; status: string }> = [];
  const mailService = new MailService({
    env: {},
    logger: (rec) => {
      mailLogs.push({ subject: rec.subject, status: rec.status });
    }
  });
  const bridge = new BridgeServer({
    socketPath: join(dir, "bridge.sock"),
    bridgeToken: "secret-bridge-token",
    mailService
  });
  await bridge.start();

  const callBridge = (path: string, body: unknown, method = "POST") =>
    new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
      const payload = method === "GET" ? "" : JSON.stringify(body);
      const req = http.request(
        {
          socketPath: bridge.getSocketPath(),
          path,
          method,
          headers: {
            "x-aloha-bridge-token": "secret-bridge-token",
            ...(method !== "GET"
              ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) }
              : {})
          }
        },
        (res) => {
          let raw = "";
          res.on("data", (c) => (raw += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 500, json: JSON.parse(raw) }));
        }
      );
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });

  try {
    const hashRes = await callBridge("/internal/crypto/hash-password", { password: "StrongPassword123!" });
    assert.equal(hashRes.status, 200);
    assert.match(String(hashRes.json.hash), /^scrypt\$/);

    const verifyOk = await callBridge("/internal/crypto/verify-password", {
      password: "StrongPassword123!",
      hash: hashRes.json.hash
    });
    assert.equal(verifyOk.json.valid, true);

    const verifyBad = await callBridge("/internal/crypto/verify-password", {
      password: "wrong",
      hash: hashRes.json.hash
    });
    assert.equal(verifyBad.json.valid, false);

    // Rate limit 2 allowed, 3rd denied
    assert.equal((await callBridge("/internal/auth/rate-limit", { key: "login:u1", limit: 2, windowMs: 60000 })).json.allowed, true);
    assert.equal((await callBridge("/internal/auth/rate-limit", { key: "login:u1", limit: 2, windowMs: 60000 })).json.allowed, true);
    assert.equal((await callBridge("/internal/auth/rate-limit", { key: "login:u1", limit: 2, windowMs: 60000 })).json.allowed, false);

    const mailRes = await callBridge("/internal/mail/send", {
      to: "user@example.com",
      subject: "Reset Password",
      text: "Here is your reset link."
    });
    assert.equal(mailRes.status, 200);
    assert.equal(mailLogs[0]?.status, "logged_local");

    for (const path of ["/", "/login", "/_cron/../login", "/_cron/task?key=value"]) {
      const denied=await callBridge("/internal/cron/register",{name:"invalid",path,schedule:"0 8 * * 1"});
      assert.equal(denied.status,400);
    }
    const cronRes = await callBridge("/internal/cron/register", {
      name: "digest",
      schedule: "0 8 * * 1",
      path: "/_cron/digest"
    });
    assert.equal(cronRes.status, 200);
    const listRes = await callBridge("/internal/cron/list", {}, "GET");
    assert.equal((listRes.json.jobs as unknown[]).length, 1);
  } finally {
    await bridge.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("TimeMachine isolates .git outside appRepoDir and blocks ./ and symlink bypasses", async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-tm-sec-"));
  const repoDir = join(root, "app", "repo");
  const studioDir = join(root, "studio");
  const tm = new TimeMachine({
    appRepoDir: repoDir,
    publishedDir: join(root, "app", "published"),
    appDbPath: join(root, "app", "data", "app.db"),
    snapshotsDir: join(studioDir, "snapshots"),
    gitDir: join(studioDir, "app-repo.git"),
    templatesDir: join(process.cwd(), "templates"),
    vendorDir: join(process.cwd(), "vendor", "static"),
    luaSdkDir: join(process.cwd(), "lua")
  });
  try {
    await tm.initializeFromStarter({
      starterId: "blank",
      siteName: "Sec Test",
      safeMode: true,
      publishMode: "safe"
    });
    assert.equal(existsSync(join(repoDir, ".git")), false);
    assert.equal(existsSync(join(studioDir, "app-repo.git", "HEAD")), true);

    for (const bad of ["./.git/config", "./data/app.db", "../studio/vault.enc", ".git/hooks/pre-commit"]) {
      assert.throws(() => tm.resolveSafeRepoPath(bad));
    }

    writeFileSync(join(studioDir, "secret.txt"), "top-secret");
    symlinkSync(join(studioDir, "secret.txt"), join(repoDir, "leak.txt"));
    assert.throws(() => tm.resolveSafeRepoPath("leak.txt"));
    const listed = await tm.listEditableFiles();
    assert.equal(listed.some((f) => f.path === "leak.txt"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("LuaGate blocks symlinks, package.loaded.ffi, loadstring, and ngx.pipe in Safe Mode", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-gate-sec-"));
  const outsideFile = join(tmpdir(), `aloha-outside-${Date.now()}.lua`);
  writeFileSync(outsideFile, `return 1\n`);
  try {
    mkdirSync(join(dir, "views"), { recursive: true });
    writeFileSync(join(dir, "app.lua"), `return {}\n`);
    symlinkSync(outsideFile, join(dir, "linked.lua"));
    const symGate = await validateAppDirectory(dir, { safeMode: true });
    assert.equal(symGate.passed, false);
    assert.ok(symGate.blocks.some((b) => b.code === "SYMLINK_FORBIDDEN"));

    for (const evilSnippet of [
      `local x = package.loaded.ffi\nreturn x`,
      `local fn = loadstring("return 1", "@/usr/local/openresty/fake.lua")\nreturn fn()`,
      `local pipe = require("ngx.pipe")\nreturn pipe`
    ]) {
      const check = await validateSingleFileContent("evil.lua", evilSnippet, { safeMode: true });
      assert.equal(check.passed, false, `Expected LuaGate to block snippet: ${evilSnippet}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outsideFile, { force: true });
  }
});

test("LlmProxyServer blocks provider/route mismatches and path traversal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-proxy-sec-"));
  const vault = new SecretVault({ vaultPath: join(dir, "vault.enc"), masterKeyPath: join(dir, ".key") });
  vault.setSecret("ANTHROPIC_API_KEY", "sk-ant-real");
  const proxy = new LlmProxyServer({ vault });
  await proxy.start();
  try {
    const ollamaToken = proxy.mintRunToken({
      runId: "run-ollama",
      provider: "ollama",
      model: "llama3.2",
      dailyCapUsd: 1.0
    });
    const mismatchRes = await fetch(`${proxy.getBaseUrl()}/anthropic/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": ollamaToken },
      body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] })
    });
    assert.equal(mismatchRes.status, 403);

    const openaiToken = proxy.mintRunToken({
      runId: "run-openai",
      provider: "openai",
      model: "gpt-4.1",
      dailyCapUsd: 1.0
    });
    const orgRes = await fetch(`${proxy.getBaseUrl()}/openai/v1/%2e%2e/organizations`, {
      method: "GET",
      headers: { authorization: `Bearer ${openaiToken}` }
    });
    assert.equal(orgRes.status, 400);

    const rawTraversalStatus = await new Promise<number>((resolve, reject) => {
      const urlObj = new URL(proxy.getBaseUrl());
      const req = http.request(
        {
          hostname: urlObj.hostname,
          port: Number(urlObj.port),
          path: "/openai/v1/../chat/completions",
          method: "POST",
          headers: { authorization: `Bearer ${openaiToken}`, "content-type": "application/json" }
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on("error", reject);
      req.end("{}");
    });
    assert.equal(rawTraversalStatus, 400);
  } finally {
    await proxy.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("StudioAuth refuses passwordless dev login unless explicitly enabled and DataInspector sanitizes CSV", async () => {
  const authDisabled = new StudioAuth({ env: {} });
  assert.equal(authDisabled.isDevAuthEnabled(), false);
  await assert.rejects(() => authDisabled.loginWithDevAuth({ username: "admin" }));

  const authWithPw = new StudioAuth({ env: {}, devAuth: true, devPassword: "bootstrap-secret-pw" });
  await assert.rejects(() => authWithPw.loginWithDevAuth({ username: "admin" }));
  const ok = await authWithPw.loginWithDevAuth({ username: "admin", password: "bootstrap-secret-pw" });
  assert.equal(ok.user.username, "admin");

  const csv = serializeCsv(
    ["formula", "amount", "note"],
    [{ formula: "=CMD|' /C calc'!A0", amount: -42.5, note: "+1+1" }]
  );
  assert.match(csv, /^formula,amount,note\r?\n'=CMD\|/);
  assert.match(csv, /,-42\.5,'?\+1\+1/);
});

test("APP_ERROR retains Lua locations without forwarding nginx metadata or exception content", () => {
  const payload = { route: "/home?x=secret", file: "/repo/view.etlua", line: 42, message: "private value", error_class: "template_error" };
  const parsed = parseOpenRestyErrorLine(`[error] APP_ERROR ${JSON.stringify(payload)}, client: unix:, request: "GET /home?x=secret HTTP/1.1"`);
  assert.deepEqual(parsed, {
    source: "lua", route: "/home", statusCode: 500, errorClass: "template_error", message: "Lua exception at view.etlua:42"
  });
});
