import type { Express, Request } from "express";
import type { StudioServerOptions } from "./studio-server.js";
import type { OriginIsolationStatus, StudioBootstrapPayload, StudioRole } from "../shared/types.js";

export function getOriginIsolationStatus(studioOriginUrl: string, liveOriginUrl: string): OriginIsolationStatus {
  let sameOrigin = true;
  try {
    sameOrigin = new URL(studioOriginUrl).origin === new URL(liveOriginUrl).origin;
  } catch {
    sameOrigin = studioOriginUrl.replace(/\/+$/, "") === liveOriginUrl.replace(/\/+$/, "");
  }
  return sameOrigin
    ? {
        mode: "same-origin",
        studioOrigin: studioOriginUrl,
        liveOrigin: liveOriginUrl,
        note: "Single-URL mode: Studio (/_studio) and Live App (/) share one origin. Restrict Studio admins and review custom client scripts."
      }
    : {
        mode: "dual-origin",
        studioOrigin: studioOriginUrl,
        liveOrigin: liveOriginUrl,
        note: "Dual-origin isolation active: Live App runs on a separate browser origin from Studio cookies."
      };
}

type Dependencies = Pick<StudioServerOptions,
  "eventsDb" | "getLiveOriginUrl" | "getStudioOriginUrl" | "orchestrator"
>;

export function accessRoutes(
  app: Express,
  options: Dependencies,
  getReqUser: (req: Request) => StudioBootstrapPayload["user"],
  disconnectRole: (subject: string, kind: string) => void
) {
  app.get("/api/invites", (req, res) => {
    const scope = req.query.scope === "studio" || req.query.scope === "live" ? req.query.scope : undefined;
    res.json({ ok: true, invites: options.eventsDb.listInvites(scope) });
  });

  app.post("/api/invites", (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const scope = body.scope === "studio" || body.scope === "live" ? body.scope : "live";
      const rawRole = typeof body.role === "string" ? body.role.trim().toLowerCase() : "";
      const role =
        scope === "studio"
          ? rawRole === "editor"
            ? "editor"
            : "viewer"
          : rawRole === "admin" || rawRole === "member" || rawRole === "viewer"
            ? rawRole
            : "member";
      const label = typeof body.label === "string" ? body.label : "";
      const maxUses = typeof body.maxUses === "number" ? body.maxUses : Number(body.maxUses ?? 1);
      const ttlSeconds = typeof body.ttlSeconds === "number" ? body.ttlSeconds : Number(body.ttlSeconds ?? 7 * 24 * 3600);
      const user = getReqUser(req);
      const { invite, token } = options.eventsDb.createInvite({
        scope,
        role,
        label,
        maxUses: Number.isFinite(maxUses) ? maxUses : 1,
        ttlSeconds: Number.isFinite(ttlSeconds) ? ttlSeconds : 7 * 24 * 3600,
        createdBy: user.username
      });
      const base =
        scope === "studio"
          ? options.getStudioOriginUrl().replace(/\/+$/, "")
          : options.getLiveOriginUrl().replace(/\/+$/, "");
      const url =
        scope === "studio"
          ? `${base}/auth/invite/${encodeURIComponent(token)}`
          : `${base}/__aloha_access/invite/${encodeURIComponent(token)}`;
      res.json({ ok: true, invite, token, url, invites: options.eventsDb.listInvites() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/api/invites/:id", (req, res) => {
    const id = String(req.params.id ?? "").trim();
    const revoked = options.eventsDb.revokeInvite(id);
    res.json({ ok: true, revoked, invites: options.eventsDb.listInvites() });
  });

  app.get("/api/roles", (_req, res) => {
    res.json({
      ok: true,
      roles: options.eventsDb.listStudioRoles(),
      originIsolation: getOriginIsolationStatus(options.getStudioOriginUrl(), options.getLiveOriginUrl())
    });
  });

  app.post("/api/roles", (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const subject = typeof body.subject === "string" ? body.subject : "";
      const kind = body.kind === "group" ? "group" : "user";
      const role: StudioRole =
        body.role === "admin" || body.role === "editor" || body.role === "viewer" ? body.role : "viewer";
      options.eventsDb.upsertStudioRole(subject, kind, role);
      disconnectRole(subject, kind);
      res.json({ ok: true, roles: options.eventsDb.listStudioRoles() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/api/roles", (req, res) => {
    const subject = typeof req.body?.subject === "string" ? req.body.subject : String(req.query.subject ?? "");
    const kind = (req.body?.kind ?? req.query.kind) === "group" ? "group" : "user";
    const deleted = options.eventsDb.deleteStudioRole(subject, kind);
    if (deleted) disconnectRole(subject, kind);
    res.json({ ok: true, deleted, roles: options.eventsDb.listStudioRoles() });
  });

  app.get("/api/approvals", (req, res) => {
    const all = req.query.all === "1" || req.query.all === "true";
    res.json({ ok: true, approvals: options.eventsDb.listPendingApprovals(all) });
  });

  app.post("/api/approvals", (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const detail = typeof body.detail === "string" ? body.detail.trim() : "";
    const kind =
      body.kind === "acp_permission" || body.kind === "cleanup" || body.kind === "publish" ? body.kind : "custom";
    if (!title) {
      res.status(400).json({ error: "Approval title is required" });
      return;
    }
    const { approval } = options.orchestrator.requestApproval({ kind, title, detail });
    res.json({ ok: true, approval, approvals: options.eventsDb.listPendingApprovals(false) });
  });

  app.post("/api/approvals/:id/resolve", (req, res) => {
    const id = String(req.params.id ?? "").trim();
    const decision = req.body?.decision === "approved" ? "approved" : "rejected";
    const user = getReqUser(req);
    const updated = options.orchestrator.resolveApproval(id, decision, user.username);
    if (!updated) {
      res.status(404).json({ error: "Approval not found" });
      return;
    }
    res.json({ ok: true, approval: updated, approvals: options.eventsDb.listPendingApprovals(false) });
  });

  app.get("/api/jobs", (_req, res) => {
    res.json({ ok: true, jobs: options.eventsDb.listAgentJobs(40) });
  });
}
