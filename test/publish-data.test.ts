import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  applySelection,
  compareSchema,
  reviewMigration,
  schema,
  schemaForAgent,
} from "../src/server/versioning/publish-data.js";
import { testOnRehearsalCopy, watchRehearsalDeletes, withClient, withPostgresSandbox } from "../src/server/versioning/postgres-sandbox.js";
import { createAlohaPlatform } from "../src/server/index.js";

test("First publication binds explicit keys to the checked tree and values, rolls back on conflict and excludes secrets", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "publish-review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = { sqlite: join(root, "live.db") };
  const preview = join(root, "preview.db");
  const ddl = `CREATE TABLE people(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE tags(id TEXT PRIMARY KEY, label TEXT);
    CREATE TABLE credentials(id TEXT PRIMARY KEY, secret TEXT);
    CREATE TABLE _aloha_users(id INTEGER PRIMARY KEY);`;
  const draft = new DatabaseSync(preview);
  const app = new DatabaseSync(live.sqlite);
  t.after(() => {
    draft.close();
    app.close();
  });
  draft.exec(
    ddl +
      "INSERT INTO people VALUES(1,'Private'),(2,'Éva'); INSERT INTO tags VALUES('A','Label'); INSERT INTO credentials VALUES('x','private')",
  );
  app.exec(ddl);
  const after = await schema(live);
  const check = { tree: "head", before: [], after };
  const { plan, select } = reviewMigration(live, preview, check);
  assert.deepEqual(
    plan.tables.map((o) => o.name),
    ["credentials", "people", "tags"],
  );
  assert.equal(plan.tables[0].keys.length, 0);
  assert.equal(plan.tables[2].labels?.A, "Label");
  assert.doesNotMatch(JSON.stringify(plan), /private|Éva|_aloha_users/);
  assert.deepEqual(select(undefined), []);
  const selection = {
    revision: plan.revision,
    selections: [
      { table: "people", keys: ["2"] },
      { table: "tags", keys: ["A"] },
    ],
  };
  assert.throws(() => select({ ...selection, selections: [{ table: "people", keys: ["7"] }] }));
  assert.throws(() => reviewMigration(live, preview, { ...check, tree: "other" }).select(selection));
  app.exec("INSERT INTO tags VALUES('A','conflict')");
  await assert.rejects(applySelection(live, select(selection)), /No preview rows/);
  assert.equal(app.prepare("SELECT count(*) n FROM people").get()?.n, 0);
  app.exec("DELETE FROM tags");
  await applySelection(live, select(selection));
  assert.deepEqual(
    app
      .prepare("SELECT name FROM people")
      .all()
      .map((r) => r.name),
    ["Éva"],
  );
  assert.doesNotMatch(await schemaForAgent(live), /Éva|Label|_aloha_users/);
  assert.equal(reviewMigration(live, preview, { ...check, before: after }).plan.tables.length, 0);
  draft.exec("UPDATE people SET name='Changed' WHERE id=2");
  assert.throws(() => reviewMigration(live, preview, check).select(selection), /changed/);
  const before = await schema(live, true);
  app.exec("DELETE FROM people; DROP TABLE tags; ALTER TABLE credentials DROP COLUMN secret;");
  const diff = compareSchema(before, await schema(live, true));
  assert.deepEqual(diff.risks, ["Column removed: credentials.secret", "Fewer rows in people", "Table removed: tags"]);
});

const enabled = process.env.ALOHA_TEST_POSTGRES === "1";
test("PostgreSQL rehearsal copies metadata without visitor rows and detects destructive statements", {
  skip: !enabled,
}, async () => {
  await withPostgresSandbox(tmpdir(), undefined, async (live) => {
    await withClient(live, (c) =>
      c.query(`CREATE TABLE contacts (id SERIAL PRIMARY KEY, name text);
      INSERT INTO contacts(name) VALUES('Visitor');
      CREATE TABLE _aloha_migrations(id text primary key, applied_at text not null);
      INSERT INTO _aloha_migrations VALUES('first','2026-01-01')`),
    );
    await withPostgresSandbox(tmpdir(), live, async (copy) => {
      const inspect = await watchRehearsalDeletes(copy);
      await withClient(copy, async (c) => {
        assert.equal((await c.query("SELECT * FROM contacts")).rowCount, 0);
        await assert.rejects(c.query("ALTER TABLE contacts DISABLE TRIGGER USER"), /guard cannot be disabled/);
        const guard = (await c.query("SELECT tgname FROM pg_trigger WHERE tgrelid='contacts'::regclass")).rows[0].tgname;
        await assert.rejects(c.query("DELETE FROM " + guard + ".observed"), /permission denied/);
        assert.equal((await c.query("SELECT id FROM _aloha_migrations")).rows[0].id, "first");
        await c.query("TRUNCATE contacts; DROP TABLE contacts; CREATE TABLE contacts(id SERIAL PRIMARY KEY,name text)");
      });
      assert.deepEqual(await inspect(), ["Delete or truncate on contacts", "Existing table replaced: contacts"]);
    });
    assert.equal(await withClient(live, async (c) => (await c.query("SELECT * FROM contacts")).rowCount), 1);
    await withClient(live, (c) => c.query("CREATE SCHEMA rehearsal"));
    await assert.rejects(
      withPostgresSandbox(tmpdir(), live, async () => {}),
      /default public schema/,
    );
  });
});

