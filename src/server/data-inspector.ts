import { existsSync, lstatSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { scryptAsync } from "./security/scrypt.js";
import { DatabaseSync } from "node:sqlite";
import type { AppUserSummary, TableSchemaInfo } from "../shared/types.js";

function quoteIdent(name: string): string {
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
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r") {
      if (csvText[i + 1] === "\n") i++;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else if (ch === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }
  return rows.filter((r) => r.some((cell) => cell !== ""));
}

export function serializeCsv(columns: string[], rows: Array<Record<string, unknown>>): string {
  const esc = (val: unknown): string => {
    let str = val === null || val === undefined ? "" : String(val);
    if (/^[=+\-@\t\r]/.test(str) && !/^-[0-9]+(\.[0-9]+)?$/.test(str)) {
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

export class DataInspector {
  constructor(private readonly appDbPath: string, private readonly readOnly = false) {}

  private withDb<T>(fn: (db: DatabaseSync) => T): T {
    if (this.readOnly) {
      for(const suffix of ["","-wal","-shm","-journal"]){
        const file=lstatSync(this.appDbPath+suffix,{throwIfNoEntry:false});
        if(file&&(!file.isFile()||file.nlink!==1))throw Error("Unsafe preview database");
      }
      const db = new DatabaseSync(this.appDbPath, { readOnly: true });
      try { db.exec("PRAGMA busy_timeout=250; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");return fn(db); } finally { db.close(); }
    }
    if (!existsSync(this.appDbPath)) {
      const db = new DatabaseSync(this.appDbPath);
      db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
      try {
        return fn(db);
      } finally {
        db.close();
      }
    }
    const db = new DatabaseSync(this.appDbPath);
    db.exec("PRAGMA busy_timeout = 5000;");
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  private assertValidTable(db: DatabaseSync, tableName: string): {
    columns: TableSchemaInfo["columns"];
    pkColumn: string | null;
  } {
    const exists = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? AND name NOT LIKE 'sqlite_%'")
      .get(tableName) as { name: string } | undefined;
    if (!exists) {
      throw new Error(`Unknown table: ${tableName}`);
    }
    const infoRows = db.prepare(`PRAGMA table_info(${quoteIdent(tableName)})`).all() as Array<{
      name: string;
      type: string;
      notnull: number;
      pk: number;
    }>;
    const columns = infoRows.map((c) => ({
      name: c.name,
      type: c.type || "TEXT",
      pk: c.pk > 0,
      notnull: c.notnull > 0
    }));
    const pk = columns.find((c) => c.pk)?.name ?? null;
    return { columns, pkColumn: pk };
  }

  listTables(): TableSchemaInfo[] {
    if (!existsSync(this.appDbPath)) return [];
    if (this.readOnly && ["", "-wal", "-shm", "-journal"].some(suffix => {
      const file = lstatSync(this.appDbPath + suffix, { throwIfNoEntry: false });
      return file && (!file.isFile() || file.nlink !== 1);
    })) return [];
    return this.withDb((db) => {
      const tableRows = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
        .all() as Array<{ name: string }>;

      return tableRows.map((t) => {
        const { columns } = this.assertValidTable(db, t.name);
        const cnt = db
          .prepare(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(t.name)}`)
          .get() as { cnt: number };
        return {
          name: t.name,
          rowCount: cnt?.cnt ?? 0,
          columns
        };
      });
    });
  }

  queryRows(
    tableName: string,
    search = "",
    limit = 50,
    offset = 0
  ): {
    columns: TableSchemaInfo["columns"];
    rows: Array<Record<string, unknown>>;
    total: number;
    limit: number;
    offset: number;
  } {
    return this.withDb((db) => {
      const { columns } = this.assertValidTable(db, tableName);
      const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
      const safeOffset = Math.max(0, Math.floor(offset));
      const q = quoteIdent(tableName);

      const trimmed = search.trim();
      if (!trimmed || columns.length === 0) {
        const totalRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ${q}`).get() as { cnt: number };
        const rows = db
          .prepare(`SELECT rowid AS _aloha_rowid, * FROM ${q} ORDER BY rowid DESC LIMIT ? OFFSET ?`)
          .all(safeLimit, safeOffset) as Array<Record<string, unknown>>;
        return { columns, rows, total: totalRow.cnt, limit: safeLimit, offset: safeOffset };
      }

      const likeExpr = columns
        .map((c) => `COALESCE(CAST(${quoteIdent(c.name)} AS TEXT), '') LIKE ?`)
        .join(" OR ");
      const params = columns.map(() => `%${trimmed}%`);
      const totalRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${q} WHERE ${likeExpr}`)
        .get(...params) as { cnt: number };
      const rows = db
        .prepare(`SELECT rowid AS _aloha_rowid, * FROM ${q} WHERE ${likeExpr} ORDER BY rowid DESC LIMIT ? OFFSET ?`)
        .all(...params, safeLimit, safeOffset) as Array<Record<string, unknown>>;

      return { columns, rows, total: totalRow.cnt, limit: safeLimit, offset: safeOffset };
    });
  }

  insertRow(tableName: string, data: Record<string, unknown>): Record<string, unknown> | null {
    return this.withDb((db) => {
      const { columns } = this.assertValidTable(db, tableName);
      const allowed = new Set(columns.map((c) => c.name));
      const keys = Object.keys(data).filter((k) => allowed.has(k) && data[k] !== undefined);
      let info: { lastInsertRowid: number | bigint };
      if (keys.length === 0) {
        info = db.prepare(`INSERT INTO ${quoteIdent(tableName)} DEFAULT VALUES`).run();
      } else {
        const colsSql = keys.map(quoteIdent).join(", ");
        const placeholders = keys.map(() => "?").join(", ");
        const values = keys.map((k) => (data[k] === "" ? null : (data[k] as string | number | null)));
        info = db.prepare(`INSERT INTO ${quoteIdent(tableName)} (${colsSql}) VALUES (${placeholders})`).run(...values);
      }
      return (
        (db
          .prepare(`SELECT rowid AS _aloha_rowid, * FROM ${quoteIdent(tableName)} WHERE rowid = ?`)
          .get(info.lastInsertRowid) as Record<string, unknown> | undefined) ?? null
      );
    });
  }

  private resolveSafePkColumn(columns: TableSchemaInfo["columns"], defaultPk: string | null, requestedPk?: string): string {
    if (requestedPk === "_aloha_rowid" || requestedPk === "rowid") return "rowid";
    if (requestedPk && columns.some((c) => c.name === requestedPk)) {
      return quoteIdent(requestedPk);
    }
    return defaultPk ? quoteIdent(defaultPk) : "rowid";
  }

  updateRow(
    tableName: string,
    rowId: string | number,
    data: Record<string, unknown>,
    requestedPkColumn?: string
  ): Record<string, unknown> | null {
    return this.withDb((db) => {
      const { columns, pkColumn } = this.assertValidTable(db, tableName);
      const allowed = new Set(columns.map((c) => c.name));
      const keys = Object.keys(data).filter((k) => allowed.has(k) && k !== "_aloha_rowid");
      const idCol = this.resolveSafePkColumn(columns, pkColumn, requestedPkColumn);
      if (keys.length > 0) {
        const assignments = keys.map((k) => `${quoteIdent(k)} = ?`).join(", ");
        const values = keys.map((k) => data[k] as string | number | null);
        db.prepare(`UPDATE ${quoteIdent(tableName)} SET ${assignments} WHERE ${idCol} = ?`).run(...values, rowId);
      }
      return (
        (db
          .prepare(`SELECT rowid AS _aloha_rowid, * FROM ${quoteIdent(tableName)} WHERE ${idCol} = ?`)
          .get(rowId) as Record<string, unknown> | undefined) ?? null
      );
    });
  }

  deleteRow(tableName: string, rowId: string | number, requestedPkColumn?: string): void {
    this.withDb((db) => {
      const { columns, pkColumn } = this.assertValidTable(db, tableName);
      const idCol = this.resolveSafePkColumn(columns, pkColumn, requestedPkColumn);
      db.prepare(`DELETE FROM ${quoteIdent(tableName)} WHERE ${idCol} = ?`).run(rowId);
    });
  }

  exportCsv(tableName: string): string {
    return this.withDb((db) => {
      const { columns } = this.assertValidTable(db, tableName);
      const colNames = columns.map((c) => c.name);
      const rows = db
        .prepare(`SELECT * FROM ${quoteIdent(tableName)} ORDER BY rowid ASC LIMIT 10000`)
        .all() as Array<Record<string, unknown>>;
      return serializeCsv(colNames, rows);
    });
  }

  importCsv(tableName: string, csvText: string): { imported: number } {
    return this.withDb((db) => {
      const { columns } = this.assertValidTable(db, tableName);
      const allowed = new Set(columns.map((c) => c.name));
      const parsed = parseCsv(csvText);
      if (parsed.length < 2) {
        throw new Error("CSV must include a header row and at least one data row");
      }
      const headers = parsed[0].map((h) => h.trim());
      const validCols = headers.filter((h) => allowed.has(h));
      if (validCols.length === 0) {
        throw new Error("CSV headers do not match any table columns");
      }

      const colsSql = validCols.map(quoteIdent).join(", ");
      const placeholders = validCols.map(() => "?").join(", ");
      const stmt = db.prepare(`INSERT INTO ${quoteIdent(tableName)} (${colsSql}) VALUES (${placeholders})`);

      let imported = 0;
      db.exec("BEGIN");
      try {
        for (const row of parsed.slice(1)) {
          const vals = validCols.map((col) => {
            const idx = headers.indexOf(col);
            const raw = row[idx] ?? "";
            return raw === "" ? null : raw;
          });
          stmt.run(...vals);
          imported++;
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return { imported };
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
