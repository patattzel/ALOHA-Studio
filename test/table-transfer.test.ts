import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  transferPreview,
  schemaReference,
} from "../src/server/table-transfer.js";

test("Schema and rows travel separately, preserving keys, non-ASCII, NULL, empty text and references", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tables-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const src = join(dir, "source.db"),
    target = join(dir, "preview.db");
  const db = new DatabaseSync(src);
  db.exec(`CREATE TABLE events(id TEXT PRIMARY KEY,label TEXT NOT NULL,session_id TEXT);
    CREATE TABLE tips(id INTEGER PRIMARY KEY,event_id TEXT REFERENCES events(id),lat REAL,note TEXT);
    INSERT INTO events VALUES('001','Été, am See','redact');
    INSERT INTO tips VALUES(2,'001',47.75,''),(3,'001',NULL,'line
two');`);
  db.close();
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(
        "python3",
        ["scripts/export-tables.py", src, "tips", "events", ...args],
        { encoding: "utf8" },
      ),
    );
  const schema = run(),
    data = run("--with-sample-rows");
  assert.doesNotMatch(JSON.stringify(schema), /001|redact|Été/);
  assert.match(schemaReference(schema), /event_id TEXT REFERENCES events/);
  assert.throws(() => schemaReference(data), /Keep data/);
  const dest = new DatabaseSync(target);
  t.after(() => dest.close());
  const report = transferPreview(target, data, false);
  assert.deepEqual(
    report.map((t) => t.added),
    [2, 1],
  );
  assert.equal(dest.prepare("SELECT * FROM sqlite_schema").get(), undefined);
  assert.deepEqual(transferPreview(target, data, true), report);
  assert.deepEqual(
    transferPreview(target, data, true).map((t) => t.unchanged),
    [2, 1],
  );
  assert.deepEqual(
    dest
      .prepare("SELECT * FROM events")
      .all()
      .map((r) => Object.values(r)),
    [["001", "Été, am See", null]],
  );
  assert.deepEqual(
    dest
      .prepare("SELECT * FROM tips")
      .all()
      .map((r) => Object.values(r)),
    [
      [2, "001", 47.75, ""],
      [3, "001", null, "line\ntwo"],
    ],
  );
  data.tables[0].rows.push([4, "missing", 0, null]);
  assert.throws(() => transferPreview(target, data, true), /relationship/);
  data.tables[0].rows[2][1] = "001";
  data.tables[1].rows[0][1] = "changed";
  assert.throws(() => transferPreview(target, data, true), /Conflicting/);
  assert.equal(dest.prepare("SELECT COUNT(*) n FROM tips").get()!.n, 2);
  data.tables[1].rows[0][2] = "forbidden";
  assert.throws(() => transferPreview(target, data, true), /session/);
  data.tables[1].name = "_aloha_users";
  assert.throws(() => transferPreview(target, data, true), /column/);
});

test("ZIP brief uses only schema metadata and rejects rows in the manifest", async () => {
  const { inspectArchive } = await import(
    "../src/server/agents/site-source.js"
  );
  const make = (rows: boolean) =>
    execFileSync(
      "python3",
      [
        "-c",
        `
import io,zipfile,sys,json
buf=io.BytesIO()
with zipfile.ZipFile(buf,"w") as z:
 z.writestr("site/public/index.php","<h1>Demo</h1>")
 z.writestr("site/aloha-schema.json",sys.stdin.read())
sys.stdout.buffer.write(buf.getvalue())
`,
      ],
      {
        input: JSON.stringify({
          version: 1,
          tables: [
            {
              name: "events",
              columns: [
                { name: "id", type: "TEXT", required: false, key: true },
              ],
              ...(rows ? { rows: [["private"]] } : {}),
            },
          ],
        }),
      },
    );
  const r = await inspectArchive(make(false));
  assert.match(r.reference, /^Data table events: id TEXT PRIMARY KEY/);
  await assert.rejects(inspectArchive(make(true)), /Keep data/);
});
