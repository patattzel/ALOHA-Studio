import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { DataInspector } from "../src/server/data-inspector.js";
import { DataReview } from "../src/server/data-review.js";
import { EventsDb } from "../src/server/db/events-db.js";
import { openSqlite } from "../src/server/db/safe-sqlite.js";
import { StudioServer } from "../src/server/studio-server.js";
import { TimeMachine } from "../src/server/versioning/time-machine.js";

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "studio-data-review-"));
  const appRepoDir = join(root, "repo");
  const previewDbPath = join(root, "preview.db");
  const appDbPath = join(root, "live.db");
  const config = { accessMode: "public", safeMode: true, publishMode: "turbo" };
  const eventsDb = new EventsDb(":memory:");
  const owner = { authMode: "dev", id: "one", role: "admin" };
  mkdirSync(join(appRepoDir, "views"), { recursive: true });
  writeFileSync(join(appRepoDir, "views/index.etlua"), '<div id="first"><p>Repeated</p></div><p id="second">Repeated</p>');
  const tm = new TimeMachine({ appRepoDir, appDbPath, snapshotsDir: join(root, "snapshots") } as never);
  const modes: string[] = [];
  const tests: boolean[] = [];
  t.mock.method(tm, "listCheckpoints", async () => []);
  t.mock.method(tm, "isCleanCheckpoint", async () => true);
  t.mock.method(tm, "writeRepoFileChecked", async (opts: { publishMode: string }) => {
    modes.push(opts.publishMode);
    return { isPublished: opts.publishMode === "turbo" };
  });
  const studio = new StudioServer({
    host: "127.0.0.1", port: 0, toolsDir: root, webDistDir: root, eventsDb, previewDbPath, timeMachine: tm,
    dataInspector: new DataInspector(appDbPath), dataReview: new DataReview(tm, () => appRepoDir),
    getSiteConfig: () => config,
    studioAuth: { authenticateCookieHeader: () => owner, detectHttps: () => false, signPreviewToken: () => "preview" },
    selfHeal: { getHealthStatus: () => ({ state: "healthy" }), runPostCommitAutoReview: async () => {} },
    orchestrator: {
      isBusy: () => false, withWorkspaceLock: (work: () => unknown) => work(),
      testDraft: async (_r: boolean, _h: boolean, _e: string, draft: boolean) => { tests.push(draft); return "ok"; }
    }
  } as never);
  t.after(async () => {
    await studio.stop();
    eventsDb.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { port } = await studio.start();
  const request = (endpoint: string, body?: object, method = body ? "POST" : "GET", headers?: Record<string, string>) =>
    fetch("http://127.0.0.1:" + port + "/api/" + endpoint, {
      method, body: body && JSON.stringify(body), headers: { "content-type": "application/json", ...headers }
    });
  return { request, config, owner, tm, modes, tests, appRepoDir, previewDbPath, appDbPath, root };
}

test("Only admins access databases and mail or edit instructions, editor changes stay in drafts", async t => {
  const { request, owner, modes, tests, tm } = await fixture(t);
  for (const role of ["viewer", "editor"]) {
    owner.role = role;
    for (const path of ["data/users", "data/preview/users", "DATA/TABLES/", "data/review", "mail", "observability", "restore/status/demo"]) {
      assert.equal((await request(path)).status, 403, path);
    }
    for (const path of ["data/tables/any/rows", "migration/tables", "mail/test", "quality", "skills"]) {
      assert.equal((await request(path, {}, path === "skills" ? "PUT" : "POST")).status, 403, path);
    }
    for (const path of ["AGENTS.md", "nested/../agents.MD", ".agents/skills/x/SKILL.md", ".codex/config.toml"]) {
      assert.equal((await request("files/content", { path, content: "x" }, "PUT")).status, 403, path);
    }
  }
  const edit = { sha: "a".repeat(40), before: "Repeated", after: "Updated", tag: "p" };
  assert.equal((await request("preview/text", edit, "PUT")).status, 409);
  for (const role of ["editor", "admin"]) {
    owner.role = role;
    assert.equal((await request("files/content", { path: "notes.txt", content: "new" }, "PUT")).status, 200);
    assert.equal((await request("appearance", {})).status, 200);
    const result = await request("preview/text", { ...edit, contextId: "first" }, "PUT");
    assert.equal(result.status, 200);
    assert.equal((await result.json()).health.state, "healthy");
    assert.equal((await request("tests/run", { repair: true })).status, 200);
  }
  assert.equal((tm.writeRepoFileChecked as any).mock.calls[2].arguments[0].content,
    '<div id="first"><p>Updated</p></div><p id="second">Repeated</p>');
  assert.deepEqual(modes, ["safe", "safe", "safe", "turbo", "turbo", "turbo"]);
  assert.deepEqual(tests, [true, false]);
});

test("A public site can import preview JSON and manage preview accounts without writing to Live", async t => {
  const { request, previewDbPath } = await fixture(t);
  const db = new DatabaseSync(previewDbPath);
  db.exec(`CREATE TABLE _aloha_users(id INTEGER PRIMARY KEY, email TEXT, display_name TEXT, password_hash TEXT,
    role TEXT, email_verified INTEGER, disabled INTEGER, created_at TEXT, last_login_at TEXT);
    CREATE TABLE _aloha_sessions(user_id INTEGER);
    CREATE TABLE _aloha_auth_tokens(user_id INTEGER)`);
  db.close();
  const table = { name: "items", columns: [{name:"id",type:"INTEGER",key:true,required:true}], rows:[[1]] };
  assert.equal((await request("migration/tables", {data:{version:1,tables:[table]}, apply:true})).status, 200);
  assert.equal((await (await request("data/preview/tables/items/rows")).json()).total, 1);
  assert.deepEqual((await (await request("data/tables")).json()).tables, []);
  const endpoint = "data/preview/users";
  const user = await request(endpoint, { email: "example@example.test", password: "sample-only" });
  assert.equal(user.status, 200);
  assert.doesNotMatch(await user.text(), /password|sample-only|scrypt/);
  const id = (await (await request(endpoint)).json()).users[0].id;
  assert.equal((await request(endpoint, {id,role:"admin"}, "PATCH")).status, 200);
  assert.equal((await (await request(endpoint)).json()).users[0].role, "admin");
  assert.deepEqual((await (await request("data/users")).json()).users, []);
  assert.equal((await request(endpoint, {id}, "DELETE")).status, 200);
  assert.deepEqual((await (await request(endpoint)).json()).users, []);
});

test("Studio refuses linked database files, sidecars, agent instructions and upload directories", async t => {
  const { request, root, appRepoDir, appDbPath, previewDbPath, tm } = await fixture(t);
  const target = join(root, "original.db");
  new DatabaseSync(target).close();
  symlinkSync(target, appDbPath);
  linkSync(target, previewDbPath);
  assert.equal((await request("data/review")).status, 409);
  assert.equal((await request("preview/persona", {persona:"admin"})).status, 400);
  await assert.rejects(tm.takeDbSnapshot(), /Unsafe database/);
  rmSync(appDbPath);
  rmSync(previewDbPath);
  const db = openSqlite(appDbPath, false, true);
  assert.equal(db.prepare("PRAGMA trusted_schema").get()!.trusted_schema, 0);
  db.close();
  symlinkSync(join(root, "missing"), appDbPath + "-wal");
  await assert.rejects(tm.takeDbSnapshot(), /Unsafe database/);
  const secret = join(root, "important.txt");
  writeFileSync(secret,"untouched");
  symlinkSync(secret, join(appRepoDir, "AGENTS.md"));
  symlinkSync(root, join(appRepoDir, ".agents"));
  symlinkSync(root, join(appRepoDir, ".aloha-context"));
  for (const slug of ["__agents__", "notes"]) {
    assert.ok((await request("skills/content?slug=" + slug)).status >= 400);
    assert.ok((await request("skills", { slug, content: "bad" }, "PUT")).status >= 400);
  }
  assert.ok((await request("workspace/upload-image", {mimeType:"image/png",dataBase64:"YXNk"})).status >= 400);
  assert.equal(readFileSync(secret, "utf8"), "untouched");
});

test("Full restore blocks Safe Preview and an async restore can only be followed by the submitting admin", async t => {
  const { request, config, owner, tm } = await fixture(t);
  config.publishMode = "safe";
  const sha = "a".repeat(40);
  const id = "a".repeat(32);
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const restore = t.mock.method(tm, "restoreCheckpoint", async () => { await pending; return { sha }; });
  assert.equal((await request("restore", {sha, mode:"code_and_data"})).status, 400);
  assert.equal(restore.mock.callCount(), 0);
  const submit = () => request("restore", { sha }, "POST", { Prefer:"respond-async", "X-Aloha-Restore-Id":id });
  const status = () => request("restore/status/" + id);
  try {
    assert.equal((await submit()).status, 202);
    assert.match((await (await status()).json()).phase, /Checking/);
    assert.equal((await submit()).status, 409);
    assert.equal((await request("publish/status/" + id)).status, 404);
    owner.id = "other";
    assert.equal((await status()).status, 404);
    owner.id = "one";
  } finally { finish(); }
  assert.equal((await (await status()).json()).sha, sha);
  assert.equal((await submit()).status, 409);
  assert.equal(restore.mock.callCount(), 1);
});
