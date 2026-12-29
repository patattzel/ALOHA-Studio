import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { serialize } from "node:v8";
import type { TimeMachine } from "./versioning/time-machine.js";

export interface TableReview {
  name: string;
  rows: number;
  references: string[];
  brokenLinks: number;
  candidate: boolean;
}

// Missing literal references are a lead for the owner, never proof of disuse.
// Fail closed on incomplete scans and exclude platform tables and virtual tables.
function sources(root: string) {
  let budget = 8 * 1024 * 1024;
  let remaining = 5000;
  const words = new Set<string>();
  function scan(dir: string) {
    for (const entry of readdirSync(dir, {withFileTypes:true})) {
      if ([".git","data","uploads","node_modules"].includes(entry.name)) continue;
      if (--remaining < 0) throw Error("Too many files for automatic review");
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) throw Error("Cannot review a linked workspace");
      if (entry.isDirectory()) scan(path);
      else if (entry.isFile() && /\.(?:e?tlua|lua|sql|js|mjs|json|html)$/i.test(entry.name)) {
        const st = lstatSync(path);
        if (!st.isFile() || (budget -= st.size) < 0) throw Error("Workspace too large for automatic review");
        for (const match of readFileSync(path,"utf8").matchAll(/[a-z_][a-z0-9_]*/gi)) words.add(match[0].toLowerCase());
      }
    }
  }
  scan(root);
  return words;
}

export class DataReview {
  constructor(private tm: TimeMachine, private liveRoot: () => string | undefined) {}

  private scan(db: DatabaseSync): TableReview[] {
    const live = this.liveRoot();
    if (!live) throw Error("No live version available");
    // Bound synchronous scans on Studio's request thread.
    const pages = Number(db.prepare("PRAGMA page_count").get()!.page_count);
    const pageSize = Number(db.prepare("PRAGMA page_size").get()!.page_size);
    if (pages * pageSize > 64 * 1024 * 1024) throw Error("Database too large for automatic review");
    const published = sources(live);
    const draft = sources(this.tm.options.appRepoDir);
    const schema = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL").all();
    if (schema.length > 500) throw Error("Schema too large for automatic review");
    const links = new Map<string,number>();
    for (const row of db.prepare("PRAGMA foreign_key_check").iterate()) {
      const name = String(row.table);
      links.set(name, (links.get(name) ?? 0) + 1);
    }
    const results: TableReview[] = [];
    for (const row of db.prepare("PRAGMA table_list").all()) {
      const name = String(row.name);
      if (row.schema !== "main" || row.type !== "table" || !/^[a-z][a-z0-9_]{0,62}$/i.test(name) || /^(sqlite_|aloha_)/i.test(name)) continue;
      const references = [];
      const key = name.toLowerCase();
      if (draft.has(key)) references.push("draft");
      if (published.has(key)) references.push("live");
      const token = new RegExp("\\b" + name + "\\b","i");
      if (schema.some(item => (item.type === "trigger" && item.tbl_name === name) ||
        (item.tbl_name !== name && token.test(String(item.sql))))) references.push("database");
      const brokenLinks = links.get(name) ?? 0;
      const rows = Number(db.prepare('SELECT COUNT(*) AS n FROM "' + name + '"').get()!.n);
      results.push({name,rows,references,brokenLinks,candidate:!references.length && !brokenLinks});
    }
    return results;
  }

  private open(readOnly = true) {
    const db = new DatabaseSync(this.tm.options.appDbPath,{readOnly});
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1500");
    return db;
  }
  review() {
    const db = this.open();
    try { return this.scan(db); } finally { db.close(); }
  }

  // An authenticated owner must preview the exact data before approving removal.
  // No row values are returned to agents. Large tables require a manual migration.
  private plan(db: DatabaseSync, name: string) {
    const table = this.scan(db).find(t => t.name === name);
    if (!table?.candidate || table.rows > 2000) throw Error("Table is referenced, protected or too large for quick cleanup.");
    const digest = createHash("sha256");
    digest.update(serialize(db.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name=? ORDER BY name").all(name)));
    const stmt = db.prepare('SELECT * FROM "' + table.name + '"');
    stmt.setReadBigInts(true);
    let size = 0;
    for (const row of stmt.iterate()) {
      const data = serialize(row);
      if ((size += data.length) > 8 * 1024 * 1024) throw Error("Table too large for quick cleanup.");
      digest.update(data);
    }
    return {...table, revision:digest.digest("hex")};
  }
  preview(name: string) {
    const db = this.open();
    try { return this.plan(db,name); } finally { db.close(); }
  }
  async remove(name: string, revision: string, confirm: string) {
    if (!name || name !== confirm || !revision) throw Error("Type the exact table name to confirm");
    const db = this.open(false);
    try {
      if(this.plan(db,name).revision!==revision)throw Error("Table changed. Review it again.");
      const before=db.prepare("PRAGMA data_version").get()?.data_version;
      const backup=await this.tm.takeDbSnapshot();
      db.exec("BEGIN IMMEDIATE");
      try {
        const table = this.plan(db,name);
        if (table.revision !== revision) throw Error("Table changed. Review it again.");
        if(db.prepare("PRAGMA data_version").get()?.data_version!==before)throw Error("Table changed. Review it again.");
        if (!backup || this.plan(db,name).revision !== revision) throw Error("Cleanup cancelled. Review the table again.");
        db.exec('DROP TABLE "' + table.name + '"');
        db.exec("COMMIT");
        return {name,rows:table.rows,snapshot:backup.filename};
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    } finally { db.close(); }
  }
}
