import { existsSync, lstatSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { scryptAsync } from "./security/scrypt.js";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { AppUserSummary, TableSchemaInfo } from "../shared/types.js";

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export async function hashScryptPassword(password: string): Promise<string> {
  if (typeof password !== "string" || password.length > 4096) throw Error("Invalid password length");
  const salt = randomBytes(16).toString("hex");
  const N = 16384;
  const r = 8;
  const p = 1;
  const derived = await scryptAsync(password, Buffer.from(salt, "hex"), 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt}$${derived.toString("hex")}`;
}

export function parseCsv(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  function finishField() {
    if (row.length >= 2000) throw new TableError("Use up to 2,000 CSV columns.");
    row.push(field);
    field = "";
    closed = false;
  }
  function finishRow() {
    if (!row.length && !field && !closed) return;
    finishField();
    if (rows.length >= 10001) throw new TableError("Use up to 10,000 data rows.");
    rows.push(row);
    row = [];
  }
  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (csvText[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === ",") {
      finishField();
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && csvText[i + 1] === "\n") i++;
      finishRow();
    } else if (closed || (ch === '"' && field)) {
      throw new TableError("Check CSV quoting.");
    } else if (ch === '"') {
      quoted = true;
    } else {
      field += ch;
    }
  }
  if (quoted) throw new TableError("Unterminated CSV field.");
  finishRow();
  return rows;
}

export function serializeCsv(columns: string[], rows: Array<Record<string, unknown>>): string {
  const esc = (val: unknown): string => {
    let str = val === null || val === undefined ? "" : String(val);
    if (/^(?:\s*[=+\-@]|[\t\r\n])/.test(str) && !/^-[0-9]+(\.[0-9]+)?$/.test(str)) {
      str = `'${str}`;
    }
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const header = columns.map(esc).join(",");
  const lines = rows.map((row) => columns.map((col) => esc(row[col])).join(","));
  return [header, ...lines].join("\r\n") + "\r\n";
}

// TableError messages are safe to return to a browser. Driver errors can include
// credentials, connection details, SQL text and conflicting row values.
export class TableError extends Error {}
export type Columns = TableSchemaInfo["columns"];
export type Filter = { column: string; value: string };

export function visibleTable(name: string) {
  return !!name && !/^(?:sqlite_|_?aloha_|pg_)/i.test(name) && !name.includes("\0");
}

export function protectedColumn(name: string, type: string) {
  return /pass(?:word|wd|phrase)|secret|credential|token|session|api[_-]?key|private[_-]?key|^pin$|^__proto__$/i.test(name)
    || /^(?:blob|bytea)$/i.test(type);
}

function projection(columns: Columns) {
  return columns.map(c => {
    const q = quoteIdent(c.name);
    if (c.protected) return "'[hidden]' AS " + q;
    // SQLite permits binary content in ordinary text fields.
    return "CASE WHEN typeof(" + q + ")='blob' THEN '[binary]' ELSE " + q + " END AS " + q;
  }).join(", ");
}

// Keep row identities exact even beyond the JSON safe integer range.
function readRows(db: DatabaseSync, sql: string, params: SQLInputValue[] = []) {
  const stmt = db.prepare(sql);
  stmt.setReadBigInts(true);
  const rows = stmt.all(...params);
  for (const row of rows) {
    for (const [name, value] of Object.entries(row)) {
      if (typeof value === "bigint") row[name] = Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
    }
  }
  return rows;
}

export function writableKeys(columns: Columns, data: Record<string, unknown>, update = false) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new TableError("Supply row fields.");
  const keys = Object.keys(data);
  if (keys.some(k => {
    const c = columns.find(col => col.name === k);
    const v = data[k];
    return !c || c.protected || c.generated || (update && c.pk) ||
      !(v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v)));
  })) throw new TableError("Check column names, types and read-only fields.");
  if (update && !keys.length) throw new TableError("Choose a field to update.");
  return keys;
}

export function csvInput(columns: Columns, text: string) {
  if (Buffer.byteLength(text) > 4 * 1024 * 1024) throw new TableError("Use CSV files up to 4 MiB.");
  const [header, ...rows] = parseCsv(text.replace(/^\uFEFF/, ""));
  if (!header || !rows.length || rows.length > 10000) throw new TableError("Include a header and 1 to 10,000 data rows.");
  const keys = header.map(h => h.trim());
  if (new Set(keys).size !== keys.length || rows.some(r => r.length !== keys.length)) {
    throw new TableError("Use unique CSV headers and the same number of fields in every row.");
  }
  writableKeys(columns, Object.fromEntries(keys.map(k => [k, null])));
  return { keys, rows };
}

