import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { createAlohaPlatform } from "../src/server/index.js";
import { Kernbox } from "../src/server/runtime/kernbox.js";

const url = process.env.ALOHA_TEST_KERNBOX_URL;
const token = process.env.ALOHA_TEST_KERNBOX_TOKEN;

for (const mode of ["none", "local", "remote"]) {
  const vm = mode !== "none";
  test(mode === "local" ? "Unkernel checks the synthetic UI database and blocks failing releases" : vm ? "Kernbox runs SQL and Lua on the UI test DB and rejects failing releases" :
    "AI repairs blocked SQL and then a failing homepage before Turbo publishes", { skip: mode === "remote" ? !url : mode === "local" && !existsSync("vendor/alpine.erofs") }, async () => {
    const root = mkdtempSync(join(tmpdir(), "aloha-kb-"));
    const calls: string[] = [];
    const app = (bad: boolean) => `
local lapis = require("lapis")
local db = require("aloha").db
db.setup()
local app = lapis.Application()
db.query("CREATE TABLE IF NOT EXISTS entries (name TEXT UNIQUE)")
app:get("/", function(self)
  ${bad && !vm ? 'error("draft")' : ""}
  return '<form method="post"><input name="name"><button>Send</button></form>'
end)
app:post("/", function(self)
  db.query("INSERT INTO entries VALUES (?)", self.params.name)
  return "Saved " .. self.params.name
end)
return app`;
    let forceFailure = false;
    const fake = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      calls.push(body);
      const content = !vm && calls.length === 1
        ? app(false).replace('  db.query("INSERT INTO entries VALUES (?)", self.params.name)', [
            '  local sql = "INSERT INTO entries VALUES (" .. self.params.name .. ")"',
            '  db.query(sql)',
            '  db.select("* FROM entries WHERE name = " .. self.params.name)'
          ].join("\n"))
        : app(!vm && calls.length === 2);
      const files = [{ path: "app.lua", content }];
      if (vm) {
        files.push({ path: "ui-checks.json", content: JSON.stringify([{ path: "/", steps: [
          { fill: "input", value: "Row{{width}}" }, { click: "button" }, { text: "Saved Row{{width}}" }
        ] }]) });
        files.push({ path: "tests/kernbox.sql", content: `CREATE TEMP TABLE verify(n INT CHECK(n = 6));
          INSERT INTO verify SELECT count(*) FROM entries WHERE name IN ('Row320','Row375','Row390','Row430','Row768','Row1366');
          INSERT INTO verify SELECT 6-count(*) FROM sqlite_master WHERE name LIKE 'live_%';` });
        files.push({ path: "tests/kernbox.lua", content: 'assert(require("calc") == 42, "wrong calculation")' });
        files.push({ path: "calc.lua", content: forceFailure || calls.length === 1 ? "return 41" : "return 42" });
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: "Implement form", files }) } }] }));
    });
    await new Promise<void>(resolve => fake.listen(0, "127.0.0.1", resolve));
    const port = (fake.address() as import("node:net").AddressInfo).port;
    const env = { ...process.env, ALOHA_KERNBOX_URL: mode === "remote" ? url : "", ALOHA_KERNBOX_TOKEN: mode === "remote" ? token : "" };
    const platform = await createAlohaPlatform({ env, devAuth: true, studioPort: 0, livePort: 0,
      dataDir: root, runDir: join(root, "run"), llmUpstreamUrls: { openai: "http://127.0.0.1:" + port } });
    const db = new DatabaseSync(platform.timeMachine.options.appDbPath);
    try {
      db.exec("CREATE TABLE live_secret(s TEXT); INSERT INTO live_secret VALUES ('private')");
      platform.vault.setSecret("OPENAI_API_KEY", "sk-mock-only");
      const cfg = platform.eventsDb.getSiteConfig()!;
      cfg.publishMode = "turbo";
      cfg.agentConfig.autoReviewEnabled = false;
      platform.eventsDb.saveSiteConfig(cfg);
      const run = () => platform.orchestrator.enqueueRun({ trigger: "user-prompt", prompt: "Add a form" });
      const result = await run();
      assert.equal(result.ok, true, result.errorMessage);
      assert.equal(calls.length, vm ? 2 : 3);
      if (!vm) {
        assert.match(calls[0], /unquoted \? placeholders/);
        assert.match(calls[1], /app\.lua:13: Dynamic SQL concatenation at line 12/);
        assert.match(calls[1], /app\.lua:14: Dynamic SQL concatenation at line 14/);
      }
      assert.match(calls.at(-1)!, vm ? /wrong calculation/ : /homepage failed/);
      assert.doesNotMatch(calls.join(""), /live_secret/);
      assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='entries'").get()?.n, 0);
      assert.equal(existsSync(join(root, "app/checks/scratch")), false);
      assert.match(await (await fetch(platform.liveUrl)).text(), /Send/);
      const sha = result.checkpoint!.sha;
      if (vm) {
        forceFailure = true;
        const failure = await run();
        assert.equal(failure.ok, false);
        assert.match(failure.summary, /wrong calculation/);
        assert.equal(calls.length, 5);
      } else {
        Object.assign(env, { ALOHA_KERNBOX_REQUIRED: "1" });
        await assert.rejects(platform.timeMachine.publishCommit(sha, true), /Missing Kernbox/);
      }
      assert.equal(platform.eventsDb.getSiteConfig()?.publishedCommitSha, sha);
      assert.equal(db.prepare("SELECT s FROM live_secret").get()?.s, "private");
    } finally {
      db.close();
      fake.close();
      await platform.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("Kernbox rejects redirects, guest secrets and enabled networking before sending a bundle", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-api-"));
  let mode = "redirect";
  let deletions = 0;
  let uploads = 0;
  let redirects = 0;
  const api = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/unexpected") redirects++;
    if (req.method === "DELETE") deletions++;
    if (req.method === "PUT") uploads++;
    if (mode === "redirect" && req.url === "/api/instances") {
      res.writeHead(307, { location: "/unexpected" });
      return res.end();
    }
    if (req.url === "/api/instances") {
      const spec = JSON.parse(body);
      res.end(JSON.stringify({ instance: { ...spec, id: spec.name + "-12345", network: mode === "network" } }));
    } else res.end(JSON.stringify({ exitCode: 1 }));
  });
  try {
    await new Promise<void>(resolve => api.listen(0, "127.0.0.1", resolve));
    const port = (api.address() as import("node:net").AddressInfo).port;
    writeFileSync(join(dir, "kernbox.json"), JSON.stringify({ url: "http://127.0.0.1:" + port, token: "fake" }));
    const db = join(dir, "test.db");
    const archive = join(dir, "runtime.tar.gz");
    writeFileSync(db, "");
    writeFileSync(archive, "");
    writeFileSync(join(dir, "app.lua"), "return {}");
    const client = new Kernbox({}, archive, true, dir);
    await assert.rejects(new Kernbox({}, archive, false, dir).run(dir, db), /Invalid Kernbox origin/);
    await assert.rejects(client.run(dir, db), /Redirect refused/);
    mode = "network";
    await assert.rejects(client.run(dir, db), /isolation/);
    mode = "secrets";
    await assert.rejects(client.run(dir, db), /without secrets/);
    assert.equal(redirects, 0);
    assert.equal(uploads, 0);
    assert.equal(deletions, 2);
    assert.equal(existsSync(join(dir, ".kernbox-pending.json")), false);
  } finally {
    api.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
