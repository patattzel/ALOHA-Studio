import { execFile } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import pg from "pg";

const execute = promisify(execFile);
export async function withClient<T>(url: string, run: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
    lock_timeout: 3000,
  });
  client.on("error", () => {
    /* any in-flight query rejects */
  });
  try {
    await client.connect();
    return await run(client);
  } finally {
    await client.end().catch(() => {});
  }
}

// Never put the live password in argv, inherited subprocess environments or error messages.
export function pgEnv(url: string) {
  const u = new URL(url);
  return {
    PATH: process.env.PATH,
    LC_ALL: "C",
    PGHOST: u.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
    PGSSLMODE: u.searchParams.get("sslmode") || "prefer",
    PGCONNECT_TIMEOUT: "5",
  };
}

function binary(name: string) {
  const base = "/usr/lib/postgresql";
  if (existsSync(base)) {
    for (const ver of readdirSync(base).sort((a, b) => Number(b) - Number(a))) {
      const path = join(base, ver, "bin", name);
      if (existsSync(path)) return path;
    }
  }
  return name;
}

// Separate process and cluster. The app only knows the disposable non-superuser.
// A schema in the live cluster would not isolate arbitrary application queries.
export async function withPostgresSandbox<T>(
  parent: string,
  live: string | undefined,
  work: (url: string) => Promise<T>,
) {
  const root = mkdtempSync(join(parent, "pg-"));
  const data = join(root, "db");
  const port = randomInt(32000, 59000);
  const password = randomBytes(24).toString("hex");
  const url = "postgresql://rehearsal:" + password + "@127.0.0.1:" + port + "/rehearsal";
  const opts = { timeout: 30000, env: { PATH: process.env.PATH, LC_ALL: "C" } };
  let started = false,
    stage = "initialization";
  try {
    await execute(
      binary("initdb"),
      [
        "-D",
        data,
        "-U",
        "studio",
        "--no-sync",
        "--no-locale",
        "-E",
        "UTF8",
        "--auth-local=trust",
        "--auth-host=scram-sha-256",
      ],
      opts,
    );
    stage = "startup";
    // Keep the trusted Unix socket in a 0700 directory. No app code can access it.
    await execute(
      binary("pg_ctl"),
      [
        "start",
        "-w",
        "-t",
        "12",
        "-D",
        data,
        "-l",
        join(root, "pg.log"),
        "-o",
        "-h 127.0.0.1 -p " + port + " -k . -F -c shared_buffers=12MB -c max_connections=12 -c jit=off",
      ],
      opts,
    );
    started = true;
    stage = "role setup";
    const client = new pg.Client({
      host: data,
      port,
      user: "studio",
      database: "postgres",
      connectionTimeoutMillis: 5000,
    });
    try {
      await client.connect();
      await client.query("CREATE ROLE rehearsal LOGIN PASSWORD '" + password + "'");
      await client.query("CREATE DATABASE rehearsal OWNER rehearsal");
    } finally {
      await client.end();
    }
    if (live) {
      // The table browser follows the active schema. Never approve a migration
      // against public if the live application's default schema is different.
      stage = "verification of the default public schema";
      const activeSchema = await withClient(
        live,
        async (db) => (await db.query("SELECT current_schema() AS name")).rows[0].name,
      );
      if (activeSchema !== "public") throw Error();
      stage = "schema copy";
      const dump = join(root, "schema.dump");
      await execute(
        binary("pg_dump"),
        ["--format=custom", "--schema-only", "--no-owner", "--no-acl", "--schema=public", "-f", dump],
        { ...opts, env: pgEnv(live) },
      );
      await execute(
        binary("pg_restore"),
        ["--exit-on-error", "--clean", "--if-exists", "--no-owner", "--no-acl", "-d", "rehearsal", dump],
        { ...opts, env: pgEnv(url) },
      );
      // Idempotent migrations must see the same applied IDs. No user records.
      await withClient(url, async (db) => {
        if (!(await db.query("SELECT to_regclass('public._aloha_migrations') AS name")).rows[0].name) return;
        const ids = await withClient(live, (c) =>
          c.query("SELECT id, applied_at FROM public._aloha_migrations LIMIT 10001"),
        );
        if (ids.rows.length > 10000) throw Error();
        for (const row of ids.rows)
          await db.query("INSERT INTO public._aloha_migrations(id, applied_at) VALUES ($1,$2)", [
            row.id,
            row.applied_at,
          ]);
      });
    }
    stage = "check";
    return await work(url);
  } catch (error) {
    if (stage === "check") throw error;
    throw Error("PostgreSQL rehearsal failed during " + stage + ". Check server tools and database access.");
  } finally {
    if (started || existsSync(join(data, "postmaster.pid"))) {
      await execute(binary("pg_ctl"), ["stop", "-D", data, "-m", "immediate", "-w", "-t", "10"], opts).catch(() => {
        throw Error("Could not stop the temporary PostgreSQL server.");
      });
    }
    rmSync(root, { recursive: true, force: true });
  }
}

// A schema-only copy has no visitor rows to count. A statement trigger still
// fires on an empty table, including DELETE ... WHERE and TRUNCATE. Detect
// drop-and-recreate separately because the column names can remain identical.
export async function watchRehearsalDeletes(url: string) {
  const id = "guard_" + randomBytes(10).toString("hex");
  const tables = await withClient(url, async (db) => {
    const { rows } = await db.query<{ name: string; oid: number }>(`SELECT c.relname AS name,c.oid FROM pg_class c
      WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND c.relname !~* '^_?aloha_'`);
    if (!rows.length) return rows;
    await db.query(`CREATE SCHEMA ${id};
      CREATE TABLE ${id}.observed (name text PRIMARY KEY);
      CREATE FUNCTION ${id}.observe() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN INSERT INTO ${id}.observed VALUES (TG_TABLE_NAME) ON CONFLICT DO NOTHING; RETURN NULL; END;
      $$`);
    for (const { name } of rows)
      await db.query(`CREATE TRIGGER ${id} BEFORE DELETE OR TRUNCATE ON public."${name.replaceAll('"', '""')}"
      FOR EACH STATEMENT EXECUTE FUNCTION ${id}.observe()`);
    return rows;
  });
  return async () => {
    if (!tables.length) return [];
    return withClient(url, async (db) => {
      const observed = await db.query<{ name: string }>(`SELECT name FROM ${id}.observed`);
      const current = await db.query("SELECT oid,relname FROM pg_class WHERE relnamespace='public'::regnamespace");
      const risks = observed.rows.map((r) => "Delete or truncate on " + r.name);
      for (const { name, oid } of tables)
        if (!current.rows.some((r) => r.oid === oid && r.relname === name))
          risks.push("Existing table replaced: " + name);
      await db.query("DROP SCHEMA " + id + " CASCADE");
      return risks;
    });
  };
}
