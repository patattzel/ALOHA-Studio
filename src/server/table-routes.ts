import { Router, type Express, type Request, type ErrorRequestHandler } from "express";
import type { StudioServerOptions } from "./studio-server.js";
import { DataInspector, TableError, visibleTable } from "./data-inspector.js";
import { PostgresInspector } from "./postgres-inspector.js";

type Inspector = DataInspector | PostgresInspector;

function rowIdentity(req: Request) {
  const value = req.body?.pkValue ?? req.query.pkValue;
  const key = req.body?.pkColumn ?? req.query.pkColumn;
  if (!(typeof value === "string" || (typeof value === "number" && Number.isFinite(value)))
    || (key !== undefined && typeof key !== "string")) throw new TableError("Choose a row.");
  return { value, key };
}

const handleError: ErrorRequestHandler = (error, req, res, _next) => {
  if (error instanceof TableError) return res.status(400).json({ error: error.message });
  if (req.method === "GET" || req.method === "HEAD") {
    return res.status(409).json({ error: "Database unavailable. Refresh data and retry." });
  }
  res.status(400).json({ error: "Could not save changes. Check data types, required fields and unique keys." });
};

// Mounted after Studio authentication, role checks and tab verification. Preview
// is always the dedicated draft file. Never retry a failed read against Live.
export function tableRoutes(app: Express, options: StudioServerOptions) {
  const live = options.livePostgresUrl ? new PostgresInspector(options.livePostgresUrl) : options.dataInspector;
  const preview = options.previewDbPath ? new DataInspector(options.previewDbPath, true) : undefined;
  const previewWriter = options.previewDbPath ? new DataInspector(options.previewDbPath, false, true) : undefined;
  const write = async <T>(task: () => Promise<T>) => {
    if (options.orchestrator.isBusy()) throw new TableError("Wait for the current workspace operation to finish.");
    return options.orchestrator.withWorkspaceLock(task);
  };

  function tables(reader?: Inspector, writer?: Inspector) {
    const routes = Router();
    routes.use((_req, res, next) => {
      res.set("Cache-Control", "no-store");
      if (!reader || !writer) return res.status(409).json({ error: "Preview unavailable." });
      next();
    });
    if (!reader || !writer) return routes;
    routes.param("table", (_req, res, next, name: string) => {
      if (!visibleTable(name)) return res.status(404).json({ error: "Table unavailable." });
      next();
    });
    routes.get("/", async (_req, res) => {
      res.json({ engine: reader.engine, tables: await reader.listTables() });
    });
    routes.get("/:table/rows", async (req, res) => {
      const { search, limit, offset, filterColumn, filterValue } = req.query;
      if (filterColumn && (typeof filterColumn !== "string" || typeof filterValue !== "string")) {
        throw new TableError("Choose a column and filter value.");
      }
      const filter = typeof filterColumn === "string" && filterColumn && typeof filterValue === "string"
        ? { column: filterColumn, value: filterValue } : undefined;
      const result = await reader.queryRows(req.params.table,
        typeof search === "string" ? search.slice(0, 256) : "",
        Number.parseInt(String(limit), 10) || 50, Number.parseInt(String(offset), 10) || 0, filter);
      res.json(result);
    });
    routes.post("/:table/rows", async (req, res) => {
      const row = await write(async () => writer.insertRow(req.params.table, req.body?.values ?? req.body));
      res.json({ ok: true, row });
    });
    routes.patch("/:table/rows", async (req, res) => {
      const { value, key } = rowIdentity(req);
      const row = await write(async () => writer.updateRow(req.params.table, value, req.body?.values, key));
      res.json({ ok: true, row });
    });
    routes.delete("/:table/rows", async (req, res) => {
      const { value, key } = rowIdentity(req);
      await write(async () => writer.deleteRow(req.params.table, value, key));
      res.json({ ok: true });
    });
    routes.get("/:table/csv", async (req, res) => {
      const csv = await reader.exportCsv(req.params.table);
      const name = req.params.table.replace(/[^a-zA-Z0-9_-]/g, "_");
      res.attachment(name + ".csv").type("text/csv").send(csv);
    });
    routes.post("/:table/csv", async (req, res) => {
      const text = req.body?.csv ?? req.body?.csvText;
      if (typeof text !== "string") throw new TableError("Supply CSV data.");
      const result = await write(async () => writer.importCsv(req.params.table, text));
      res.json({ ok: true, ...result });
    });
    routes.use(handleError);
    return routes;
  }

  app.use("/api/data/preview/tables", tables(preview, previewWriter));
  app.use("/api/data/tables", tables(live, live));

  function userRoutes(inspector?: Inspector) {
    const users = Router();
    users.use((_req, res, next) => {
      res.set("Cache-Control", "no-store");
      if (!inspector) return res.status(409).json({ error: "Preview unavailable." });
      next();
    });
    if (!inspector) return users;
    users.get("/", async (_req, res) => res.json(await inspector.listAppUsers()));
    users.post("/", async (req, res) => {
      const body = req.body ?? {};
      const user = await write(async () => inspector.createAppUser({
        email: String(body.email ?? ""),
        displayName: String(body.display_name ?? body.displayName ?? ""),
        password: String(body.password ?? ""),
        role: body.role === "admin" ? "admin" : "member"
      }));
      res.json({ ok: true, user, users: (await inspector.listAppUsers()).users });
    });
    users.patch("/", async (req, res) => {
      const body = req.body ?? {};
      const id = Number(body.id);
      if (!Number.isSafeInteger(id)) throw new TableError("User id is required.");
      if (body.password && (typeof body.password !== "string" || body.password.length < 8)) {
        throw new TableError("Use a password with at least 8 characters.");
      }
      const user = await write(async () => inspector.updateAppUser(id, {
        role: body.role === "admin" || body.role === "member" ? body.role : undefined,
        disabled: typeof body.disabled === "number" ? body.disabled !== 0 : typeof body.disabled === "boolean" ? body.disabled : undefined,
        displayName: typeof body.display_name === "string" ? body.display_name : undefined,
        newPassword: typeof body.password === "string" ? body.password : undefined
      }));
      res.json({ ok: true, user, users: (await inspector.listAppUsers()).users });
    });
    users.delete("/", async (req, res) => {
      const id = Number(req.body?.id ?? req.query.id);
      if (!Number.isSafeInteger(id)) throw new TableError("User id is required.");
      await write(async () => inspector.deleteAppUser(id));
      res.json({ ok: true, users: (await inspector.listAppUsers()).users });
    });
    users.use(handleError);
    return users;
  }

  app.use("/api/data/users", userRoutes(live));
  app.use("/api/data/preview/users", userRoutes(previewWriter));
  return live instanceof PostgresInspector ? () => live.close() : undefined;
}
