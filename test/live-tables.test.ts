import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { Client } from "pg";
import { DataInspector } from "../src/server/data-inspector.js";
import { EventsDb } from "../src/server/db/events-db.js";
import { StudioServer } from "../src/server/studio-server.js";
import { withPostgresSandbox } from "../src/server/versioning/postgres-sandbox.js";

test("SQLite row identity is unique, imports atomic, credentials masked, linked drafts refused", t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-tables-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.db");
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE people(id INTEGER PRIMARY KEY, name TEXT, password_hash TEXT DEFAULT 'sensitive');
    CREATE TABLE words(term TEXT PRIMARY KEY, label TEXT) WITHOUT ROWID;
    CREATE TABLE composite(a INTEGER, b INTEGER, PRIMARY KEY(a,b));
    INSERT INTO composite VALUES(1,1),(1,2);
    CREATE TABLE log(message TEXT);
    CREATE TABLE _aloha_sessions(id TEXT);
  `);
  db.close();
  const data = new DataInspector(file);
  assert.deepEqual(data.listTables().map(t => t.name), ["composite","log","people","words"]);
  assert.equal(data.insertRow("people", { name: "one" })?.password_hash, "[hidden]");
  assert.equal(data.updateRow("people", 1, { name: "two" })?.password_hash, "[hidden]");
  assert.equal(data.queryRows("people", "sensitive").total, 0);
  assert.throws(() => data.deleteRow("composite", 1, "a"));
  assert.equal(data.queryRows("composite").total, 2);
  assert.equal(data.insertRow("words", { term: "a" })?.term, "a");
  assert.equal(data.updateRow("words", "a", { label: "b" })?.label, "b");
  const id = data.insertRow("log", { message: "ok" })?._aloha_rowid;
  data.deleteRow("log", Number(id), "_aloha_rowid");
  assert.equal(data.queryRows("log").total, 0);
  assert.throws(() => data.importCsv("people", "id,name\n2,sample\n1,duplicate"));
  assert.equal(data.queryRows("people").total, 1);
  assert.throws(() => data.importCsv("people", "name,password_hash\nname,hash"));
  assert.throws(() => data.importCsv("people", "name,name\na,b"));
  assert.throws(() => data.importCsv("people", "name\n\"oops"));
  assert.throws(() => data.importCsv("people", "name\nwrong,length"));
  assert.equal(data.importCsv("people", 'id,name\n9007199254740997,"O""Neil,\nF"').imported, 1);
  const exact = data.queryRows("people", "Neil").rows[0];
  assert.equal(exact.id, "9007199254740997");
  assert.equal(exact.name, 'O"Neil,\nF');
  data.deleteRow("people", String(exact.id));
  const draft = join(dir, "test.db");
  const writer = new DataInspector(draft, false, true);
  assert.throws(() => writer.insertRow("people", { name: "missing" }));
  symlinkSync(file, draft);
  assert.throws(() => writer.insertRow("people", { name: "linked" }));
  assert.equal(data.queryRows("people").total, 1);
});

test("An unavailable PostgreSQL database never falls back to Live SQLite or leaks its URL", async t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-closed-pg-"));
  const db = new DatabaseSync(join(dir, "stale.db"));
  db.exec("CREATE TABLE stale(id INTEGER PRIMARY KEY)");
  db.close();
  const offline = createServer(socket => socket.destroy());
  offline.listen(0, "127.0.0.1");
  await once(offline, "listening");
  const pgPort = (offline.address() as AddressInfo).port;
  const eventsDb = new EventsDb(":memory:");
  const studio = new StudioServer({
    host: "127.0.0.1", port: 0, toolsDir: dir, webDistDir: dir, eventsDb,
    livePostgresUrl: "postgresql://sample:synthetic@127.0.0.1:" + pgPort + "/missing",
    dataInspector: new DataInspector(join(dir, "stale.db")),
    getSiteConfig: () => ({ accessMode: "only_me", postgresConfigured: true }),
    studioAuth: { authenticateCookieHeader: () => ({ authMode: "dev", role: "admin" }), detectHttps: () => false },
    timeMachine: { options: { appRepoDir: dir } }, orchestrator: { isBusy: () => false }
  } as never);
  t.after(async () => {
    await studio.stop();
    eventsDb.close();
    offline.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { port } = await studio.start();
  for (const path of ["tables", "users", "preview/tables"]) {
    const response = await fetch("http://127.0.0.1:" + port + "/api/data/" + path);
    assert.equal(response.status, 409);
    assert.doesNotMatch(await response.text(), /stale|synthetic|postgresql:|127\.0\.0\.1/i);
  }
});

const url = process.env.ALOHA_TEST_POSTGRES_URL;
test("Studio uses PostgreSQL for Live tables, users and CSV while keeping the SQLite draft separate", {
  skip: !url && process.env.ALOHA_TEST_POSTGRES !== "1"
}, async t => {
  if (url) return checkStudio(t, url);
  await withPostgresSandbox(tmpdir(), undefined, async local => {
    // Run all cleanup hooks before shutting down the disposable server.
    await t.test("Disposable PostgreSQL cluster", child => checkStudio(child, local));
  });
});

async function checkStudio(t: TestContext, url: string) {
  const schema = "studio_test_" + randomUUID().replaceAll("-", "");
  const source = new URL(url);
  source.searchParams.set("options", "-c search_path=" + schema);
  const db = new Client({ connectionString: source.href });
  await db.connect();
  t.after(async () => {
    try { await db.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE"); }
    finally { await db.end(); }
  });
  await db.query(`
    CREATE SCHEMA ${schema};
    CREATE TABLE guests (
      id SERIAL PRIMARY KEY, name TEXT UNIQUE, status TEXT, pin TEXT DEFAULT 'private',
      confirmed BOOLEAN DEFAULT false, name_length INT GENERATED ALWAYS AS (length(name)) STORED
    );
    CREATE TABLE _aloha_users (
      id SERIAL PRIMARY KEY, email TEXT UNIQUE, display_name TEXT, role TEXT, email_verified INT,
      disabled INT, password_hash TEXT, created_at TEXT, last_login_at TEXT
    );
    CREATE TABLE _aloha_sessions (user_id INT REFERENCES _aloha_users ON DELETE CASCADE);
    CREATE TABLE "quoted table" ("no""key" TEXT);
    INSERT INTO "quoted table" VALUES ('literal');
    INSERT INTO guests(name, status) VALUES ('Alex','new'), ('Sam','new');
  `);
  const dir = mkdtempSync(join(tmpdir(), "studio-pg-"));
  const eventsDb = new EventsDb(":memory:");
  const previewDbPath = join(dir, "preview.db");
  const preview = new DatabaseSync(previewDbPath);
  preview.exec("CREATE TABLE guests(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO guests VALUES(1,'Draft')");
  preview.close();
  const liveFile = join(dir, "app.db");
  const legacy = new DatabaseSync(liveFile);
  legacy.exec("CREATE TABLE stale(id INTEGER PRIMARY KEY)");
  legacy.close();
  let role = "admin";
  const studio = new StudioServer({
    host: "127.0.0.1", port: 0, toolsDir: dir, webDistDir: dir, eventsDb, previewDbPath,
    livePostgresUrl: source.href, dataInspector: new DataInspector(liveFile),
    getSiteConfig: () => ({ accessMode: "only_me", postgresConfigured: true }),
    studioAuth: { authenticateCookieHeader: () => ({ authMode: "dev", role }), detectHttps: () => false },
    timeMachine: { options: { appRepoDir: dir } },
    orchestrator: { isBusy: () => false, withWorkspaceLock: (run: () => Promise<unknown>) => run() }
  } as never);
  const { port } = await studio.start();
  t.after(async () => { await studio.stop(); eventsDb.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = "http://127.0.0.1:" + port + "/api/data/";
  const request = (path: string, method = "GET", data?: object) => fetch(base + path, {
    method, headers: { "content-type": "application/json" }, body: data && JSON.stringify(data)
  });
  const json = async (path: string, method?: string, data?: object) => {
    const res = await request(path, method, data);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    return body;
  };
  assert.equal((await json("preview/tables")).engine, "sqlite");
  assert.deepEqual(await json("review"), []);
  assert.equal((await request("cleanup", "POST", { name: "stale" })).status, 409);
  const { engine, tables } = await json("tables");
  assert.equal(engine, "postgres");
  assert.deepEqual(tables.map((t: { name: string }) => t.name), ["guests", "quoted table"]);
  assert.equal(tables[0].rowCount, 2);
  assert.deepEqual((await json("tables/quoted%20table/rows")).rows, [{ 'no"key': "literal" }]);
  assert.equal((await request("tables/_aloha_users/rows")).status, 404);
  const rows = "tables/guests/rows", csv = "tables/guests/csv";
  assert.equal((await json("preview/" + rows)).rows[0].name, "Draft");
  assert.equal((await json(rows + "?filterColumn=status&filterValue=new&search=SAM")).total, 1);
  assert.equal((await json(rows + "?search=private")).total, 0);
  assert.equal((await json(rows + "?limit=1&offset=1")).rows[0].name, "Alex");
  assert.equal((await json(rows + "?search=" + encodeURIComponent("a%' OR 1=1 --"))).total, 0);
  assert.equal((await request(rows + "?filterColumn=pin&filterValue=private")).status, 400);
  const insert = await json(rows, "POST", { values: { name: "Bea", status: "new" } });
  assert.equal(insert.row.pin, "[hidden]");
  assert.equal(insert.row.name_length, 3);
  assert.equal((await request(rows, "DELETE", { pkColumn: "status", pkValue: "new" })).status, 400);
  assert.equal((await request(rows, "PATCH", { pkValue: 1, values: { pin: "hidden" } })).status, 400);
  const saved = await json(rows, "PATCH", { pkValue: 1, values: { confirmed: "true" } });
  assert.equal(saved.row.confirmed, "true");
  await json(rows, "DELETE", { pkValue: insert.row.id });
  const conflict = await request(csv, "POST", { csv: "name\nMara\nSam" });
  assert.equal(conflict.status, 400);
  assert.doesNotMatch(await conflict.text(), /Sam|Mara|guests_name_key/);
  assert.equal((await json(rows)).total, 2);
  assert.equal((await json(csv, "POST", { csv: "id,name\n88,Noah\n89,Lea" })).imported, 2);
  assert.equal((await json(rows, "POST", { values: { name: "Eva" } })).row.id, 90);
  const exported = await (await request(csv)).text();
  assert.match(exported, /89,Lea/);
  assert.doesNotMatch(exported, /pin|private|name_length|Draft/);
  assert.equal((await json("preview/" + rows)).total, 1);
  assert.equal((await json("users")).hasAuthTables, true);
  const created = await json("users", "POST", { email: "test@example.org", display_name: "Example", password: "demo-password" });
  assert.equal(created.user.email, "test@example.org");
  assert.doesNotMatch(JSON.stringify(created), /password|scrypt/);
  await db.query("INSERT INTO _aloha_sessions(user_id) VALUES($1)", [created.user.id]);
  assert.equal((await json("users", "PATCH", { id: created.user.id, disabled: true })).user.disabled, 1);
  assert.equal((await db.query("SELECT * FROM _aloha_sessions")).rowCount, 0);
  assert.deepEqual((await json("users", "DELETE", { id: created.user.id })).users, []);
  role = "viewer";
  assert.equal((await request(rows, "POST", { values: { name: "Forbidden" } })).status, 403);
  assert.equal((await request("preview/" + rows)).status, 403);
}
