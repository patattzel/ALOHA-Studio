import { protectedColumn, quoteIdent as ident, visibleTable as visible } from "../data-inspector.js";
import { advanceSequences } from "../postgres-inspector.js";
import { createHash } from "node:crypto";
import { openSqlite as open } from "../db/safe-sqlite.js";
import { existsSync } from "node:fs";
import type { Client } from "pg";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { withClient } from "./postgres-sandbox.js";

export type Database = { sqlite: string; postgres?: string };
type Column = { name: string; type: string; key: boolean; required: boolean };
type Table = { name: string; columns: Column[]; count?: number };
export type Schema = Table[];
type Choice = { table: string; keys: string[] };
type Batch = { table: string; columns: string[]; values: SQLInputValue[][]; starter?: Starter & { key: string } };

const secret = /(?:password|secret|credential|token|api_key|^pin$)/i;

export async function schema(db: Database, counts = false): Promise<Schema> {
  if (db.postgres)
    return withClient(db.postgres, async (client) => {
      const { rows } = await client.query(`SELECT t.relname AS tbl, a.attname AS name,
      format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS required,
      EXISTS (SELECT 1 FROM pg_constraint i WHERE i.conrelid=t.oid AND i.contype='p' AND a.attnum=ANY(i.conkey)) AS key
      FROM pg_class t JOIN pg_namespace n ON t.relnamespace=n.oid
      JOIN pg_attribute a ON t.oid=a.attrelid AND a.attnum>0 AND NOT a.attisdropped
      WHERE n.nspname='public' AND t.relkind IN ('r','p') ORDER BY t.relname COLLATE "C",a.attnum LIMIT 10001`);
      if (rows.length > 10000) throw Error("Schema too large to review.");
      const tables = new Map<string, Table>();
      for (const { tbl, ...column } of rows) {
        if (!tables.has(tbl)) tables.set(tbl, { name: tbl, columns: [] });
        tables.get(tbl)!.columns.push(column as Column);
      }
      return [...tables.values()];
    });
  if (!existsSync(db.sqlite)) return [];
  const file = open(db.sqlite);
  try {
    const tables: Schema = [];
    for (const row of file
      .prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' ORDER BY name")
      .all()) {
      const name = String(row.name);
      if (/^sqlite_/i.test(name)) continue;
      const columns = file
        .prepare("SELECT * FROM pragma_table_xinfo(?) ORDER BY cid")
        .all(name)
        .map((c) => ({
          name: String(c.name),
          type: String(c.type).toUpperCase(),
          key: !!c.pk,
          required: !!c.notnull,
        }));
      const table: Table = { name, columns };
      if (counts && visible(name))
        table.count = Number(file.prepare("SELECT COUNT(*) AS n FROM " + ident(name)).get()!.n);
      tables.push(table);
    }
    return tables;
  } finally {
    file.close();
  }
}

export async function schemaForAgent(db: Database) {
  return (
    (db.postgres ? "PostgreSQL" : "SQLite") +
    " " +
    JSON.stringify((await schema(db)).filter((t) => visible(t.name) && !secret.test(t.name)))
  );
}

export function compareSchema(before: Schema, after: Schema) {
  const changes: string[] = [],
    risks: string[] = [];
  for (const table of before) {
    const next = after.find((t) => t.name === table.name);
    if (!next) {
      risks.push("Table removed: " + table.name);
      continue;
    }
    if ((next.count ?? 0) < (table.count ?? 0)) risks.push("Fewer rows in " + table.name);
    for (const c of table.columns) {
      const field = next.columns.find((f) => f.name === c.name);
      const path = table.name + "." + c.name;
      if (!field) risks.push("Column removed: " + path);
      else if (field.type !== c.type || field.key !== c.key || field.required !== c.required)
        risks.push("Type, key or nullability changed: " + path);
    }
  }
  for (const table of after.filter((t) => visible(t.name))) {
    const old = before.find((t) => t.name === table.name);
    if (!old)
      changes.push("Create " + table.name + " (" + table.columns.map((c) => c.name + " " + c.type).join(", ") + ")");
    else
      for (const c of table.columns)
        if (!old.columns.some((f) => f.name === c.name))
          changes.push("Add " + table.name + "." + c.name + " " + c.type);
  }
  return { changes, risks };
}

type Starter = { count: number; digest: string };
type Starters = Map<string, Starter | null>;

