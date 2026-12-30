import { Pool, type PoolClient } from "pg";
import type { AppUserSummary, TableSchemaInfo } from "../shared/types.js";
import {
  checkedCsv, csvColumns, csvInput, hashScryptPassword, protectedColumn,
  quoteIdent, rowKey, TableError, visibleTable, whereClause, writableKeys,
  type Columns, type DataInspector, type Filter
} from "./data-inspector.js";

const userFields = "id, email, display_name, role, email_verified, disabled, created_at, last_login_at";
const parameters = (n: number, offset = 0) => Array.from({ length: n }, (_, i) => "$" + (offset + i + 1)).join(", ");

// Use text for dates, bigints, JSON and arrays so the editor doesn't round,
// timezone-shift, or turn them into "[object Object]" when saving or exporting.
function projection(columns: Columns) {
  return columns.map(c => {
    const q = quoteIdent(c.name);
    if (c.protected) return "'[hidden]' AS " + q;
    return /^(?:integer|smallint|text)$/.test(c.type) ? q : q + "::text AS " + q;
  }).join(", ");
}

// Explicit imported IDs bypass nextval. Transactional RESTART keeps generated IDs
// above existing IDs without rewinding a previously used sequence on reimport.
export async function advanceSequences(db: Pick<PoolClient, "query">, table: string, keys: string[], schema?: string) {
  if (!keys.length) return;
  const result = await db.query<{ schema: string; table_schema: string; sequence: string; column_name: string; increment: string }>(`
    SELECT app.nspname AS table_schema, n.nspname AS schema, seq.relname AS sequence, a.attname AS column_name, s.seqincrement AS increment
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace app ON app.oid=c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum>0
    JOIN pg_catalog.pg_depend d ON d.refobjid=c.oid AND d.refobjsubid=a.attnum
      AND d.classid='pg_class'::regclass AND d.refclassid='pg_class'::regclass AND d.deptype IN ('a','i')
    JOIN pg_catalog.pg_class seq ON seq.oid=d.objid AND seq.relkind='S'
    JOIN pg_catalog.pg_namespace n ON n.oid=seq.relnamespace
    JOIN pg_catalog.pg_sequence s ON s.seqrelid=seq.oid
    WHERE app.nspname=COALESCE($3::text,current_schema()::text) AND c.relname=$1::text AND a.attname=ANY($2::text[])
  `, [table, keys, schema ?? null]);
  for (const row of result.rows) {
    const seq = quoteIdent(row.schema) + "." + quoteIdent(row.sequence);
    const step = BigInt(row.increment);
    const aggregate = step > 0n ? "max" : "min";
    const edge = (await db.query("SELECT " + aggregate + "(" + quoteIdent(row.column_name) +
      ") AS edge FROM " + quoteIdent(row.table_schema) + "." + quoteIdent(table))).rows[0].edge;
    if (edge === null) continue;
    const state = (await db.query("SELECT last_value, is_called FROM " + seq)).rows[0];
    const next = BigInt(state.last_value) + (state.is_called ? step : 0n);
    if (step > 0n ? next <= BigInt(edge) : next >= BigInt(edge)) {
      await db.query("ALTER SEQUENCE " + seq + " RESTART WITH " + (BigInt(edge) + step).toString());
    }
  }
}

export class PostgresInspector {
  readonly engine = "postgres";
  private activePool?: Pool;

  constructor(private readonly url: string) {}

  private get pool() {
    if (this.activePool) return this.activePool;
    this.activePool = new Pool({
      connectionString: this.url, max: 4, connectionTimeoutMillis: 5000,
      statement_timeout: 10000, lock_timeout: 3000, idleTimeoutMillis: 5000, allowExitOnIdle: true
    });
    this.activePool.on("error", () => console.warn("Live database connection closed."));
    return this.activePool;
  }

  async close() {
    const pool = this.activePool;
    this.activePool = undefined;
    await pool?.end();
  }

