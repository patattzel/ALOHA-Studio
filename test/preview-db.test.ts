import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

for (const file of ["test.db","app.db"]) test(file + " setup preserves contents and only normalizes SQLite files owned by the caller", t => {
  const dir = mkdtempSync(join(tmpdir(), "preview-db-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const db = join(dir, file);
  const setup = () => execFileSync(process.execPath, ["scripts/prepare-preview-db.mjs", dir, file === "app.db" ? "live" : "preview"]);
  setup();
  assert.equal(statSync(db).mode & 0o777, 0o660);
  for (const path of [db, db + "-wal", db + "-shm"]) {
    writeFileSync(path, "preserve");
    chmodSync(path, 0o640);
  }
  const other = join(dir, "other");
  writeFileSync(other, "other", {mode: 0o600});
  symlinkSync(other, db + "-journal");
  setup();
  for (const path of [db, db + "-wal", db + "-shm"]) {
    assert.equal(statSync(path).mode & 0o777, 0o660);
    assert.equal(readFileSync(path, "utf8"), "preserve");
  }
  assert.equal(statSync(other).mode & 0o777, 0o600);
  rmSync(db + "-journal");
  linkSync(other, db + "-journal");
  setup();
  assert.equal(statSync(other).mode & 0o777, 0o600);
});
