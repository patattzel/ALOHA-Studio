import type { Express } from "express";
import type { StudioServerOptions } from "./studio-server.js";
import type { AppSecretSummary, SiteConfig } from "../shared/types.js";
import { exportEncryptedAiProfile, importEncryptedAiProfile } from "./security/vault.js";

export function listAppSecrets(options: Pick<StudioServerOptions, "eventsDb" | "vault">): AppSecretSummary[] {
  return options.eventsDb.listAppSecretPolicies().map((p) => ({
    name: p.name,
    allowedHosts: p.allowedHosts,
    description: p.description,
    configured: Boolean(options.vault.getSecret(`APP_SECRET_${p.name}`)),
    updatedAt: p.updatedAt
  }));
}

type Dependencies = Pick<StudioServerOptions, "eventsDb" | "getSiteConfig" | "saveSiteConfig" | "vault">;

export function secretRoutes(
  app: Express,
  options: Dependencies,
  broadcast: (event: Record<string, unknown>) => void
) {
  app.post("/api/secrets", (req, res) => {
    try {
      const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
      const value = typeof req.body?.value === "string" ? req.body.value : "";
      if (!name || !value) {
        res.status(400).json({ error: "Secret name and value are required" });
        return;
      }
      options.vault.setSecret(name, value);
      res.json({
        ok: true,
        secrets: options.vault
          .listSecrets()
          .filter((s) => !s.name.startsWith("APP_SECRET_") && s.name !== "GIT_REMOTE_TOKEN")
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/api/secrets", (req, res) => {
    try {
      const name =
        typeof req.body?.name === "string"
          ? req.body.name
          : typeof req.query.name === "string"
            ? req.query.name
            : "";
      if (!name) {
        res.status(400).json({ error: "Secret name is required" });
        return;
      }
      options.vault.deleteSecret(name);
      res.json({
        ok: true,
        secrets: options.vault
          .listSecrets()
          .filter((s) => !s.name.startsWith("APP_SECRET_") && s.name !== "GIT_REMOTE_TOKEN")
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/ai-profile/export", async (req, res) => {
    try {
      const passphrase = typeof req.body?.passphrase === "string" ? req.body.passphrase : "";
      const includeSecrets = req.body?.includeSecrets !== false;
      const config = options.getSiteConfig();
      const secrets = includeSecrets ? options.vault.getAllSecretsMap() : {};
      delete secrets.SITE_VISITOR_PASSWORD_HASH;
      const encryptedProfile = await exportEncryptedAiProfile(passphrase, {
        agentConfig: config.agentConfig,
        dailyBudgetUsd: config.dailyBudgetUsd,
        allowedInternalHosts: config.allowedInternalHosts,
        secrets
      });
      res.json({ ok: true, encryptedProfile });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/ai-profile/import", async (req, res) => {
    try {
      const passphrase = typeof req.body?.passphrase === "string" ? req.body.passphrase : "";
      const bundle = typeof req.body?.encryptedProfile === "string" ? req.body.encryptedProfile : "";
      const payload = await importEncryptedAiProfile(passphrase, bundle);
      const cur = options.getSiteConfig();
      const { customCommand: _ignoredCustom, ...safeImportedAgent } = payload.agentConfig;
      const nextConfig: SiteConfig = {
        ...cur,
        dailyBudgetUsd: payload.dailyBudgetUsd,
        allowedInternalHosts: payload.allowedInternalHosts,
        agentConfig: { ...cur.agentConfig, ...safeImportedAgent }
      };
      options.saveSiteConfig(nextConfig);

      let importedSecretsCount = 0;
      for (const [k, v] of Object.entries(payload.secrets)) {
        options.vault.setSecret(k, v);
        importedSecretsCount++;
      }

      broadcast({ type: "config", config: nextConfig });
      res.json({
        ok: true,
        config: nextConfig,
        secrets: options.vault
          .listSecrets()
          .filter((s) => !s.name.startsWith("APP_SECRET_") && s.name !== "GIT_REMOTE_TOKEN"),
        importedSecretsCount
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/app-secrets", (_req, res) => {
    res.json({ ok: true, appSecrets: listAppSecrets(options) });
  });

  app.post("/api/app-secrets", (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const name = typeof body.name === "string" ? body.name.trim().toUpperCase() : "";
      const value = typeof body.value === "string" ? body.value : "";
      const description = typeof body.description === "string" ? body.description : "";
      const allowedHosts = Array.isArray(body.allowedHosts)
        ? body.allowedHosts.filter((h): h is string => typeof h === "string")
        : typeof body.allowedHosts === "string"
          ? body.allowedHosts.split(/[\s,]+/).filter(Boolean)
          : [];

      const existingVal = name ? options.vault.getSecret(`APP_SECRET_${name}`) : null;
      if (!value && !existingVal) {
        res.status(400).json({ error: "App secret value is required for a new secret" });
        return;
      }
      options.eventsDb.upsertAppSecretPolicy(name, allowedHosts, description);
      if (value) {
        options.vault.setSecret(`APP_SECRET_${name}`, value);
      }
      res.json({ ok: true, appSecrets: listAppSecrets(options) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/api/app-secrets", (req, res) => {
    try {
      const name =
        typeof req.body?.name === "string"
          ? req.body.name.trim().toUpperCase()
          : typeof req.query.name === "string"
            ? req.query.name.trim().toUpperCase()
            : "";
      if (!name) {
        res.status(400).json({ error: "App secret name is required" });
        return;
      }
      options.eventsDb.deleteAppSecretPolicy(name);
      options.vault.deleteSecret(`APP_SECRET_${name}`);
      res.json({ ok: true, appSecrets: listAppSecrets(options) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
