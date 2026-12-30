import type { Express } from "express";
import type { StudioServerOptions } from "./studio-server.js";
import { getOriginIsolationStatus } from "./access-routes.js";

type Dependencies = Pick<StudioServerOptions,
  "cronScheduler" | "eventsDb" | "getLiveOriginUrl" | "getSiteConfig" | "getStudioOriginUrl" | "ownerAlerts" | "selfHeal"
>;

export function operationsRoutes(
  app: Express,
  options: Dependencies
) {
  app.get("/api/cron", (_req, res) => {
    res.json({
      ok: true,
      jobs: options.eventsDb.listCronJobs(),
      runs: options.eventsDb.listCronRuns(60)
    });
  });

  app.post("/api/cron/:name/run", async (req, res) => {
    try {
      if (!options.cronScheduler) {
        res.status(503).json({ error: "Cron scheduler is not active" });
        return;
      }
      const name = String(req.params.name ?? "").trim();
      const result = await options.cronScheduler.runJobNow(name);
      res.json({
        ok: true,
        result,
        jobs: options.eventsDb.listCronJobs(),
        runs: options.eventsDb.listCronRuns(60)
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/api/cron/:name", (req, res) => {
    const name = String(req.params.name ?? "").trim();
    const deleted = options.eventsDb.deleteCronJob(name);
    res.json({
      ok: true,
      deleted,
      jobs: options.eventsDb.listCronJobs()
    });
  });

  app.get("/api/observability", async (_req, res) => {
    const cfg = options.getSiteConfig();
    res.set("Cache-Control", "no-store").json({
      ok: true,
      health: await options.selfHeal.getHealthStatus(),
      cronJobs: options.eventsDb.listCronJobs(),
      cronRuns: options.eventsDb.listCronRuns(50),
      agentJobs: options.eventsDb.listAgentJobs(40),
      errorEvents: options.eventsDb.listErrorEvents(60, false),
      mailLogs: options.eventsDb.listMailLogs(40),
      pendingApprovals: options.eventsDb.listPendingApprovals(true, 30),
      originIsolation: getOriginIsolationStatus(options.getStudioOriginUrl(), options.getLiveOriginUrl()),
      postgresConfigured: cfg.postgresConfigured
    });
  });

  app.post("/api/alerts/test", async (_req, res) => {
    try {
      if (!options.ownerAlerts) {
        res.status(503).json({ error: "Owner alert service is unavailable" });
        return;
      }
      const result = await options.ownerAlerts.notify({
        kind: "test",
        key: "test-alert",
        subject: "Test owner alert",
        body: "This is a test notification from ALOHA Studio confirming that owner alerts are wired correctly.",
        bypassCooldown: true
      });
      if (!result.sent) {
        res.status(400).json({ error: result.reason || "Could not send test alert (configure an alert email first)" });
        return;
      }
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
