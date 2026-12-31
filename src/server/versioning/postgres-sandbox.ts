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

// Only this module has access to the owner socket. Never derive a privileged
// connection from an externally supplied URL.
const owners = new Map<string, { host: string; port: number }>();
async function asOwner<T>(url: string, run: (db: pg.Client) => Promise<T>, database = "rehearsal") {
  const settings = owners.get(url);
  if (!settings) throw Error("Rehearsal database unavailable.");
  const db = new pg.Client({ ...settings, user: "studio", database, connectionTimeoutMillis: 5000,
    statement_timeout: 15000, lock_timeout: 3000, options: "-c search_path=pg_catalog" });
  db.on("error", () => { /* a disconnected server rejects all queries */ });
  try {
    await db.connect();
    return await run(db);
  } finally {
    await db.end().catch(() => {});
  }
}

// Called with the rehearsal worker stopped. Keep selected rows out of browser
// checks, screenshots and test transcripts. Reuse only this private cluster.
export async function testOnRehearsalCopy(url: string, test: (copy: string) => Promise<void>) {
  await withTestDatabase(url, "rehearsal", test);
}

// Replay one-time migrations from scratch for browser fixtures. Do not copy
// participant data or reset migration IDs in the upgrade rehearsal.
export async function testOnFreshDatabase(url: string, test: (fresh: string) => Promise<void>) {
  await withTestDatabase(url, "template0", test);
}

async function withTestDatabase(url: string, template: "rehearsal" | "template0", test: (copy: string) => Promise<void>) {
  await asOwner(url, async db => {
    const name = (template === "template0" ? "journey_" : "selection_") + randomBytes(12).toString("hex");
    const copy = new URL(url);
    copy.pathname = "/" + name;
    await db.query("CREATE DATABASE " + name + " TEMPLATE " + template + " OWNER rehearsal");
    try {
      await test(copy.href);
    } finally {
      await db.query("DROP DATABASE " + name + " WITH (FORCE)");
    }
  }, "postgres");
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
  let port = 0;
  const password = randomBytes(24).toString("hex");
  let url = "";
  const opts = { timeout: 30000, env: { PATH: process.env.PATH, LC_ALL: "C" } };
  let result!: T;
  let failed = false, cleanupFailed = false, started = false,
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
    for (let attempt = 0; attempt < 4; attempt++) {
      port = randomInt(32000, 59000);
      try {
        await execute(binary("pg_ctl"), [
          "start", "-w", "-t", "12", "-D", data, "-l", join(root, "pg.log"),
          "-o", "-h 127.0.0.1 -p " + port + " -k . -F -c shared_buffers=12MB -c max_connections=12 -c jit=off"
        ], opts);
        started = true;
        break;
      } catch (err) {
        // Another local process may already be listening on this port. Don't
        // start a second server while a previous attempt might still be alive.
        if (attempt === 3 || existsSync(join(data, "postmaster.pid"))) throw err;
      }
    }
    url = "postgresql://rehearsal:" + password + "@127.0.0.1:" + port + "/rehearsal";
    owners.set(url, { host: data, port });
    stage = "role setup";
    const client = new pg.Client({
      host: data,
      port,
      user: "studio",
      database: "postgres",
      connectionTimeoutMillis: 5000,
    });
    client.on("error", () => { /* connection loss rejects startup */ });
    try {
      await client.connect();
      await client.query("CREATE ROLE rehearsal LOGIN PASSWORD '" + password + "'");
      await client.query("CREATE DATABASE rehearsal OWNER rehearsal");
    } finally {
      await client.end().catch(() => {});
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
          c.query("SELECT id, applied_at::text AS applied_at FROM public._aloha_migrations LIMIT 10001"),
        );
        if (ids.rows.length > 10000) throw Error();
        if (ids.rows.length) {
          const tuples = ids.rows.map((_, i) => "($" + (2*i + 1) + ",$" + (2*i + 2) + ")");
          await db.query("INSERT INTO public._aloha_migrations(id, applied_at) VALUES " + tuples.join(","),
            ids.rows.flatMap(row => [row.id, row.applied_at]));
        }
      });
    }
    stage = "check";
    result = await work(url);
  } catch (error) {
    failed = true;
    if (stage === "check") throw error;
    throw Error("PostgreSQL rehearsal failed during " + stage + ". Check server tools and database access.");
  } finally {
    owners.delete(url);

    const pid = join(data, "postmaster.pid");
    if (started || existsSync(pid)) {
      try {
        await execute(binary("pg_ctl"), ["stop", "-D", data, "-m", "immediate", "-w", "-t", "10"], opts);
      } catch { cleanupFailed = existsSync(pid); }
    }
    // Never erase a running cluster, even if pg_ctl itself failed.
    if (!existsSync(pid)) {
      try { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
      catch { cleanupFailed = true; }
    } else cleanupFailed = true;
    if (cleanupFailed && failed) console.warn("Could not safely clean up the temporary PostgreSQL server.");
  }
  if (cleanupFailed) throw Error("Could not safely clean up the temporary PostgreSQL server.");
  return result;
}