function fingerprint(hashes: string[]): Starter {
  return {
    count: hashes.length,
    digest: createHash("sha256").update(hashes.sort().join("")).digest("hex"),
  };
}

async function postgresStarters(client: Client, name: string) {
  // Hash the database representation before the pg driver converts dates or numbers.
  const { rows } = await client.query<{ digest: string }>(
    `SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.row_to_json(t)::text,'UTF8')),'hex')
      AS digest FROM public.${ident(name)} t LIMIT 501`,
  );
  return fingerprint(rows.map((r) => r.digest));
}

function sqliteStarters(file: DatabaseSync, name: string) {
  const read = file.prepare("SELECT * FROM " + ident(name) + " LIMIT 501");
  read.setReadBigInts(true);
  const hashes: string[] = [];
  let bytes = 4 * 1024 * 1024;
  for (const row of read.iterate()) {
    const values = Object.values(row);
    if (values.some((v) => v instanceof Uint8Array || (typeof v === "number" && !Number.isFinite(v)))) return null;
    const encoded = JSON.stringify(values, (_, v) => (typeof v === "bigint" ? { integer: v.toString() } : v));
    if ((bytes -= Buffer.byteLength(encoded)) < 0) return null;
    hashes.push(createHash("sha256").update(encoded).digest("hex"));
  }
  return fingerprint(hashes);
}

// Evidence comes only from the isolated startup probe, never from a client
// or from Live. Existing tables are ineligible even if they currently look empty.
export async function captureStarterRows(db: Database, before: Schema, after: Schema): Promise<Starters> {
  const result: Starters = new Map();
  const existing = new Set(before.map((t) => t.name));
  const candidates = after.filter(({ name, columns }) =>
    !existing.has(name) && visible(name) && !secret.test(name) && columns.length <= 64 &&
    columns.filter((c) => c.key).length === 1 && !columns.some((c) => protectedColumn(c.name, c.type)),
  );
  if (!candidates.length) return result;
  async function collect(read: (name: string) => Promise<Starter | null>) {
    let remaining = 2000;
    for (const [index, { name }] of candidates.entries()) {
      const starter = index < 128 && remaining > 0 ? await read(name) : null;
      if (!starter || starter.count > 500 || starter.count > remaining) result.set(name, null);
      else if (starter.count) {
        remaining -= starter.count;
        result.set(name, starter);
      }
    }
    return result;
  }
  if (db.postgres) return withClient(db.postgres, (client) => collect((name) => postgresStarters(client, name)));
  const file = open(db.sqlite);
  try {
    return await collect(async (name) => sqliteStarters(file, name));
  } finally {
    file.close();
  }
}

function verifyStarter(batch: Batch, actual: Starter | null) {
  if (!actual || actual.count !== batch.starter?.count || actual.digest !== batch.starter.digest)
    throw new StarterMismatch();
}

class StarterMismatch extends Error {}

function mergeStarter(batch: Batch) {
  if (!batch.starter) return "";
  const pk = batch.starter.key;
  const others = batch.columns.filter((name) => name !== pk);
  const assignments = (others.length ? others : [pk]).map((name) => ident(name) + "=excluded." + ident(name));
  return " ON CONFLICT (" + ident(pk) + ") DO UPDATE SET " + assignments.join(",") +
    " RETURNING CAST(" + ident(pk) + " AS TEXT) AS imported_key";
}

