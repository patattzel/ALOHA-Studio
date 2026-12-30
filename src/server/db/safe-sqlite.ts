import { lstatSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// SQLite opens its own journal/WAL files. Treat these just like the database,
// including dangling links that existsSync would mistake for a new file.
export function assertSqlitePath(file: string, allowCreate = false) {
  if (!lstatSync(dirname(file)).isDirectory()) throw Error("Unsafe database directory.");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const st = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (st ? !st.isFile() || st.nlink !== 1 : !suffix && !allowCreate) throw Error("Unsafe database file.");
  }
}

export function openSqlite(file: string, readOnly = true, allowCreate = false) {
  assertSqlitePath(file, allowCreate);
  const db = new DatabaseSync(file, { readOnly });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1500");
    if (readOnly) db.exec("PRAGMA query_only=ON");
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

export function sqliteCli(file: string, sql: string, allowCreate = false) {
  assertSqlitePath(file, allowCreate);
  return ["-init", "/dev/null", "-bail", "-cmd", ".timeout 5000", "-cmd", "PRAGMA trusted_schema=OFF;", file, sql];
}
