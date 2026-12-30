import type { Express } from "express";
import type { StudioServerOptions } from "./studio-server.js";
import { validateGitRemoteUrl, type GitRemoteConfig } from "./versioning/git-remote.js";

type Dependencies = Pick<StudioServerOptions,
  "eventsDb" | "getSiteConfig" | "gitRemote" | "openresty" | "orchestrator" | "timeMachine" | "vault"
>;

export function gitRemoteRoutes(
  app: Express,
  options: Dependencies,
  broadcast: (event: Record<string, unknown>) => void
) {
  app.get("/api/git-remote", (_req, res) => {
    const cfg = options.eventsDb.getSetting<GitRemoteConfig>("git.remote") ?? {
      url: "",
      branch: "main",
      enabled: false,
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSyncMessage: null
    };
    res.json({
      ok: true,
      remote: {
        ...cfg,
        hasToken: Boolean(options.vault.getSecret("GIT_REMOTE_TOKEN"))
      }
    });
  });

  app.post("/api/git-remote", (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const cur = options.eventsDb.getSetting<GitRemoteConfig>("git.remote") ?? {
        url: "",
        branch: "main",
        enabled: false,
        lastSyncAt: null,
        lastSyncStatus: null,
        lastSyncMessage: null
      };
      const rawUrl = typeof body.url === "string" ? body.url.trim() : cur.url;
      const allowLocal = Boolean(process.env.ALOHA_ALLOW_LOCAL_GIT_REMOTE);
      const cleanUrl =
        rawUrl && !(allowLocal && (rawUrl.startsWith("/") || rawUrl.startsWith("file://")))
          ? validateGitRemoteUrl(rawUrl)
          : rawUrl;
      const branch = typeof body.branch === "string" && body.branch.trim() ? body.branch.trim().slice(0, 80) : cur.branch || "main";
      const enabled = typeof body.enabled === "boolean" ? body.enabled : Boolean(cleanUrl);
      if (typeof body.token === "string") {
        if (body.token.trim()) options.vault.setSecret("GIT_REMOTE_TOKEN", body.token.trim());
        else if (body.clearToken === true) options.vault.deleteSecret("GIT_REMOTE_TOKEN");
      }
      const next: GitRemoteConfig = { ...cur, url: cleanUrl, branch, enabled };
      options.eventsDb.setSetting("git.remote", next);
      res.json({
        ok: true,
        remote: {
          ...next,
          hasToken: Boolean(options.vault.getSecret("GIT_REMOTE_TOKEN"))
        }
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/git-remote/push", async (_req, res) => {
    try {
      const { gitRemote } = options;
      if (!gitRemote) {
        res.status(503).json({ error: "Git remote manager unavailable" });
        return;
      }
      const cfg = options.eventsDb.getSetting<GitRemoteConfig>("git.remote");
      if (!cfg?.url) {
        res.status(400).json({ error: "Configure a Git remote URL first" });
        return;
      }
      const token = options.vault.getSecret("GIT_REMOTE_TOKEN");
      const result = await options.orchestrator.withWorkspaceLock(() =>
        gitRemote.push(cfg.url, cfg.branch || "main", token)
      );
      const updated: GitRemoteConfig = {
        ...cfg,
        lastSyncAt: new Date().toISOString(),
        lastSyncStatus: "ok",
        lastSyncMessage: `Pushed ${result.headSha?.slice(0, 7) ?? ""} to ${result.branch}`
      };
      options.eventsDb.setSetting("git.remote", updated);
      res.json({
        ok: true,
        result,
        remote: { ...updated, hasToken: Boolean(token) }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const cfg = options.eventsDb.getSetting<GitRemoteConfig>("git.remote");
      if (cfg) {
        options.eventsDb.setSetting("git.remote", {
          ...cfg,
          lastSyncAt: new Date().toISOString(),
          lastSyncStatus: "error",
          lastSyncMessage: msg.slice(0, 240)
        });
      }
      res.status(400).json({ error: msg });
    }
  });

  app.post("/api/git-remote/pull", async (_req, res) => {
    try {
      const { gitRemote } = options;
      if (!gitRemote) {
        res.status(503).json({ error: "Git remote manager unavailable" });
        return;
      }
      const cfg = options.eventsDb.getSetting<GitRemoteConfig>("git.remote");
      if (!cfg?.url) {
        res.status(400).json({ error: "Configure a Git remote URL first" });
        return;
      }
      const token = options.vault.getSecret("GIT_REMOTE_TOKEN");
      const siteCfg = options.getSiteConfig();
      const outcome = await options.orchestrator.withWorkspaceLock(async () => {
        const fetched = await gitRemote.fetchToWorktree(cfg.url, cfg.branch || "main", token);
        if (!fetched.changed) {
          return { changed: false, fetchedSha: fetched.fetchedSha, checkpoint: null };
        }
        try {
          const checkpoint = await options.timeMachine.createCheckpoint({
            subject: `sync: Pull ${cfg.branch || "main"} (${fetched.fetchedSha.slice(0, 7)})`,
            agent: "git-remote",
            model: "sync",
            trigger: "git-pull",
            costUsd: 0,
            safeMode: siteCfg.safeMode,
            publishMode: siteCfg.publishMode
          });
          await options.openresty.reloadCodeOrConfig("openresty-preview").catch(() => undefined);
          return { changed: true, fetchedSha: fetched.fetchedSha, checkpoint };
        } catch (err) {
          await options.timeMachine.discardUncommittedChanges().catch(() => undefined);
          throw err;
        }
      });
      const updated: GitRemoteConfig = {
        ...cfg,
        lastSyncAt: new Date().toISOString(),
        lastSyncStatus: "ok",
        lastSyncMessage: outcome.changed
          ? `Pulled ${outcome.fetchedSha.slice(0, 7)} into draft`
          : "Already up to date"
      };
      options.eventsDb.setSetting("git.remote", updated);
      if (outcome.checkpoint) {
        broadcast({ type: "checkpoint", checkpoint: outcome.checkpoint });
        broadcast({ type: "preview_reload" });
      }
      res.json({
        ok: true,
        ...outcome,
        remote: { ...updated, hasToken: Boolean(token) }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const cfg = options.eventsDb.getSetting<GitRemoteConfig>("git.remote");
      if (cfg) {
        options.eventsDb.setSetting("git.remote", {
          ...cfg,
          lastSyncAt: new Date().toISOString(),
          lastSyncStatus: "error",
          lastSyncMessage: msg.slice(0, 240)
        });
      }
      res.status(400).json({ error: msg });
    }
  });
}
