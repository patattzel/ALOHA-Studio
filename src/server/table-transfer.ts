import { DatabaseSync } from "node:sqlite";
import { lstatSync } from "node:fs";

type Value = number | string | null;
type Column = {
  name: string;
  type: "TEXT" | "INTEGER" | "REAL";
  required: boolean;
  key: boolean;
  references?: string;
};
type Table = { name: string; columns: Column[]; rows: Value[][] };
const nameOK = (s: unknown): s is string =>
  typeof s === "string" &&
  /^[a-z][a-z0-9_]{0,62}$/i.test(s) &&
  !/^(?:sqlite_|aloha_|rowid$|oid$|constructor$|prototype$)|(?:password|secret|credential|token|api_key)/i.test(
    s,
  );
const quote = (name: string) => '"' + name + '"';
const unique = (a: { name: string }[]) =>
  new Set(a.map((v) => v.name.toLowerCase())).size === a.length;
const valid = (v: unknown, c: Column) =>
  v === null
    ? !c.key && !c.required
    : c.type === "TEXT"
      ? typeof v === "string" &&
        v.length <= 65536 &&
        !v.includes("\0") &&
        (!c.key || v.length > 0)
      : typeof v === "number" &&
        Number.isFinite(v) &&
        (!Number.isInteger(v) ? c.type === "REAL" : Number.isSafeInteger(v));

export function transferTables(raw: unknown, schemaOnly = false): Table[] {
  const data = raw as { version: number; tables: Table[] };
  if (
    data?.version !== 1 ||
    !Array.isArray(data.tables) ||
    !data.tables.length ||
    data.tables.length > 16
  )
    throw Error("Expected a version 1 table export with 1 to 16 tables.");
  let count = 0;
  for (const t of data.tables) {
    if (
      !nameOK(t?.name) ||
      !Array.isArray(t.columns) ||
      !t.columns.length ||
      t.columns.length > 64 ||
      t.columns.some(
        (c) =>
          !nameOK(c?.name) ||
          !["TEXT", "INTEGER", "REAL"].includes(c.type) ||
          typeof c.key !== "boolean" ||
          typeof c.required !== "boolean" ||
          (c.references !== undefined && !nameOK(c.references)),
      ) ||
      !unique(t.columns) ||
      t.columns.filter((c) => c.key).length !== 1
    )
      throw Error(
        "Check column names and types. Each table needs one primary key.",
      );
    if (schemaOnly) {
      if (Object.keys(t).some((k) => !["name", "columns"].includes(k)))
        throw Error("Keep data files out of the source archive.");
      continue;
    }
    if (!Array.isArray(t.rows) || (count += t.rows.length) > 5000)
      throw Error("Use up to 5,000 rows per import.");
    const seen = new Set<Value>();
    const pk = t.columns.findIndex((c) => c.key);
    for (const [i, row] of t.rows.entries()) {
      if (
        !Array.isArray(row) ||
        row.length !== t.columns.length ||
        row.some(
          (v, j) =>
            !valid(v, t.columns[j]) ||
            (v !== null && /(?:^|_)session_id$/i.test(t.columns[j].name)),
        )
      )
        throw Error(
          "Invalid type, missing value or session identifier in " +
            t.name +
            " row " +
            (i + 1),
        );
      if (seen.has(row[pk]))
        throw Error("Duplicate primary key in " + t.name + " row " + (i + 1));
      seen.add(row[pk]);
    }
  }
  if (!unique(data.tables)) throw Error("Repeated table name.");
  for (const t of data.tables)
    for (const c of t.columns)
      if (
        c.references &&
        data.tables
          .find((parent) => parent.name === c.references)
          ?.columns.find((k) => k.key)?.type !== c.type
      )
        throw Error(
          "Include each referenced table and match primary key types.",
        );
  return data.tables;
}

export function schemaReference(raw: unknown) {
  return transferTables(raw, true)
    .map(
      (t) =>
        "Data table " +
        t.name +
        ": " +
        t.columns
          .map(
            (c) =>
              c.name +
              " " +
              c.type +
              (c.key ? " PRIMARY KEY" : "") +
              (c.required ? " NOT NULL" : "") +
              (c.references ? " REFERENCES " + c.references : ""),
          )
          .join(", "),
    )
    .join("\n");
}

