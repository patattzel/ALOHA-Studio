import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import { isAcpPermissionAllowed } from "../src/server/agents/acp-adapter.js";
import { gather } from "../src/server/agents/research.js";
import { inspectArchive } from "../src/server/agents/site-source.js";
import { BridgeServer } from "../src/server/bridges/bridge-server.js";
import { MailService } from "../src/server/bridges/mail-service.js";
import { EventsDb } from "../src/server/db/events-db.js";
import { SecretVault } from "../src/server/security/vault.js";
import { DataInspector } from "../src/server/data-inspector.js";
import { DatabaseSync } from "node:sqlite";
import { SelfHealService } from "../src/server/loops/self-heal.js";
import { mountMcp } from "../src/server/mcp.js";
import { Quality } from "../src/server/quality.js";
import { LlmProxyServer } from "../src/server/security/llm-proxy.js";
import { pinnedOptions, ssrfSafeFetch } from "../src/server/security/ssrf.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { resolve, promise };
}

async function listen(server: net.Server) {
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return (server.address() as net.AddressInfo).port;
}

test("Approved addresses survive dual-stack fallback without resolving the hostname again", async () => {
  const server = http.createServer((req, res) => res.end(req.headers.host));
  const port = await listen(server);
  try {
    const url = new URL("http://upstream.invalid:" + port);
    const options = pinnedOptions({ url, resolvedIps: ["::1", "127.0.0.1"], allowedByAllowlist: false });
    const host = await new Promise<string>((resolve, reject) => {
      http
        .get(url, options, (res) => {
          let body = "";
          res
            .on("data", (chunk) => (body += chunk))
            .on("end", () => resolve(body))
            .on("error", reject);
        })
        .on("error", reject);
    });
    assert.equal(host, url.host);
    assert.throws(() => pinnedOptions({ url, resolvedIps: [], allowedByAllowlist: false }));
    await assert.rejects(ssrfSafeFetch(url.href, { maxBytes: 1e10 }), /Invalid fetch limits/);
    await assert.rejects(ssrfSafeFetch(url.href, { timeoutMs: Infinity }), /Invalid fetch limits/);
  } finally {
    server.close();
  }
});

