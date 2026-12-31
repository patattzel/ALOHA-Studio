import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  applySelection,
  captureStarterRows,
  compareSchema,
  reviewMigration,
  schema,
  schemaForAgent,
} from "../src/server/versioning/publish-data.js";
import { testOnFreshDatabase, testOnRehearsalCopy, watchRehearsalDeletes, withClient, withPostgresSandbox } from "../src/server/versioning/postgres-sandbox.js";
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

for (const engine of ["sqlite", "postgres"] as const) {
  test(`First import on ${engine} merges selected preview rows only into verified starter data`, {
    skip: engine === "postgres" && !enabled,
  }, async (t) => {
    const root = mkdtempSync(join(tmpdir(), "first-import-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const preview = join(root, "preview.db");
    const existing = "CREATE TABLE visitors(id TEXT PRIMARY KEY, label TEXT NOT NULL);";
    const ddl = `CREATE TABLE articles(id TEXT PRIMARY KEY, title TEXT NOT NULL);
      CREATE TABLE sections(id TEXT PRIMARY KEY, label TEXT NOT NULL UNIQUE);`;
    const draft = new DatabaseSync(preview);
    draft.exec(existing + ddl + `
      INSERT INTO visitors VALUES('v','Draft visitor');
      INSERT INTO articles VALUES('a','Edited'),('b','Not selected'),('c','New');
      INSERT INTO sections VALUES('s','Published'),('t','Additional'),('u','Unchanged');`);
    draft.close();

    async function run(postgres?: string) {
      const target = { sqlite: join(root, "live.db"), postgres };
      const file = postgres ? undefined : new DatabaseSync(target.sqlite);
      t.after(() => file?.close());
      const exec = async (sql: string) => postgres ? withClient(postgres, c => c.query(sql)) : file!.exec(sql);
      const read = async (sql: string) => postgres
        ? withClient(postgres, async c => (await c.query(sql)).rows)
        : file!.prepare(sql).all().map(row => ({ ...row }));
      await exec(existing + "INSERT INTO visitors VALUES('v','Live visitor')");
      const before = await schema(target, true);
      await exec(ddl + `
        INSERT INTO articles VALUES('a','Starter A'),('b','Starter B');
        INSERT INTO sections VALUES('s','Starter S'),('u','Unchanged');`);
      const after = await schema(target, true);
      const check = { tree: "draft", before, after, starterRows: await captureStarterRows(target, before, after) };
      const { plan, select } = reviewMigration(target, preview, check);
      assert.deepEqual(plan.tables.map(({ name, starterRows }) => [name, starterRows]), [
        ["articles", 2],
        ["sections", 2],
      ]);
      assert.doesNotMatch(JSON.stringify(plan), /Starter A|Starter S|Live visitor/);
      const selection = {
        revision: plan.revision,
        selections: [
          { table: "articles", keys: ["a", "c"] },
          { table: "sections", keys: plan.tables[1].keys },
        ],
      };
      const articles = "SELECT * FROM articles ORDER BY id";
      const initial = await read(articles);
      await applySelection(target, select(undefined));
      assert.deepEqual(await read(articles), initial);

      // The keys and counts still match. A different value must invalidate both
      // the administrator's review and any already prepared import.
      await exec("UPDATE sections SET label='Changed' WHERE id='s'");
      const changed = { ...check, starterRows: await captureStarterRows(target, before, after) };
      const refreshed = reviewMigration(target, preview, changed);
      await applySelection(target, refreshed.select({ revision: plan.revision, selections: [] }));
      assert.deepEqual(await read("SELECT * FROM sections WHERE id='s'"), [{ id: "s", label: "Changed" }]);
      assert.throws(() => refreshed.select(selection), /changed/);
      assert.throws(() => refreshed.select({ revision: "other", selections: [] }), /changed/);
      await assert.rejects(applySelection(target, select(selection)), /differs from the checked starter rows/);
      assert.deepEqual(await read(articles), initial);
      assert.deepEqual(await read("SELECT * FROM sections WHERE id='s'"), [{ id: "s", label: "Changed" }]);

      await exec("UPDATE sections SET label='Starter S' WHERE id='s'");
      // A constraint conflict after the articles import must roll back both tables.
      await exec("CREATE UNIQUE INDEX one_section ON sections ((1)) WHERE id IN ('s', 't')");
      await assert.rejects(applySelection(target, select(selection)), /No preview rows/);
      assert.deepEqual(await read(articles), initial);
      assert.deepEqual(await read("SELECT * FROM sections WHERE id='s'"), [{ id: "s", label: "Starter S" }]);
      await exec("DROP INDEX one_section");
      await applySelection(target, select(selection));
      assert.deepEqual(await read(articles), [
        { id: "a", title: "Edited" },
        { id: "b", title: "Starter B" },
        { id: "c", title: "New" },
      ]);
      assert.deepEqual(await read("SELECT * FROM sections ORDER BY id"), [
        { id: "s", label: "Published" },
        { id: "t", label: "Additional" },
        { id: "u", label: "Unchanged" },
      ]);
      assert.deepEqual(await read("SELECT * FROM visitors"), [{ id: "v", label: "Live visitor" }]);
      const live = await schema(target, true);
      const next = { tree: "next", before: live, after: live, starterRows: await captureStarterRows(target, live, live) };
      assert.deepEqual(reviewMigration(target, preview, next).plan.tables, []);
    }
    if (engine === "postgres") await withPostgresSandbox(root, undefined, run);
    else await run();
  });
}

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
      await testOnFreshDatabase(copy, async (fresh) => {
        assert.deepEqual(await schema({sqlite: "", postgres: fresh}), []);
        await withClient(fresh, (c) => c.query("CREATE TABLE contacts (id TEXT PRIMARY KEY); INSERT INTO contacts VALUES ('demo')"));
      });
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
db.migrate({{ id="initial", up=function(db)
if db.is_postgres() then
  db.query("CREATE TABLE IF NOT EXISTS events (id SERIAL PRIMARY KEY, label TEXT NOT NULL)")
else
  db.query("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, label TEXT NOT NULL)")
end
db.query("INSERT INTO events(id,label) VALUES(9,'Starter') ON CONFLICT(id) DO NOTHING")
end }})
app:get("/",function()
  local label = db.scalar("SELECT label FROM events WHERE id=9") or "Empty"
  return "<!doctype html><html><body><main><h1>Events</h1><p>" .. label .. "</p></main></body></html>"
end)
app:get("/count",function() return {layout=false, content_type="text/plain", db.dialect() .. tostring(db.scalar("SELECT count(*) FROM events"))} end)
return app`;
      await request("files/content", { path: "app.lua", content: code }, "PUT");
      const journey = JSON.stringify([{path:"/",steps:[{text:"Starter"}]}]);
      await request("files/content", { path: "ui-checks.json", content: journey }, "PUT");
      const db = new DatabaseSync(join(root, "data/app/preview/test.db"));
      db.exec(
        "CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,label TEXT NOT NULL); INSERT OR REPLACE INTO events VALUES(9,'Keep'),(10,'Skip')",
      );
      db.close();
      assert.deepEqual((await request("data/tables")).tables, []);
      const plan = await request("publish/plan", {});
      assert.equal(plan.tables[0].starterRows, 1);
      assert.deepEqual(plan.tables[0].keys, ["9", "10"]);
      await request("publish", {
        migration: { revision: plan.revision, selections: [{ table: "events", keys: ["9"] }] },
      });
      assert.equal((await request("data/tables")).engine, "postgres");
      assert.deepEqual((await request("data/tables/events/rows")).rows, [{ id: 9, label: "Keep" }]);
      assert.equal((await request("data/tables/events/rows", { values: { label: "Next" } })).row.id, 10);
      assert.equal(await (await fetch(platform.liveUrl + "/count")).text(), "postgres2");
      const nextPlan = await request("publish/plan", {});
      assert.deepEqual(nextPlan.tables, []);
      await request("publish", { migration: {revision:nextPlan.revision, selections:[]} });
      assert.deepEqual((await request("data/tables/events/rows")).rows.map((r:{label:string}) => r.label).sort(), ["Keep", "Next"]);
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