// A single preview-only transaction. No input SQL, upsert, data in errors or implicit coercion.
export function transferPreview(file: string, raw: unknown, apply: boolean) {
  const tables = transferTables(raw);
  for (const suffix of ["", "-shm", "-wal", "-journal"]) {
    const f = lstatSync(file + suffix, { throwIfNoEntry: false });
    if ((!suffix && !f) || (f && (!f.isFile() || f.nlink !== 1)))
      throw Error("Open a safe preview first.");
  }
  const db = new DatabaseSync(file);
  try {
    db.exec(
      "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1500; BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON;",
    );
    const report = [];
    const created = new Set<string>();
    for (const { name, columns, rows } of tables) {
      const table = quote(name);
      const existing = db
        .prepare(
          "SELECT type FROM pragma_table_list WHERE schema='main' AND name=? COLLATE NOCASE",
        )
        .get(name);
      if (
        (existing && existing.type !== "table") ||
        db
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name=? COLLATE NOCASE",
          )
          .get(name)
      )
        throw Error("Views, virtual tables and triggers are not supported.");
      if (!existing) created.add(name);
      if (!existing)
        db.exec(
          "CREATE TABLE " +
            table +
            "(" +
            columns
              .map(
                (c) =>
                  quote(c.name) +
                  " " +
                  c.type +
                  (c.key ? " PRIMARY KEY" : "") +
                  (c.required ? " NOT NULL" : "") +
                  (c.references ? " REFERENCES " + quote(c.references) : ""),
              )
              .join(",") +
            ")",
        );
    }
    for (const { name, columns, rows } of tables) {
      const table = quote(name),
        key = columns.findIndex((c) => c.key);
      const actual = db
        .prepare("SELECT * FROM pragma_table_xinfo(?)")
        .all(name);
      const refs = db
        .prepare("SELECT * FROM pragma_foreign_key_list(?)")
        .all(name);
      if (
        actual.length !== columns.length ||
        refs.length !== columns.filter((c) => c.references).length ||
        columns.some((c) => {
          const a = actual.find((a) => a.name === c.name);
          return (
            !a ||
            a.hidden ||
            a.type !== c.type ||
            Boolean(a.pk) !== c.key ||
            (!c.key && Boolean(a.notnull) !== c.required) ||
            (c.references &&
              !refs.some(
                (f) =>
                  f.from === c.name &&
                  f.table === c.references &&
                  (f.to === null ||
                    f.to ===
                      tables
                        .find((t) => t.name === c.references)
                        ?.columns.find((k) => k.key)?.name),
              ))
          );
        })
      )
        throw Error("Schema mismatch for " + name + ". No rows changed.");
      const fields = columns.map((c) => quote(c.name)).join(",");
      const get = db.prepare(
        "SELECT " +
          fields +
          " FROM " +
          table +
          " WHERE " +
          quote(columns[key].name) +
          "=?",
      );
      const insert = db.prepare(
        "INSERT OR ABORT INTO " +
          table +
          "(" +
          fields +
          ") VALUES (" +
          columns.map(() => "?").join(",") +
          ")",
      );
      let added = 0;
      for (const [i, row] of rows.entries()) {
        if (!get.get(row[key])) {
          insert.run(...row);
          added++;
        }
        const saved = get.get(row[key]);
        if (!saved || columns.some((c, j) => saved[c.name] !== row[j]))
          throw Error(
            "Conflicting values in " +
              name +
              " row " +
              (i + 1) +
              ". No rows changed.",
          );
      }
      report.push({
        name,
        columns: columns.length,
        created: created.has(name),
        added,
        unchanged: rows.length - added,
      });
    }
    if (db.prepare("PRAGMA foreign_key_check").get())
      throw Error("Broken table relationship. No rows changed.");
    db.exec(apply ? "COMMIT" : "ROLLBACK");
    return report;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    if (
      error instanceof Error &&
      /^(Schema mismatch|Conflicting values|Broken table|Views, virtual)/.test(
        error.message,
      )
    )
      throw error;
    throw Error("Preview import failed. Check constraints and try again.");
  } finally {
    db.close();
  }
}