  private async transaction<T>(run: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    let broken = false;
    const onError = () => { broken = true; };
    db.on("error", onError);
    try {
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      const result = await run(db);
      await db.query("COMMIT");
      return result;
    } catch (err) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      db.off("error", onError);
      db.release(broken);
    }
  }

  // Follow the same default schema as Lapis. Restrict browsing to ordinary and
  // partitioned application tables, excluding views, inherited rows and system tables.
  private async schemas(db: PoolClient, table?: string) {
    const { rows } = await db.query<{
      schema: string; name: string; partitioned: boolean; column_name: string;
      type: string; notnull: boolean; pk: boolean; generated: boolean; has_default: boolean;
    }>(`
      SELECT n.nspname AS schema, c.relname AS name, c.relkind='p' AS partitioned,
        a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS type,
        a.attnotnull AS notnull, a.attgenerated <> '' OR a.attidentity='a' AS generated,
        a.atthasdef OR a.attidentity <> '' AS has_default,
        EXISTS (SELECT FROM pg_catalog.pg_constraint k
          WHERE k.conrelid=c.oid AND k.contype='p' AND a.attnum=ANY(k.conkey)) AS pk
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
      WHERE n.nspname=current_schema() AND n.nspname NOT IN ('pg_catalog','information_schema')
        AND c.relkind IN ('r','p') AND NOT c.relispartition
        AND a.attnum>0 AND NOT a.attisdropped AND ($1::text IS NULL OR c.relname=$1::text)
      ORDER BY c.relname, a.attnum`, [table ?? null]);
    const result = new Map<string, { columns: Columns; q: string; target: string }>();
    for (const r of rows) {
      if (!visibleTable(r.name)) continue;
      const q = quoteIdent(r.schema) + "." + quoteIdent(r.name);
      const meta = result.get(r.name) ?? { columns: [], q, target: r.partitioned ? q : "ONLY " + q };
      meta.columns.push({
        name: r.column_name, type: r.type, notnull: r.notnull, pk: r.pk, generated: r.generated,
        hasDefault: r.has_default, protected: protectedColumn(r.column_name, r.type)
      });
      result.set(r.name, meta);
    }
    return result;
  }

  private async table(db: PoolClient, name: string) {
    const meta = (await this.schemas(db, name)).get(name);
    if (!meta) throw new TableError("Unknown table.");
    const keys = meta.columns.filter(c => c.pk).map(c => quoteIdent(c.name));
    const order = keys.length ? keys.join(", ") : "tableoid, ctid";
    return { ...meta, order };
  }

  async listTables(): Promise<TableSchemaInfo[]> {
    return this.transaction(async db => {
      const tables: TableSchemaInfo[] = [];
      for (const [name, { target, columns }] of await this.schemas(db)) {
        const result = await db.query("SELECT count(*) AS n FROM " + target);
        tables.push({ name, rowCount: Number(result.rows[0].n), columns });
      }
      return tables;
    });
  }

  async queryRows(name: string, search = "", limit = 50, offset = 0, filter?: Filter) {
    return this.transaction(async db => {
      const { columns, order, target } = await this.table(db, name);
      const { where, params } = whereClause(columns, search, filter, true);
      limit = Math.min(200, Math.max(1, Math.floor(limit)));
      offset = Math.max(0, Math.floor(offset));
      const total = Number((await db.query("SELECT count(*) AS n FROM " + target + where, params)).rows[0].n);
      const sql = "SELECT " + projection(columns) + " FROM " + target + where + " ORDER BY " + order +
        " DESC LIMIT $" + (params.length + 1) + " OFFSET $" + (params.length + 2);
      const { rows } = await db.query<Record<string, unknown>>(sql, [...params, limit, offset]);
      return { columns, rows, total, limit, offset };
    });
  }

  async insertRow(name: string, data: Record<string, unknown>) {
    return this.transaction(async db => {
      const { columns, q } = await this.table(db, name);
      const keys = writableKeys(columns, data);
      // Prevent a concurrent INSERT using a generated key during sequence adjustment.
      if (columns.some(c => c.hasDefault && keys.includes(c.name))) {
        await db.query("LOCK TABLE " + q + " IN SHARE ROW EXCLUSIVE MODE");
      }
      const input = keys.length
        ? "(" + keys.map(quoteIdent).join(",") + ") VALUES (" + parameters(keys.length) + ")"
        : "DEFAULT VALUES";
      const sql = "INSERT INTO " + q + " " + input + " RETURNING " + projection(columns);
      const result = await db.query(sql, keys.map(k => data[k]));
      if (result.rowCount !== 1) throw new TableError("Row was not inserted.");
      await advanceSequences(db, name, keys);
      return result.rows[0];
    });
  }

  async updateRow(name: string, id: string | number, data: Record<string, unknown>, requested?: string) {
    return this.transaction(async db => {
      const { columns, target } = await this.table(db, name);
      const keys = writableKeys(columns, data, true);
      const key = rowKey(columns, requested);
      const set = keys.map((k, i) => quoteIdent(k) + " = $" + (i + 2)).join(", ");
      const sql = "UPDATE " + target + " SET " + set + " WHERE " + key + " = $1 RETURNING " + projection(columns);
      const result = await db.query(sql, [id, ...keys.map(k => data[k])]);
      if (result.rowCount !== 1) throw new TableError("Row no longer exists.");
      return result.rows[0];
    });
  }

  async deleteRow(name: string, id: string | number, requested?: string) {
    await this.transaction(async db => {
      const { columns, target } = await this.table(db, name);
      const key = rowKey(columns, requested);
      const result = await db.query("DELETE FROM " + target + " WHERE " + key + " = $1", [id]);
      if (result.rowCount !== 1) throw new TableError("Row no longer exists.");
    });
  }

  async exportCsv(name: string) {
    return this.transaction(async db => {
      const { columns, order, target } = await this.table(db, name);
      const keys = csvColumns(columns);
      const sql = "SELECT " + projection(columns.filter(c => keys.includes(c.name))) +
        " FROM " + target + " ORDER BY " + order + " LIMIT 10001";
      return checkedCsv(keys, (await db.query(sql)).rows);
    });
  }

  async importCsv(name: string, csv: string) {
    return this.transaction(async db => {
      const { columns, q } = await this.table(db, name);
      const { keys, rows } = csvInput(columns, csv);
      if (columns.some(c => c.hasDefault && keys.includes(c.name))) {
        await db.query("LOCK TABLE " + q + " IN SHARE ROW EXCLUSIVE MODE");
      }
      const insert = "INSERT INTO " + q + " (" + keys.map(quoteIdent).join(",") + ") VALUES ";
      const count = Math.max(1, Math.floor(2000 / keys.length));
      for (let i = 0; i < rows.length; i += count) {
        const batch = rows.slice(i, i + count);
        const values = batch.map((_, j) => "(" + parameters(keys.length, j * keys.length) + ")");
        const result = await db.query(insert + values.join(","), batch.flat().map(v => v === "" ? null : v));
        if (result.rowCount !== batch.length) throw new TableError("Incomplete CSV import. No rows changed.");
      }
      await advanceSequences(db, name, keys);
      return { imported: rows.length };
    });
  }

  async listAppUsers() {
    return this.transaction(async db => {
      const enabled = await db.query("SELECT to_regclass('_aloha_users') IS NOT NULL AS enabled");
      if (!enabled.rows[0].enabled) return { hasAuthTables: false, users: [] };
      const { rows } = await db.query<AppUserSummary>("SELECT " + userFields + " FROM _aloha_users ORDER BY id");
      return { hasAuthTables: true, users: rows };
    });
  }

  async createAppUser(input: Parameters<DataInspector["createAppUser"]>[0]) {
    const email = input.email.trim().toLowerCase();
    if (!email.includes("@") || input.password.length < 8) {
      throw new TableError("Use a valid email and a password with at least 8 characters.");
    }
    const hash = await hashScryptPassword(input.password);
    const result = await this.pool.query<AppUserSummary>(
      "INSERT INTO _aloha_users (email, password_hash, display_name, role, email_verified, disabled, created_at) " +
      "VALUES ($1,$2,$3,$4,1,0,$5) RETURNING " + userFields,
      [email, hash, input.displayName.trim() || email.split("@")[0], input.role, new Date().toISOString()]
    );
    return result.rows[0];
  }

  async updateAppUser(id: number, patch: Parameters<DataInspector["updateAppUser"]>[1]) {
    const hash = patch.newPassword ? await hashScryptPassword(patch.newPassword) : null;
    return this.transaction(async db => {
      const result = await db.query<AppUserSummary>(
        "UPDATE _aloha_users SET role=COALESCE($2,role), disabled=COALESCE($3,disabled), " +
        "display_name=COALESCE($4,display_name), password_hash=COALESCE($5,password_hash) " +
        "WHERE id=$1 RETURNING " + userFields,
        [id, patch.role, patch.disabled === undefined ? null : Number(patch.disabled),
          patch.displayName?.trim().slice(0, 120) || null, hash]
      );
      if (result.rowCount !== 1) throw new TableError("User not found.");
      if (hash || patch.disabled) await db.query("DELETE FROM _aloha_sessions WHERE user_id=$1", [id]);
      return result.rows[0];
    });
  }

  async deleteAppUser(id: number) {
    // aloha.auth declares both dependent relations ON DELETE CASCADE.
    const result = await this.pool.query("DELETE FROM _aloha_users WHERE id=$1", [id]);
    if (result.rowCount !== 1) throw new TableError("User not found.");
  }
}