type Offer = { starterRows?: number; name: string; rows: number; keys: string[]; labels?: Record<string,string>; reason?: string };
export type Rehearsal = { before: Schema; after: Schema; tree: string; starterRows?: Starters; warnings?: string[] };
export const shape = (s: Schema) => s.map(({ name, columns }) => ({ name, columns }));
export function reviewMigration(db: Database, preview: string, check: Rehearsal) {
  const { before, after, tree } = check;
  const engine = db.postgres ? "postgres" : "sqlite";
  const { changes, risks } = compareSchema(before, after);
  risks.push(...(check.warnings ?? []));
  const hash = createHash("sha256").update(JSON.stringify([engine, tree, shape(before), shape(after)]));
  const tables: Offer[] = [];
  const records = new Map<string, Batch>();
  let remaining = 2000,
    bytes = 4 * 1024 * 1024;
  const file = existsSync(preview) ? open(preview) : null;
  try {
    file?.exec("BEGIN");
    for (const t of after) {
      if (!file || !visible(t.name) || before.some((b) => b.name === t.name)) continue;
      if (!file.prepare("SELECT 1 FROM pragma_table_list WHERE schema='main' AND type='table' AND name=?").get(t.name))
        continue;
      const name = t.name,
        sql = ident(name);
      const rows = Number(file.prepare("SELECT count(*) AS n FROM " + sql).get()!.n);
      if (!rows) continue;
      const offer: Offer = { name, rows, keys: [] };
      tables.push(offer);
      const pk = t.columns.filter((c) => c.key);
      const cols = t.columns.map((c) => c.name);
      const previewColumns = file.prepare("SELECT name,pk FROM pragma_table_xinfo(?)").all(name);
      if (
        pk.length !== 1 ||
        previewColumns.length !== cols.length ||
        !t.columns.every((c) => previewColumns.some((p) => p.name === c.name && !!p.pk === c.key))
      ) {
        offer.reason = "Match the published columns and use a single primary key.";
        continue;
      }
      if (rows > 500 || rows > remaining || cols.length > 64) {
        offer.reason = "Use CSV for larger imports.";
        continue;
      }
      if (cols.some((c) => secret.test(c)) || secret.test(name) || protectedColumn(pk[0].name, pk[0].type)) {
        offer.reason = "Restricted fields cannot be copied.";
        continue;
      }
      const starter = check.starterRows?.get(name);
      if (starter === null) {
        offer.reason = "Too many or unsupported starter rows. Use CSV after publication.";
        continue;
      }
      const values: SQLInputValue[][] = [];
      const query = "SELECT " + cols.map(ident).join(",") + " FROM " + sql + " ORDER BY " + ident(pk[0].name);
      const read = file.prepare(query);
      read.setReadBigInts(true);
      for (const row of read.iterate()) {
        const key = row[pk[0].name];
        if (
          key === null ||
          String(key).length > 256 ||
          !String(key).length ||
          cols.some(
            (c) =>
              row[c] !== null &&
              (row[c] instanceof Uint8Array ||
                (typeof row[c] === "number" && !Number.isFinite(row[c])) ||
                protectedColumn(c, "")),
          )
        ) {
          offer.reason = "Check primary keys, binary data and session identifiers.";
          break;
        }
        const vals = cols.map((c) => row[c]);
        const encoded = JSON.stringify(vals, (_, v) => (typeof v === "bigint" ? { integer: v.toString() } : v));
        if ((bytes -= Buffer.byteLength(encoded)) < 0) {
          offer.reason = "Use CSV for larger imports.";
          break;
        }
        hash.update(encoded);
        // These labels are returned only to the publishing administrator.
        // Never summarize arbitrary text, person names, contact or login fields.
        const label = cols.filter(c => /^(?:title|label|category|status|slug)$/i.test(c) && c !== pk[0].name)
          .map(c => row[c]).find(v => typeof v === "string" && /^[\p{L}\p{N}][\p{L}\p{N} ._’'&,-]{0,71}$/u.test(v)
            && !/\d{5}|(?:password|secret|token|credential|private)/i.test(v));
        if (typeof label === "string") {
          offer.labels ??= Object.create(null) as Record<string,string>;
          offer.labels[String(key)] = label;
        }
        offer.keys.push(String(key));
        values.push(vals);
      }
      if (new Set(offer.keys).size !== rows || offer.reason) {
        offer.keys = [];
        delete offer.labels;
        offer.reason ??= "Ambiguous keys.";
        continue;
      }
      remaining -= rows;
      const batch: Batch = { table: name, columns: cols, values };
      if (starter) {
        offer.starterRows = starter.count;
        batch.starter = { ...starter, key: pk[0].name };
      }
      records.set(name, batch);
    }
  } finally {
    file?.close();
  }
  const base = hash.update(JSON.stringify(tables)).digest("hex");
  const starters = [...records.values()].flatMap((b) => b.starter ? [b.starter.digest] : []);
  // A varying default (e.g. the current time) must not block publishing without an import.
  const revision = starters.length ? base + "." + createHash("sha256").update(starters.join("")).digest("hex") : base;
  const plan = { engine, revision, changes, risks, tables };
  function select(input: unknown) {
    if (risks.length) throw Error("Possible data loss. " + risks.join(". "));
    if (input === undefined) return [];
    const request = input as { revision: string; selections: Choice[] };
    if (!Array.isArray(request?.selections) || typeof request.revision !== "string" ||
        (request.selections.length ? request.revision !== revision : request.revision.split(".")[0] !== base))
      throw Error("Database plan changed. Review publication again.");
    const batches: Batch[] = [];
    const seen = new Set<string>();
    for (const selection of request.selections) {
      const batch = records.get(selection?.table);
      if (
        !batch ||
        seen.has(batch.table) ||
        !Array.isArray(selection.keys) ||
        new Set(selection.keys).size !== selection.keys.length
      )
        throw Error("Invalid first import selection.");
      seen.add(batch.table);
      const keys = tables.find((t) => t.name === batch.table)!.keys;
      const values = selection.keys.map((k) => batch.values[keys.indexOf(k)]);
      if (values.some((v) => !v)) throw Error("Unknown preview key.");
      if (values.length) batches.push({ ...batch, values });
    }
    return batches;
  }
  return { plan, select };
}

export async function applySelection(db: Database, batches: Batch[]) {
  if (!batches.length) return;

  try {
    if (db.postgres)
      return await withClient(db.postgres, async (c) => {
        await c.query("BEGIN");
        try {
          await c.query("SET CONSTRAINTS ALL DEFERRED");
          // PostgreSQL checks ordinary (non-deferrable) references immediately.
          // Insert parents first even when the UI lists dependent tables first.
          const { rows: links } = await c.query<{
            child: string;
            parent: string;
          }>(`SELECT ch.relname AS child,par.relname AS parent
          FROM pg_constraint fk JOIN pg_class ch ON ch.oid=fk.conrelid JOIN pg_class par ON par.oid=fk.confrelid
          WHERE fk.contype='f' AND NOT fk.condeferrable AND ch.relnamespace='public'::regnamespace
          AND par.relnamespace=ch.relnamespace AND ch.oid<>par.oid`);
          const pending = new Map(batches.map((b) => [b.table, b]));
          while (pending.size) {
            const b = [...pending.values()].find(
              (item) => !links.some((l) => l.child === item.table && pending.has(l.parent)),
            );
            if (!b) throw Error("Cyclic references");
            pending.delete(b.table);
            await c.query("LOCK TABLE public." + ident(b.table) + " IN SHARE ROW EXCLUSIVE MODE");
            if (b.starter) verifyStarter(b, await postgresStarters(c, b.table));
            else if ((await c.query("SELECT 1 FROM public." + ident(b.table) + " LIMIT 1")).rows.length) throw new StarterMismatch();
            const tuples = b.values.map(
              (_, i) => "(" + b.columns.map((_, j) => "$" + (i * b.columns.length + j + 1)).join(",") + ")",
            );
            const sql =
              "INSERT INTO public." +
              ident(b.table) +
              " (" +
              b.columns.map(ident).join(",") +
              ") VALUES " +
              tuples.join(",") + mergeStarter(b);
            const result = await c.query(sql, b.values.flat());
            if (result.rowCount !== b.values.length) throw Error("Unexpected row count");
            if (b.starter) {
              const keys = new Set(result.rows.map((r) => r.imported_key));
              const index = b.columns.indexOf(b.starter.key);
              if (b.values.some((row) => !keys.has(String(row[index])))) throw new StarterMismatch();
            }
            await advanceSequences(c, b.table, b.columns, "public");
          }
          await c.query("COMMIT");
        } catch (err) {
          await c.query("ROLLBACK");
          throw err;
        }
      });
    const file = open(db.sqlite, false);
    try {
      file.exec("BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON;");
      for (const b of batches) {
        if (b.starter) verifyStarter(b, sqliteStarters(file, b.table));
        else if (file.prepare("SELECT 1 FROM " + ident(b.table) + " LIMIT 1").get()) throw new StarterMismatch();
        const stmt = file.prepare(
          "INSERT OR ABORT INTO " +
            ident(b.table) +
            " (" +
            b.columns.map(ident).join(",") +
            ") VALUES (" +
            b.columns.map(() => "?").join(",") +
            ")" + mergeStarter(b),
        );
        for (const row of b.values) {
          if (b.starter) {
            if (stmt.get(...row)?.imported_key !== String(row[b.columns.indexOf(b.starter.key)])) throw new StarterMismatch();
          } else if (stmt.run(...row).changes !== 1) throw Error("Unexpected row count");
        }
      }
      file.exec("COMMIT");
    } finally {
      file.close();
    }
  } catch (error) {
    if (error instanceof StarterMismatch)
      throw Error("No preview rows copied. The destination differs from the checked starter rows. Review publication again.");
    throw Error("No preview rows copied. Check for existing records, required fields or missing references.");
  }
}