test("Inference proxy checks routes and models, reserves spend, streams usage and refuses redirects", async () => {
  const called = deferred();
  const release = deferred();
  let calls = 0;
  const amounts: number[] = [];
  const server = http.createServer(async (req, res) => {
    ++calls;
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const input = JSON.parse(Buffer.concat(parts).toString());
    if (input.test === "hold") {
      called.resolve();
      await release.promise;
    }
    if (input.test === "redirect") return res.writeHead(302, { location: "/different" }).end();
    if (input.test === "large")
      return res.writeHead(200, { "content-length": 20 * 1024 * 1024 }).end("too large");
    if (input.stream) {
      res.setHeader("content-type", "text/event-stream");
      res.write('data: {"response":{"usage":{"input_tokens":100,');
      return res.end('"output_tokens":50}}}\n\n');
    }
    res.end(JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  });
  const url = "http://127.0.0.1:" + (await listen(server));
  const proxy = new LlmProxyServer({
    vault: { getSecret: () => "test" },
    upstreamBaseUrl: { openai: url, anthropic: url, gemini: url },
    getDynamicUpstreams: () => ({ custom: url }),
    onUsageRecorded: (event) => {
      amounts.push(event.costUsd);
    }
  });
  await proxy.start();
  const send = async (path: string, data: object, provider = "openai", method = "POST", limit = 2) => {
    const token = proxy.mintRunToken({ provider, runId: "test", model: "gpt-4.1", dailyCapUsd: limit });
    const options = {
      method,
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(5000)
    };
    return await fetch(proxy.getBaseUrl() + path, options);
  };
  try {
    const path = "/openai/v1/chat/completions",
      sample = { model: "gpt-4.1" };
    assert.equal((await send(path, { model: "other" })).status, 403);
    assert.equal((await send(path, { ...sample, models: ["other"] })).status, 403);
    assert.equal((await send("/gemini/v1beta/models/other:generateContent", {}, "gemini")).status, 403);
    assert.equal((await send("/gemini/v1beta/models/other:batchGenerateContent", {}, "gemini")).status, 400);
    assert.equal((await send("/anthropic/v1/messages/batches", sample, "anthropic")).status, 400);
    assert.equal((await send(path, sample, "openai", "DELETE")).status, 400);
    assert.equal((await send(path, sample, "custom")).status, 403);
    assert.equal(calls, 0);
    const first = send(path, { ...sample, test: "hold" }, "openai", "POST", 0.05);
    await Promise.race([
      called.promise,
      first.then(() => {
        throw Error("Expected upstream call");
      })
    ]);
    assert.equal((await send(path, sample, "openai", "POST", 0.05)).status, 429);
    release.resolve();
    assert.equal((await first).status, 200);
    const sse = await send(path, { ...sample, stream: true });
    assert.match(await sse.text(), /input_tokens/);
    assert.deepEqual(amounts, [0.0006, 0.0006]);
    assert.equal((await send(path, { ...sample, test: "redirect" })).status, 502);
    assert.equal((await send(path, { ...sample, test: "large" })).status, 502);
    assert.equal(calls, 4);
  } finally {
    release.resolve();
    await proxy.stop();
    server.close();
  }
});

test("Custom LLM requests require an explicit host before any secret lookup", async () => {
  let calls = 0;
  const secrets: string[] = [];
  const server = http.createServer((req, res) => {
    ++calls;
    res.end(JSON.stringify({ authenticated: req.headers.authorization === "Bearer fixture" }));
  });
  const url = "http://127.0.0.1:" + (await listen(server));
  const fixed = { openai: url, custom: "" };
  const proxy = new LlmProxyServer({
    vault: { getSecret(name) { secrets.push(name); return "fixture"; } },
    upstreamBaseUrl: fixed,
    getDynamicUpstreams: () => ({ custom: "   " })
  });
  try {
    await proxy.start();
    const token = proxy.mintRunToken({provider: "custom", model: "local", runId: "test", dailyCapUsd: 1});
    const send = () => fetch(proxy.getBaseUrl() + "/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({model: "local"}),
      signal: AbortSignal.timeout(5000)
    });
    const missing = await send();
    assert.equal(missing.status, 503);
    assert.equal((await missing.json()).error.type, "configuration_error");
    assert.equal(calls, 0);
    assert.deepEqual(secrets, []);
    fixed.custom = url;
    const configured = await send();
    assert.equal(configured.status, 200);
    assert.deepEqual(await configured.json(), { authenticated: true });
    assert.equal(calls, 1);
    assert.deepEqual(secrets, ["CUSTOM_API_KEY"]);
  } finally {
    await proxy.stop();
    server.close();
  }
});