export function csvColumns(columns: Columns) {
  const names = columns.filter(c => !c.protected && !c.generated).map(c => c.name);
  if (!names.length) throw new TableError("No exportable columns.");
  return names;
}

export function checkedCsv(names: string[], rows: Array<Record<string, unknown>>) {
  if (rows.length > 10000) throw new TableError("CSV exports support up to 10,000 rows.");
  return serializeCsv(names, rows);
}

export function whereClause(columns: Columns, search: string, filter: Filter | undefined, postgres: boolean) {
  const clauses: string[] = [];
  const params: string[] = [];
  const bind = (value: string) => {
    params.push(value);
    return postgres ? "$" + params.length : "?";
  };
  const visible = columns.filter(c => !c.protected);
  const textOf = (name: string) => {
    const q = quoteIdent(name);
    const value = "CAST(" + q + " AS TEXT)";
    return postgres ? value : "CASE WHEN typeof(" + q + ") <> 'blob' THEN " + value + " END";
  };
  if (search.trim()) {
    const terms = visible.map(c => {
      const text = textOf(c.name);
      const needle = bind(search.trim());
      return (postgres ? "strpos" : "instr") + "(lower(" + text + "), lower(" + needle + ")) > 0";
    });
    clauses.push(terms.length ? "(" + terms.join(" OR ") + ")" : "1=0");
  }
  if (filter) {
    if (!visible.some(c => c.name === filter.column)) throw new TableError("Choose a visible filter column.");
    clauses.push(textOf(filter.column) + " = " + bind(filter.value));
  }
  return { where: clauses.length ? " WHERE " + clauses.join(" AND ") : "", params };
}

// Never let a caller supply an arbitrary WHERE column for a mutation.
export function rowKey(columns: Columns, requested?: string, rowid = false) {
  const primary = columns.filter(c => c.pk);
  if (primary.length === 1 && !primary[0].protected && (!requested || primary[0].name === requested)) {
    return quoteIdent(primary[0].name);
  }
  if (!primary.length && rowid && (!requested || requested === "_aloha_rowid" || requested === "rowid")) return "rowid";
  throw new TableError("A single visible primary key is required for row edits.");
}

export class DataInspector {
  readonly engine = "sqlite";
  constructor(private readonly appDbPath: string, private readonly readOnly = false, private readonly preview = readOnly) {}