// A schema-only copy has no visitor rows to count. A statement trigger still
// fires on an empty table, including DELETE ... WHERE and TRUNCATE. Detect
// drop-and-recreate separately because the column names can remain identical.
export async function watchRehearsalDeletes(url: string) {
  const id = "guard_" + randomBytes(10).toString("hex");
  const tables = await asOwner(url, async (db) => {
    const { rows } = await db.query<{ name: string; oid: number }>(`SELECT c.relname AS name,c.oid FROM pg_class c
      WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND c.relname !~* '^_?aloha_'`);
    if (!rows.length) return rows;
    await db.query(`CREATE SCHEMA ${id};
      CREATE TABLE ${id}.observed (name text PRIMARY KEY);
      CREATE TABLE ${id}.guards (rel oid, trigger_id oid PRIMARY KEY, definition text);
      CREATE FUNCTION ${id}.observe() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
        BEGIN INSERT INTO ${id}.observed VALUES (TG_TABLE_NAME) ON CONFLICT DO NOTHING; RETURN NULL; END;
      $$`);
    for (const { name } of rows)
      await db.query(`CREATE TRIGGER ${id} BEFORE DELETE OR TRUNCATE ON public."${name.replaceAll('"', '""')}"
      FOR EACH STATEMENT EXECUTE FUNCTION ${id}.observe()`);
    // The rehearsal role owns its own application tables. Record any attempt to
    // alter, remove or temporarily disable our triggers, even if re-enabled.
    await db.query(`INSERT INTO ${id}.guards SELECT tgrelid,oid,pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname='${id}';
      CREATE FUNCTION ${id}.verify_guard() RETURNS event_trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
      BEGIN
        IF EXISTS (
          SELECT FROM ${id}.guards g JOIN pg_class c ON c.oid=g.rel
          LEFT JOIN pg_trigger t ON t.oid=g.trigger_id
          WHERE t.oid IS NULL OR t.tgenabled <> 'O' OR pg_get_triggerdef(t.oid) IS DISTINCT FROM g.definition
        ) THEN RAISE EXCEPTION 'Rehearsal guard cannot be disabled'; END IF;
      END;
      $$;
      CREATE EVENT TRIGGER ${id} ON ddl_command_end EXECUTE FUNCTION ${id}.verify_guard()`);
    return rows;
  });
  return async () => {
    if (!tables.length) return [];
    return asOwner(url, async (db) => {
      const observed = await db.query<{ name: string }>(`SELECT name FROM ${id}.observed`);
      const current = await db.query("SELECT oid,relname FROM pg_class WHERE relnamespace='public'::regnamespace");
      const risks = observed.rows.map((r) => "Delete or truncate on " + r.name);
      for (const { name, oid } of tables)
        if (!current.rows.some((r) => r.oid === oid && r.relname === name))
          risks.push("Existing table replaced: " + name);
      await db.query("DROP EVENT TRIGGER " + id + "; DROP SCHEMA " + id + " CASCADE");
      return risks;
    });
  };
}