test("Studio publishes a SQLite draft on PostgreSQL, copying only the chosen row and advancing SERIAL", {
  skip: !enabled || process.platform !== "linux",
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pg-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await withPostgresSandbox(root, undefined, async (postgres) => {
    const platform = await createAlohaPlatform({
      dataDir: join(root, "data"),
      runDir: join(root, "run"),
      host: "127.0.0.1",
      studioPort: 0,
      livePort: 0,
      devAuth: true,
      env: { ...process.env, CLOUDRON_POSTGRESQL_URL: postgres },
    });
    try {
      const login = await fetch(platform.studioUrl + "/auth/dev-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"username":"owner"}',
      });
      const cookie = login.headers.get("set-cookie")!.split(";")[0];
      const request = async (path: string, body?: object, method = body ? "POST" : "GET") => {
        const res = await fetch(platform.studioUrl + "/api/" + path, {
          method,
          headers: { cookie, "content-type": "application/json", "x-aloha-studio": "1" },
          body: JSON.stringify(body),
        });
        const result = await res.json();
        assert.equal(res.status, 200, result.error);
        return result;
      };
      const code = `local app = require("lapis").Application()
local db = require("aloha.db")
db.setup()
if db.is_postgres() then
  db.query("CREATE TABLE IF NOT EXISTS events (id SERIAL PRIMARY KEY, label TEXT NOT NULL)")
else
  db.query("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, label TEXT NOT NULL)")
end
app:get("/",function() return "<!doctype html><html><body><main><h1>Events</h1></main></body></html>" end)
app:get("/count",function() return {layout=false, content_type="text/plain", db.dialect() .. tostring(db.scalar("SELECT count(*) FROM events"))} end)
return app`;
      await request("files/content", { path: "app.lua", content: code }, "PUT");
      const db = new DatabaseSync(join(root, "data/app/preview/test.db"));
      db.exec(
        "CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,label TEXT NOT NULL); INSERT INTO events VALUES(9,'Keep'),(10,'Skip')",
      );
      db.close();
      assert.deepEqual((await request("data/tables")).tables, []);
      const plan = await request("publish/plan", {});
      assert.deepEqual(plan.tables[0].keys, ["9", "10"]);
      await request("publish", {
        migration: { revision: plan.revision, selections: [{ table: "events", keys: ["9"] }] },
      });
      assert.equal((await request("data/tables")).engine, "postgres");
      assert.deepEqual((await request("data/tables/events/rows")).rows, [{ id: 9, label: "Keep" }]);
      assert.equal((await request("data/tables/events/rows", { values: { label: "Next" } })).row.id, 10);
      assert.equal(await (await fetch(platform.liveUrl + "/count")).text(), "postgres2");
      assert.deepEqual((await request("publish/plan", {})).tables, []);
      const exported = await fetch(platform.studioUrl + "/api/export", { headers: { cookie } });
      assert.equal(exported.status, 200);
      const files = execFileSync("tar", ["tzf", "-"], {
        input: Buffer.from(await exported.arrayBuffer()),
        encoding: "utf8",
      });
      assert.match(files, /^live\.pg\.dump$/m);
      assert.doesNotMatch(files, /app\.db|aloha-app\/live\.pg\.dump/);
    } finally {
      await platform.stop();
    }
  });
});

test("First PostgreSQL import respects parent references, preserves large IDs and rolls back a partial selection", {
  skip: !enabled,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-fk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await withPostgresSandbox(dir, undefined, async (postgres) => {
    const target = { postgres, sqlite: "" };
    const preview = join(dir, "preview.db");
    const ddl =
      "CREATE TABLE venues(id BIGINT PRIMARY KEY); CREATE TABLE bookings(id BIGINT PRIMARY KEY, venue BIGINT REFERENCES venues(id))";
    const file = new DatabaseSync(preview);
    file.exec(ddl + "; INSERT INTO venues VALUES(9007199254740997); INSERT INTO bookings VALUES(1,9007199254740997);");
    file.close();
    await withClient(postgres, (c) => c.query(ddl));
    const check = { tree: "draft", before: [], after: await schema(target) };
    const { plan, select } = reviewMigration(target, preview, check);
    const selections = plan.tables.map((t) => ({ table: t.name, keys: t.keys }));
    assert.deepEqual(selections, [
      { table: "bookings", keys: ["1"] },
      { table: "venues", keys: ["9007199254740997"] },
    ]);
    await assert.rejects(
      applySelection(target, select({ revision: plan.revision, selections: selections.slice(0, 1) })),
    );
    await testOnRehearsalCopy(postgres, async copy => {
      await applySelection({sqlite:"",postgres:copy}, select({revision:plan.revision, selections}));
      assert.equal(await withClient(copy, async c => (await c.query("SELECT * FROM bookings")).rowCount), 1);
    });
    assert.equal(await withClient(postgres, async c => (await c.query("SELECT * FROM bookings")).rowCount), 0);
    await applySelection(target, select({ revision: plan.revision, selections }));
    assert.equal(
      await withClient(postgres, async (c) => (await c.query("SELECT venue FROM bookings")).rows[0].venue),
      "9007199254740997",
    );
  });
});
