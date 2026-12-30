import type { Express } from "express";
import type { StudioServerOptions } from "./studio-server.js";

type Dependencies = Pick<StudioServerOptions,
  "eventsDb" | "getSiteConfig" | "mailService" | "previewMail" | "previewSocketPath"
>;

export function mailRoutes(
  app: Express,
  options: Dependencies,
  broadcast: (event: Record<string, unknown>) => void
) {
  app.get("/api/mail", (_req, res) => {
    const config = options.getSiteConfig();
    res.json({
      logs: options.eventsDb.listMailLogs(100),
      mailEnabled: config.mailEnabled,
      mailFrom: config.mailFrom,
      mailTo: config.mailTo
    });
  });

  app.post("/api/mail/test", async (req, res) => {
    try {
      const config = options.getSiteConfig();
      const to =
        typeof req.body?.to === "string" && req.body.to.trim()
          ? req.body.to.trim()
          : config.mailTo || config.mailFrom || "admin@localhost";
      const subject =
        typeof req.body?.subject === "string" && req.body.subject.trim()
          ? req.body.subject.trim()
          : `Test email from ${config.siteName}`;
      const text =
        typeof req.body?.text === "string" && req.body.text.trim()
          ? req.body.text.trim()
          : `Hello! This is a Cloudron sendmail connectivity test from ${config.siteName}.`;
      const sendRes = await options.mailService.sendMail({ to, subject, text });
      const logs = options.eventsDb.listMailLogs(100);
      res.status(sendRes.ok ? 200 : 502).json({ ok: sendRes.ok, log: logs[0], logs });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/mail/simulate-inbound", async (req, res) => {
    try {
      const config = options.getSiteConfig();
      const from = typeof req.body?.from === "string" ? req.body.from.trim() : "";
      const subject = typeof req.body?.subject === "string" ? req.body.subject.trim() : "";
      const text = typeof req.body?.text === "string" ? req.body.text : "";
      const to = typeof req.body?.to === "string" && req.body.to.trim() ? req.body.to.trim() : config.mailTo;
      if (!from || !subject) {
        res.status(400).json({ error: "from and subject are required" });
        return;
      }
      const dispatch = await options.previewMail.dispatchInboundWebhook(
        options.previewSocketPath,
        { from, to, subject, text }
      );
      const logs = options.eventsDb.listMailLogs(100);
      broadcast({ type: "preview_reload" });
      res.status(dispatch.ok ? 200 : 502).json({
        ok: dispatch.ok,
        hookStatus: dispatch.statusCode,
        log: logs[0],
        logs,
        ...(dispatch.errorMessage ? { error: dispatch.errorMessage } : {})
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