test("ACP approves only recognised local file requests", () => {
  const root = mkdtempSync(join(tmpdir(), "acp-review-"));
  try {
    symlinkSync(tmpdir(), join(root, "shortcut"));
    const allow = (rawInput: unknown, kind = "edit", title = "Edit file") =>
      isAcpPermissionAllowed({ toolCall: { rawInput, kind, title, locations: [{ path: "app.lua" }] } }, root);
    assert(allow({ TargetFile: "views/index.etlua" }));
    assert(!allow({ file_path: "../outside" }));
    assert(!allow({ file_path: "shortcut/target" }));
    assert(!allow({ arguments: { command: "not a file edit" } }));
    assert(!allow({ path: "app.lua" }, "execute"));
    assert(!allow({ path: "app.lua" }, "edit", "Run command"));
    assert(!isAcpPermissionAllowed({ toolCall: { kind: "edit" } }, root));
    assert(!isAcpPermissionAllowed(null, root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Bridge limits resource requests and restores scheduled entries", async () => {
  const root = mkdtempSync(join(tmpdir(), "bridge-"));
  const socketPath = join(root, "bridge.sock");
  const bridge = new BridgeServer({
    socketPath,
    initialCronJobs: [{ name: "plan", path: "/cron", schedule: "0 * * * *", createdAt: "2026" }]
  });
  assert.equal(bridge.getCronJob("plan")?.path, "/cron");
  const post = (path: string, body: object) =>
    new Promise<number>((resolve, reject) => {
      const req = http.request(
        { socketPath, path, method: "POST", headers: { "x-aloha-bridge-token": bridge.getToken() } },
        (res) => {
          res.resume();
          resolve(res.statusCode!);
        }
      );
      req.on("error", reject);
      req.end(JSON.stringify(body));
    });
  await bridge.start();
  try {
    assert.equal(await post("/internal/auth/rate-limit", { key: "demo", cost: 1e10, limit: 1e10 }), 400);
    assert.equal(
      await post("/internal/http/request", { url: "https://example.invalid", timeoutMs: 1e7 }),
      400
    );
    assert.equal(
      await post("/internal/http/request", { url: "https://example.invalid", maxBytes: 1e9 }),
      400
    );
  } finally {
    await bridge.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("SMTP handles an immediate greeting and keeps AUTH LOGIN parameters out of error logs", async () => {
  const traces: string[] = [];
  const server = net.createServer((s) => {
    s.write("220 ready\r\n");
    s.setEncoding("utf8");
    s.on("data", (line) => {
      const cmd = line.toString().trim();
      if (cmd.startsWith("EHLO ")) s.write("250 AUTH LOGIN\r\n");
      else if (cmd === "AUTH LOGIN" || cmd === Buffer.from("user").toString("base64"))
        s.write("334 next\r\n");
      else s.write("535 Invalid " + cmd + "\r\n");
    });
  });
  const mail = new MailService({
    env: {},
    smtpServer: "127.0.0.1",
    smtpPort: await listen(server),
    smtpFrom: "qa@example.invalid",
    smtpUsername: "user",
    smtpPassword: "synthetic",
    smtpTimeoutMs: 1500,
    logger: (r) => {
      traces.push(JSON.stringify(r));
    }
  });
  try {
    const response = await mail.sendMail({ to: "test@example.invalid", subject: "mail", text: "body" });
    assert.equal(response.status, "failed");
    assert.match(traces.join(""), /535/);
    assert(!JSON.stringify([traces, response]).includes(Buffer.from("synthetic").toString("base64")));
  } finally {
    server.close();
  }
});

test("IMAP inbound delivery honours literal labels and leaves failed webhooks unread", async () => {
  let seen = 0;
  const header = "From: qa@example.invalid\r\nSubject: Test\r\n";
  const server = net.createServer((s) => {
    s.write("* OK\r\n");
    s.setEncoding("utf8");
    s.on("data", (chunk) => {
      for (const line of chunk.toString().trim().split("\r\n")) {
        const tag = line.split(" ")[0];
        if (line.includes("UID SEARCH")) s.write("* SEARCH 40 41\r\n");
        if (line.includes("UID FETCH"))
          s.write(
            "* 1 FETCH (BODY[TEXT] {4}\r\nText BODY[HEADER.FIELDS (FROM SUBJECT)] {" +
              header.length +
              "}\r\n" +
              header +
              ")\r\n"
          );
        if (line.includes("UID STORE")) {
          ++seen;
          assert.match(line, /STORE 41 /);
        }
        s.write(tag + " OK\r\n");
      }
    });
  });
  const mail = new MailService({
    env: {},
    imapServer: "127.0.0.1",
    imapPort: await listen(server),
    imapUsername: "qa",
    imapPassword: "test",
    smtpTimeoutMs: 2000
  });
  let deliveries = 0;
  mail.dispatchInboundWebhook = async (_path, payload) => {
    assert.equal(payload.subject, "Test");
    assert.equal(payload.text, "Text");
    return { id: "local", ok: ++deliveries === 2 };
  };
  try {
    const messages = await mail.pollImapOnce("local");
    assert.equal(messages.length, 1);
    assert.equal(deliveries, 2);
    assert.equal(seen, 1);
  } finally {
    server.close();
  }
});

test("IMAP does not hang on a silent socket after connect", async () => {
  const server = net.createServer((s) => s.resume());
  const mail = new MailService({
    env: {},
    imapServer: "127.0.0.1",
    imapPort: await listen(server),
    imapUsername: "qa",
    imapPassword: "test",
    smtpTimeoutMs: 250
  });
  try {
    await assert.rejects(mail.pollImapOnce(), /timed out/);
  } finally {
    server.close();
  }
});

test("Profile cache follows external rotations, and async password changes invalidate sessions", async () => {
  const root = mkdtempSync(join(tmpdir(), "profile-review-"));
  try {
    const path = join(root, "vault.enc");
    const v = new SecretVault(path);
    const other = new SecretVault(path);
    v.setSecret("example", "first");
    assert.equal(v.getSecret("example"), "first");
    assert.equal(v.getSecret("example"), "first");
    other.setSecret("example", "later");
    assert.equal(v.getSecret("example"), "later");
    other.deleteSecret("example");
    assert.equal(v.getSecret("example"), null);
    const sqlite = join(root, "app.db");
    const db = new DatabaseSync(sqlite);
    try {
      db.exec(
        "CREATE TABLE _aloha_users(id INTEGER PRIMARY KEY,email TEXT,display_name TEXT,role TEXT,email_verified INTEGER,disabled INTEGER,created_at TEXT,last_login_at TEXT,password_hash TEXT); CREATE TABLE _aloha_sessions(user_id INTEGER)"
      );
      const users = new DataInspector(sqlite);
      const user = await users.createAppUser({
        email: "qa@example.invalid",
        password: "local-demo",
        displayName: "test",
        role: "member"
      });
      const current = () =>
        db.prepare("SELECT password_hash FROM _aloha_users WHERE id=?").get(user.id)?.password_hash;
      const before = current();
      assert.match(String(before), /^scrypt\$/);
      db.prepare("INSERT INTO _aloha_sessions VALUES(?)").run(user.id);
      await users.updateAppUser(user.id, { newPassword: "qa-demo-password" });
      assert.notEqual(current(), before);
      assert.equal(db.prepare("SELECT * FROM _aloha_sessions").all().length, 0);
    } finally {
      db.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MCP rejects malformed bearer metadata and responds to parse errors with JSON-RPC", async () => {
  const db = new EventsDb(":memory:");
  const quality = new Quality(db);
  assert.equal(quality.preferences().protectFlows, true);
  db.setSetting("quality.bearer", "wrong length");
  assert.equal(quality.authorized("Bearer example"), false);
  const auth = "Bearer " + quality.rotate(true);
  const app = express();
  mountMcp(app, { quality } as Parameters<typeof mountMcp>[1]);
  const server = http.createServer(app);
  const url = "http://127.0.0.1:" + (await listen(server)) + "/_studio/mcp";
  try {
    const reply = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: auth },
      body: "{"
    });
    assert.equal(reply.status, 400);
    assert.deepEqual(await reply.json(), {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" }
    });
  } finally {
    server.close();
    db.close();
  }
});

test("An interrupted rollback stays tripped and keeps the workspace reserved until completion", async () => {
  const db = new EventsDb(":memory:");
  const waiting = deferred();
  const release = deferred();
  let repairs = 0;
  const heal = new SelfHealService({
    eventsDb: db,
    broadcast: () => {},
    getSiteConfig: () => ({
      publishedCommitSha: "example",
      agentConfig: { autoHealEnabled: false, builderModel: "test" }
    }),
    orchestrator: {
      enqueueRun: async () => {
        ++repairs;
        return { ok: false };
      },
      withWorkspaceLock: async (f: () => Promise<void>) => f()
    },
    timeMachine: {
      isCleanCheckpoint: async () => true,
      restoreCheckpoint: async () => {
        waiting.resolve();
        await release.promise;
        throw Error("interrupted");
      }
    }
  } as unknown as ConstructorParameters<typeof SelfHealService>[0]);
  try {
    const example = {
      source: "drill" as const,
      route: "/demo",
      statusCode: 500,
      errorClass: "demo",
      message: "demo",
      simulateHealFailure: true
    };
    await heal.reportError({ ...example, source: "lua", simulateHealFailure: false });
    assert.equal(repairs, 0);
    await heal.reportError(example);
    await heal.reportError(example);
    const tripping = heal.reportError(example);
    await Promise.race([
      waiting.promise,
      tripping.then(() => {
        throw Error("Expected rollback");
      })
    ]);
    const blocked = await heal.reportError({ ...example, route: "/other" });
    assert.equal(blocked.healed, false);
    assert.equal(repairs, 3);
    release.resolve();
    const outcome = await tripping;
    assert(outcome.circuitTripped);
    assert.equal(outcome.event.circuitState, "tripped");
    assert.equal((await heal.reportError(example)).event.circuitState, "tripped");
    await heal.reportError({ ...example, route: "/other" });
    assert.equal(repairs, 4);
  } finally {
    release.resolve();
    db.close();
  }
});

test("The archive text budget skips a large entry and still includes later small pages", async () => {
  const input = execFileSync("python3", [
    "-c",
    [
      "import io,sys,zipfile",
      "out=io.BytesIO()",
      "with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as z:",
      " z.writestr('index.html','<h1>Start</h1>')",
      " for i in range(8): z.writestr(str(i)+'.html',b'\\0'*(512*1024))",
      " z.writestr('journey.html','<h1>Late small page</h1>')",
      "sys.stdout.buffer.write(out.getvalue())"
    ].join("\n")
  ]);
  assert.match((await inspectArchive(input)).reference, /Late small page/);
});

test(
  "Lua SDK preserves sparse transaction returns and protects login links, bridge fields and subdirectories",
  { skip: !process.env.CI && !!spawnSync("luajit", ["-v"]).error },
  () => {
    const root = mkdtempSync(join(tmpdir(), "sdk-review-"));
    try {
      const out = execFileSync(
        "luajit",
        [
          "-e",
          [
            'package.path = "./lua/?.lua;./lua/?/init.lua;" .. package.path',
            'local db=require("aloha.db")',
            "db.setup()",
            'local function run() return db.transaction(function() return db.transaction(function() return nil,"reason",nil end) end) end',
            'assert(select("#",run())==3)',
            'local a,b=run(); assert(a==nil and b=="reason")',
            'local util=require("aloha.util")',
            'assert(not pcall(util.external_base_url,{headers={host="example.invalid"}}))',
            'local auth=require("aloha.auth")',
            "local ok,err=pcall(auth.install,{})",
            'assert(not ok and tostring(err):find("ALOHA_SESSION_SECRET",1,true))',
            'local bridge=require("aloha.bridge")',
            'for _,arg in ipairs({{"GET\\r","/","ok"},{"GET","/x\\n","ok"},{"GET","/","bad\\r"}}) do',
            'local _,why=bridge.request(arg[1],arg[2],nil,{token=arg[3],socket_path="unused"})',
            'assert(why=="invalid bridge request fields")',
            "end",
            "bridge.is_configured=function() return true end",
            "bridge.post=function() return {allowed=false,retryAfterMs=1999} end",
            'local allowed,retry=auth.check_rate_limit("demo"); assert(not allowed and retry==2)',
            'bridge.post=function() return nil,"offline" end',
            'assert(not auth.check_rate_limit("demo"))',
            'local storage=require("aloha.storage")',
            'util.random_hex=function() return "abc" end',
            'local uploaded=assert(storage.save_upload("foo...bar.pdf",{subdir="files",content="data"}))',
            'assert(uploaded.safe_name=="foo.bar.pdf")',
            'assert(storage.read_file(uploaded.relative_path)=="data")',
            'assert(not storage.save_upload("bad.pdf",{subdir="../outside", content="test"}))',
            'print("ok")'
          ].join("\n")
        ],
        {
          env: {
            ...process.env,
            ALOHA_SESSION_SECRET: "",
            ALOHA_LIVE_ORIGIN: "",
            ALOHA_UPLOADS_DIR: root,
            ALOHA_DB_PATH: join(root, "test.db")
          },
          timeout: 15000
        }
      );
      assert.match(out.toString(), /ok/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
);

test("Rendered sources each get an offline context with fresh page state", async () => {
  const urls = ["https://one.invalid/demo", "https://two.invalid/demo"];
  const result = await gather(
    { mode: "report", query: "", language: "en", render: true, urls },
    () => {},
    async (url) => ({
      status: 200,
      headers: { "content-type": "text/html" },
      body:
        '<body><script>document.body.textContent = (window.name || "Fresh") + " "' +
        ' + "' +
        new URL(url).hostname +
        ' " + "Readable text. ".repeat(10); window.name="prior";</script></body>'
    })
  );
  assert.equal(result.found.length, 2);
  for (const source of result.found) assert.match(source.text, /^Fresh /);
});