  private withDb<T>(fn: (db: DatabaseSync) => T): T {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const file = lstatSync(this.appDbPath + suffix, { throwIfNoEntry: false });
      if ((!suffix && !file && this.preview) || (file && (!file.isFile() || file.nlink !== 1))) {
        throw new TableError("Database unavailable. Open the application and retry.");
      }
    }
    const create = !existsSync(this.appDbPath);
    const db = new DatabaseSync(this.appDbPath, { readOnly: this.readOnly });
    try {
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON");
      if (this.readOnly) db.exec("PRAGMA busy_timeout=250; PRAGMA query_only=ON");
      else db.exec("PRAGMA busy_timeout=1500");
      if (create) db.exec("PRAGMA journal_mode=WAL");
      return fn(db);
    } finally {
      db.close();
    }
  }

  private table(db: DatabaseSync, name: string) {
    const table = visibleTable(name) && db.prepare(
      "SELECT wr FROM pragma_table_list WHERE schema='main' AND type='table' AND name=?"
    ).get(name);
    if (!table) throw new TableError("Unknown table.");
    const info = db.prepare("SELECT * FROM pragma_table_xinfo(?)").all(name);
    const singleKey = info.filter(i => i.pk).length === 1;
    const columns = info.map(c => {
      const name = String(c.name), type = String(c.type || "TEXT");
      return {
        name, type, pk: !!c.pk, notnull: !!c.notnull,
        generated: !!c.hidden, protected: protectedColumn(name, type),
        hasDefault: c.dflt_value !== null ||
          (!table.wr && !!c.pk && type.toUpperCase() === "INTEGER" && singleKey)
      };
    });
    const rowid = !table.wr && !columns.some(c => /^(?:rowid|_aloha_rowid)$/i.test(c.name));
    const fields = (rowid && !columns.some(c=>c.pk) ? "rowid AS _aloha_rowid, " : "") + projection(columns);
    const order = rowid ? "rowid" : columns.filter(c => c.pk).map(c => quoteIdent(c.name)).join(", ");
    return { columns, rowid, fields, order, q: quoteIdent(name) };
  }

  listTables(): TableSchemaInfo[] {
    if (!existsSync(this.appDbPath) && !this.preview) return [];
    return this.withDb(db => {
      const tables = db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' ORDER BY name").all();
      return tables.map(t => String(t.name)).filter(visibleTable).map(name => {
        const { columns, q } = this.table(db, name);
        const rowCount = Number(db.prepare("SELECT COUNT(*) AS n FROM " + q).get()?.n);
        return { name, rowCount, columns };
      });
    });
  }

  queryRows(name: string, search = "", limit = 50, offset = 0, filter?: Filter) {
    return this.withDb(db => {
      const { columns, fields, order, q } = this.table(db, name);
      limit = Math.min(200, Math.max(1, Math.floor(limit)));
      offset = Math.max(0, Math.floor(offset));
      const { where, params } = whereClause(columns, search, filter, false);
      const total = Number(db.prepare("SELECT COUNT(*) AS n FROM " + q + where).get(...params)?.n);
      const sort = order ? " ORDER BY " + order + " DESC" : "";
      const rows = readRows(db, "SELECT " + fields + " FROM " + q + where + sort + " LIMIT ? OFFSET ?", [...params, limit, offset]);
      return { columns, rows, total, limit, offset };
    });
  }

  insertRow(name: string, data: Record<string, unknown>) {
    return this.withDb(db => {
      const { columns, fields, q } = this.table(db, name);
      const keys = writableKeys(columns, data);
      const input = keys.length
        ? "(" + keys.map(quoteIdent).join(",") + ") VALUES (" + keys.map(() => "?").join(",") + ")"
        : "DEFAULT VALUES";
      const [row] = readRows(db, "INSERT OR ABORT INTO " + q + " " + input + " RETURNING " + fields,
        keys.map(k => data[k] as SQLInputValue));
      if (!row) throw new TableError("Row was not inserted.");
      return row;
    });
  }

  updateRow(name: string, id: string | number, data: Record<string, unknown>, requested?: string) {
    return this.withDb(db => {
      const { columns, fields, q, rowid } = this.table(db, name);
      const keys = writableKeys(columns, data, true);
      const key = rowKey(columns, requested, rowid);
      const set = keys.map(k => quoteIdent(k) + " = ?").join(", ");
      const [row] = readRows(db, "UPDATE OR ABORT " + q + " SET " + set + " WHERE " + key + " = ? RETURNING " + fields,
        [...keys.map(k => data[k] as SQLInputValue), id]);
      if (!row) throw new TableError("Row no longer exists.");
      return row;
    });
  }

  deleteRow(name: string, id: string | number, requested?: string) {
    this.withDb(db => {
      const { columns, q, rowid } = this.table(db, name);
      const key = rowKey(columns, requested, rowid);
      if (!db.prepare("DELETE FROM " + q + " WHERE " + key + " = ?").run(id).changes) {
        throw new TableError("Row no longer exists.");
      }
    });
  }

  exportCsv(name: string) {
    return this.withDb(db => {
      const { columns, q, order } = this.table(db, name);
      const keys = csvColumns(columns);
      const sort = order ? " ORDER BY " + order : "";
      const fields = projection(columns.filter(c => keys.includes(c.name)));
      const rows = readRows(db, "SELECT " + fields + " FROM " + q + sort + " LIMIT 10001");
      return checkedCsv(keys, rows);
    });
  }

  importCsv(name: string, csv: string) {
    return this.withDb(db => {
      const { columns, q } = this.table(db, name);
      const { keys, rows } = csvInput(columns, csv);
      const sql = "INSERT OR ABORT INTO " + q + " (" + keys.map(quoteIdent).join(",") + ") VALUES (" + keys.map(() => "?").join(",") + ")";
      const stmt = db.prepare(sql);
      stmt.setReadBigInts(true);
      db.exec("BEGIN");
      try {
        for (const row of rows) {
          if (!stmt.run(...row.map(v => v === "" ? null : v)).changes) {
            throw new TableError("Incomplete CSV import. No rows changed.");
          }
        }
        db.exec("COMMIT");
      } catch (err) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw err;
      }
      return { imported: rows.length };
    });
  }

  listAppUsers(): { hasAuthTables: boolean; users: AppUserSummary[] } {
    if (!existsSync(this.appDbPath)) return { hasAuthTables: false, users: [] };
    return this.withDb((db) => {
      const hasTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_aloha_users'")
        .get();
      if (!hasTable) {
        return { hasAuthTables: false, users: [] };
      }
      const users = db
        .prepare(
          `SELECT id, email, display_name, role, email_verified, disabled, created_at, last_login_at
           FROM _aloha_users
           ORDER BY id ASC`
        )
        .all() as unknown as AppUserSummary[];
      return { hasAuthTables: true, users };
    });
  }

  async createAppUser(input: {
    email: string;
    displayName: string;
    password: string;
    role: "admin" | "member";
  }): Promise<AppUserSummary> {
    const email = input.email.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      throw new Error("Valid email address is required");
    }
    if (!input.password || input.password.length < 8) {
      throw new Error("Password must be at least 8 characters");
    }
    const role = input.role === "admin" ? "admin" : "member";
    const passwordHash = await hashScryptPassword(input.password);
    const now = new Date().toISOString();

    return this.withDb((db) => {
      const hasTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_aloha_users'")
        .get();
      if (!hasTable) {
        throw new Error("This app does not have user accounts enabled yet");
      }
      const res = db
        .prepare(
          `INSERT INTO _aloha_users (email, password_hash, display_name, role, email_verified, disabled, created_at)
           VALUES (?, ?, ?, ?, 1, 0, ?)`
        )
        .run(email, passwordHash, input.displayName.trim() || email.split("@")[0], role, now);
      return db
        .prepare(
          `SELECT id, email, display_name, role, email_verified, disabled, created_at, last_login_at
           FROM _aloha_users WHERE id = ?`
        )
        .get(res.lastInsertRowid) as unknown as AppUserSummary;
    });
  }

  async updateAppUser(
    id: number,
    patch: { role?: "admin" | "member"; disabled?: boolean; displayName?: string; newPassword?: string }
  ): Promise<AppUserSummary> {
    const passwordHash = patch.newPassword && patch.newPassword.length >= 8 ? await hashScryptPassword(patch.newPassword) : null;
    return this.withDb((db) => {
      const existing = db.prepare("SELECT id, role, disabled FROM _aloha_users WHERE id = ?").get(id) as
        | { id: number; role: string; disabled: number }
        | undefined;
      if (!existing) throw new Error("User not found");

      if (patch.role) {
        db.prepare("UPDATE _aloha_users SET role = ? WHERE id = ?").run(
          patch.role === "admin" ? "admin" : "member",
          id
        );
      }
      if (typeof patch.displayName === "string" && patch.displayName.trim()) {
        db.prepare("UPDATE _aloha_users SET display_name = ? WHERE id = ?").run(
          patch.displayName.trim().slice(0, 120),
          id
        );
      }
      if (typeof patch.disabled === "boolean") {
        db.prepare("UPDATE _aloha_users SET disabled = ? WHERE id = ?").run(patch.disabled ? 1 : 0, id);
        if (patch.disabled) {
          db.prepare("DELETE FROM _aloha_sessions WHERE user_id = ?").run(id);
        }
      }
      if (passwordHash) {
        db.prepare("UPDATE _aloha_users SET password_hash = ? WHERE id = ?").run(
          passwordHash,
          id
        );
        db.prepare("DELETE FROM _aloha_sessions WHERE user_id = ?").run(id);
      }
      return db
        .prepare(
          `SELECT id, email, display_name, role, email_verified, disabled, created_at, last_login_at
           FROM _aloha_users WHERE id = ?`
        )
        .get(id) as unknown as AppUserSummary;
    });
  }

  deleteAppUser(id: number): void {
    this.withDb((db) => {
      db.prepare("DELETE FROM _aloha_sessions WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM _aloha_auth_tokens WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM _aloha_users WHERE id = ?").run(id);
    });
  }
}
