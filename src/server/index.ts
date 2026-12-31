import { cloudronOrigins } from "./cloudron-origins.js";
import { unavailableRoutes } from "./agents/migration-plan.js";
import { initialBlankKey } from "./coming-soon.js";
import { sqliteCli } from "./db/safe-sqlite.js";
import { testOnFreshDatabase, testOnRehearsalCopy, watchRehearsalDeletes, withPostgresSandbox } from "./versioning/postgres-sandbox.js";
import { applySelection, captureStarterRows, compareSchema, reviewMigration, schema, schemaForAgent, shape, type Rehearsal } from "./versioning/publish-data.js";
import { insightNotice } from "./insights.js";
import { standaloneOrigin } from "./standalone.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DataReview } from "./data-review.js";
import { serveAgent } from "./agents/local-tools.js";
import { installGuides, projectContext, writeContext } from "./agents/workspace-guide.js";
import { browserSummary, Quality, planFor } from "./quality.js";
import type { Report, Evidence } from "../shared/quality.js";
import crypto from "node:crypto";
import { chmodSync, cpSync, renameSync, rmSync, existsSync, mkdirSync, readFileSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { probeUnixHealth, probeServicePair } from "./runtime/service-health.js";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SiteConfig } from "../shared/types.js";
import { reviewScreenshots } from "./agents/visual-review.js";
import { AgentOrchestrator } from "./agents/agent-orchestrator.js";
import { AppRouterServer } from "./app-router.js";
import { BridgeServer, matchesAllowedHost } from "./bridges/bridge-server.js";
import { MailService } from "./bridges/mail-service.js";
import { DataInspector } from "./data-inspector.js";
import { EventsDb } from "./db/events-db.js";
import { CronScheduler } from "./loops/cron-scheduler.js";
import { OwnerAlertService } from "./loops/owner-alerts.js";
import { SelfHealService } from "./loops/self-heal.js";
import { LocalDirectRuntimeBackend, SocketLauncherBackend, type RuntimeBackend } from "./runtime/launcher.js";
import { CheckFailure, Kernbox } from "./runtime/kernbox.js";
import { OpenRestyManager, type OpenRestyInstanceConfig } from "./runtime/openresty-manager.js";
import { LlmProxyServer, type LlmProxyUpstreamUrls } from "./security/llm-proxy.js";
import { StudioAuth } from "./security/studio-auth.js";
import { SecretVault } from "./security/vault.js";
import { StudioServer, type StudioServerOptions } from "./studio-server.js";
import { GitRemoteManager } from "./versioning/git-remote.js";
import { TimeMachine, WorkspaceChanged } from "./versioning/time-machine.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

// Each saved journey runs at six widths on each database. Budget each Firefox
// invocation separately, within the launcher's five-minute task limit.
export function firefoxTimeoutMs({ flows }: Pick<Report, "flows">) {
  return Math.min(300_000, 120_000 + Math.max(0, flows.length - 3) * 20_000);
}

export interface AlohaPlatformOptions {
  dataDir?: string;
  runDir?: string;
  studioPort?: number;
  livePort?: number;
  host?: string;
  devAuth?: boolean;
  safeMode?: boolean;
  llmUpstreamUrls?: LlmProxyUpstreamUrls;
  env?: NodeJS.ProcessEnv;
}

export interface AlohaPlatformHandle {
  studioUrl: string;
  liveUrl: string;
  studioPort: number;
  livePort: number;
  bridgeSocketPath: string;
  bridgeToken: string;
  eventsDb: EventsDb;
  vault: SecretVault;
  llmProxy: LlmProxyServer;
  mailService: MailService;
  bridgeServer: BridgeServer;
  timeMachine: TimeMachine;
  dataInspector: DataInspector;
  orchestrator: AgentOrchestrator;
  selfHeal: SelfHealService;
  cronScheduler: CronScheduler;
  ownerAlerts: OwnerAlertService;
  openresty: OpenRestyManager;
  appRouter: AppRouterServer;
  studioServer: StudioServer;
  stop: () => Promise<void>;
}

function loadOrCreateSecretFile(filePath: string, mode = 0o600): string {
  mkdirSync(resolve(filePath, ".."), { recursive: true, mode: 0o700 });
  if (existsSync(filePath)) {
    const val = readFileSync(filePath, "utf8").trim();
    if (val.length >= 16) return val;
  }
  const generated = crypto.randomBytes(32).toString("hex");
  writeFileSync(filePath, generated + "\n", { encoding: "utf8", mode });
  return generated;
}

function loadOrCreateBootstrapPassword(filePath: string): string {
  mkdirSync(resolve(filePath, ".."), { recursive: true, mode: 0o700 });
  if (existsSync(filePath)) {
    const val = readFileSync(filePath, "utf8").trim();
    if (val.length >= 16) return val;
  }
  const generated = crypto.randomBytes(18).toString("base64url");
  writeFileSync(filePath, generated + "\n", { encoding: "utf8", mode: 0o600 });
  return generated;
}

function buildDefaultConfig(env: NodeJS.ProcessEnv, studioOrigin: string, liveOrigin: string, safeModeDefault: boolean): SiteConfig {
  const fromAddr = env.CLOUDRON_MAIL_FROM || "noreply@aloha.local";
  const toAddr = env.CLOUDRON_MAIL_TO || env.CLOUDRON_MAIL_FROM || "inbox@aloha.local";
  const allowedHosts = (env.ALOHA_ALLOWED_INTERNAL_HOSTS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    siteName: env.CLOUDRON_APP_TITLE || "My ALOHA Site",
    onboarded: false,
    starterId: "blank",
    accessMode: "public",
    publishMode: "safe",
    safeMode: safeModeDefault,
    dailyBudgetUsd: Number.parseFloat(env.ALOHA_DAILY_BUDGET_USD || "2.00") || 2.0,
    publishedCommitSha: null,
    lastGoodCommitSha: null,
    liveOriginUrl: liveOrigin,
    studioOriginUrl: studioOrigin,
    mailEnabled: Boolean(env.CLOUDRON_MAIL_SMTP_SERVER || env.CLOUDRON_MAIL_IMAP_SERVER),
    mailFrom: fromAddr,
    mailTo: toAddr,
    postgresConfigured: Boolean(env.CLOUDRON_POSTGRESQL_URL),
    allowedInternalHosts: allowedHosts,
    agentConfig: {
      adapter: "direct-llm",
      provider: "openai",
      builderModel: "gpt-4.1",
      guardModel: "gpt-4.1-mini",
      autoReviewEnabled: true,
      autoHealEnabled: false
    }
  };
}

export async function createAlohaPlatform(options: AlohaPlatformOptions = {}): Promise<AlohaPlatformHandle> {
  const env = options.env ?? process.env;
  const cloudron = Boolean(env.CLOUDRON_APP_ORIGIN || env.CLOUDRON_OIDC_ISSUER || env.CLOUDRON || env.LIVE_DOMAIN);
  const host = options.host ?? env.HOST ?? (cloudron ? "0.0.0.0" : "127.0.0.1");
  const requestedStudioPort = options.studioPort ?? Number.parseInt(env.PORT || "3000", 10);
  const requestedLivePort = options.livePort ?? Number.parseInt(env.LIVE_PORT || "3001", 10);

  const origin = standaloneOrigin(env,requestedStudioPort);
  if (origin && options.devAuth) throw Error("Standalone cannot use dev auth");
  const explicitDevAuth = options.devAuth ?? (env.ALOHA_DEV_AUTH === "1" || env.ALOHA_DEV_AUTH === "true");
  if (cloudron && (!env.CLOUDRON_OIDC_ISSUER?.trim() || explicitDevAuth))
    throw Error("Cloudron requires OIDC. Check the app's OpenID Connect add-on.");
  const split = cloudron ? cloudronOrigins(env) : undefined;
  if (split && (!env.CLOUDRON_OIDC_CLIENT_ID?.trim() || !env.CLOUDRON_OIDC_CLIENT_SECRET?.trim()))
    throw Error("Cloudron requires the OIDC client ID and client secret.");
  if (!origin && !explicitDevAuth && !split && !["localhost","127.0.0.1","::1"].includes(host))
    throw Error("Local bootstrap requires loopback or a configured standalone installation.");
  const dataDir = resolve(options.dataDir ?? env.ALOHA_DATA_DIR ?? "/app/data");
  const runDir = resolve(options.runDir ?? env.ALOHA_RUN_DIR ?? "/run/aloha");
  const studioDir = join(dataDir, "studio");
  const toolsDir = join(dataDir, "tools");
  const appBaseDir = join(dataDir, "app");
  const appRepoDir = join(appBaseDir, "repo");
  const publishedDir = join(appBaseDir, "published");
  const appDbPath = join(appBaseDir, "data", "app.db");
  const uploadsDir = join(appBaseDir, "uploads");
  const snapshotsDir = join(studioDir, "snapshots");

  mkdirSync(studioDir, { recursive: true, mode: 0o700 });
  mkdirSync(toolsDir, { recursive: true, mode: 0o755 });
  mkdirSync(appRepoDir, { recursive: true, mode: 0o2770 });
  mkdirSync(publishedDir, { recursive: true, mode: 0o750 });
  mkdirSync(join(appBaseDir, "data"), { recursive: true, mode: 0o2770 });
  mkdirSync(uploadsDir, { recursive: true, mode: 0o2770 });
  mkdirSync(snapshotsDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(runDir, "bridge"), { recursive: true, mode: 0o750 });
  mkdirSync(join(runDir, "sockets"), { recursive: true, mode: 0o770 });

  const sessionSecret = loadOrCreateSecretFile(join(studioDir, ".session.secret"));
  const appSessionSecret = loadOrCreateSecretFile(join(studioDir, ".app-session.secret"));
  const bridgeToken = loadOrCreateSecretFile(join(studioDir, ".bridge.token"));
  const cronToken = loadOrCreateSecretFile(join(studioDir, ".cron.token"));

  const eventsDb = new EventsDb(join(studioDir, "events.db"));
  const vault = new SecretVault({
    vaultPath: join(studioDir, "vault.enc"),
    masterKeyPath: join(studioDir, ".master.key"),
    env
  });

  let studioOriginResolved = origin ?? split?.studioOriginUrl ?? `http://127.0.0.1:${requestedStudioPort || 3000}`;
  let liveOriginResolved = origin ?? split?.liveOriginUrl ?? `http://127.0.0.1:${requestedLivePort || 3001}`;

  // Addresses are deployment settings. Restores and project settings cannot
  // override the two listeners or redirect sign-in and preview tokens.
  const withOrigins = (cfg: SiteConfig): SiteConfig => ({
    ...cfg, studioOriginUrl: studioOriginResolved, liveOriginUrl: liveOriginResolved
  });
  let siteConfig = eventsDb.getSiteConfig() ??
    buildDefaultConfig(env, studioOriginResolved, liveOriginResolved, options.safeMode ?? true);
  if (options.safeMode !== undefined) siteConfig.safeMode = options.safeMode;
  siteConfig = withOrigins(siteConfig);
  eventsDb.saveSiteConfig(siteConfig);
  const getSiteConfig = (): SiteConfig => withOrigins(eventsDb.getSiteConfig() ?? siteConfig);
  const saveSiteConfig = (cfg: SiteConfig): void => {
    siteConfig = withOrigins(cfg);
    eventsDb.saveSiteConfig(siteConfig);
  };

  let effectiveDevAuth = explicitDevAuth;
  let resolvedDevPassword = env.ALOHA_DEV_PASSWORD;
  if (!explicitDevAuth && !env.CLOUDRON_OIDC_ISSUER) {
    effectiveDevAuth = true;
    const bootstrapPath = join(studioDir, "admin-bootstrap-password.txt");
    resolvedDevPassword = env.ALOHA_DEV_PASSWORD || loadOrCreateBootstrapPassword(bootstrapPath);
    if (!env.ALOHA_DEV_PASSWORD) {
      console.log(`[aloha-studio] Local admin password stored in ${bootstrapPath}`);
    }
  }

  const studioAuth = new StudioAuth({
    env,
    sessionSecret,
    studioOrigin: studioOriginResolved,
    devAuth: effectiveDevAuth,
    ...(origin ? {devUsername:"admin",devName:"Studio Owner",devEmail:"admin@localhost"} : {}),
    devPassword: resolvedDevPassword
  });

  const llmProxy = new LlmProxyServer({
    vault,
    upstreamBaseUrl: options.llmUpstreamUrls,
    getDynamicUpstreams: () => {
      const ac = getSiteConfig().agentConfig;
      return {
        ...(ac.ollamaBaseUrl ? { ollama: ac.ollamaBaseUrl } : {}),
        ...(ac.customBaseUrl ? { custom: ac.customBaseUrl } : {})
      };
    },
    getAllowedInternalHosts: () => getSiteConfig().allowedInternalHosts,
    getDailySpendUsd: () => eventsDb.getBudgetSummary(getSiteConfig().dailyBudgetUsd).todayUsd,
    onUsageRecorded: (ev) => {
      eventsDb.recordUsage(ev.runId, ev.provider, ev.model, ev.costUsd);
    }
  });

  const bridgeSocketPath = join(runDir, "bridge", "bridge.sock");
  const previewSocketPath = join(runDir, "sockets", "preview.sock");
  const previewData = join(appBaseDir, "preview");
  const checksDir = join(appBaseDir, "checks");
  for (const dir of [previewData, checksDir, join(runDir, "live-sockets"), join(runDir, "checks")]) {
    mkdirSync(dir, { recursive: true, mode: 0o770 });
  }
  const liveSocketPath = join(runDir, "live-sockets", "live.sock");
  const launcherSocketPath = env.ALOHA_LAUNCHER_SOCKET || join(runDir, "launcher.sock");

  let ownerAlertsRef: OwnerAlertService | null = null;
  const mailService = new MailService({
    env,
    webhookSecret: bridgeToken,
    logger: (record) => {
      eventsDb.addMailLog(record);
    },
    onWebhookFailure: async ({ from, subject, error }) => {
      await ownerAlertsRef?.notify({
        kind: "mail_hook_failure",
        key: `mail_hook:${subject.slice(0, 40)}`,
        subject: "Inbound mail hook failed",
        body: `Inbound email from ${from} ("${subject}") could not be delivered to /_hooks/mail.\nError: ${error}`
      });
    }
  });

  const ownerAlerts = new OwnerAlertService({
    mailService,
    eventsDb,
    getSiteConfig,
    broadcast: (ev) => studioServerRef?.broadcast(ev)
  });
  ownerAlertsRef = ownerAlerts;

  const resolveAppSecret = (name: string, targetUrl: URL): { ok: true; value: string } | { ok: false; error: string } => {
    const cleanName = name.trim().toUpperCase();
    const policy = eventsDb.getAppSecretPolicy(cleanName);
    if (!policy) {
      return { ok: false, error: `App secret '${cleanName}' has no host policy configured` };
    }
    const hostAllowed = policy.allowedHosts.some((pattern) => matchesAllowedHost(targetUrl, pattern));
    if (!hostAllowed) {
      return {
        ok: false,
        error: `App secret '${cleanName}' is not allowed for host '${targetUrl.host}'`
      };
    }
    const value = vault.getSecret(`APP_SECRET_${cleanName}`);
    if (!value) {
      return { ok: false, error: `App secret '${cleanName}' value is missing in vault` };
    }
    return { ok: true, value };
  };

  const hasAppSecret = (name: string): boolean => {
    const cleanName = name.trim().toUpperCase();
    return Boolean(eventsDb.getAppSecretPolicy(cleanName) && vault.getSecret(`APP_SECRET_${cleanName}`));
  };

  const bridgeServer = new BridgeServer({
    socketPath: bridgeSocketPath,
    initialCronJobs: eventsDb.listCronJobs(),
    bridgeToken,
    socketMode: 0o660,
    mailService,
    getAllowedInternalHosts: () => getSiteConfig().allowedInternalHosts,
    onCronRegister: (job) => {
      eventsDb.upsertCronJob(job.name, job.schedule, job.path);
    },
    onCronUnregister: (name) => {
      eventsDb.deleteCronJob(name);
    },
    resolveAppSecret,
    hasAppSecret
  });

  const sandbox = (dir: string, sockets: string) => {
    const token = crypto.randomBytes(32).toString("hex");
    const socket = join(runDir, sockets, "offline.sock");
    const mail = new MailService({ env: {}, webhookSecret: token,
      logger: dir === previewData ? record => { eventsDb.addMailLog({...record, environment:"preview"}); } : undefined
    });
    return {
      mail,
      bridge: new BridgeServer({ socketPath: socket, bridgeToken: token, mailService: mail, offline: true, hasAppSecret }),
      config: {
        dbPath: join(dir, "test.db"), uploadsDir: join(dir, "uploads"),
        bridgeToken: token, bridgeSocketPath: socket, cronToken: crypto.randomBytes(32).toString("hex"),
        sessionSecret: crypto.randomBytes(32).toString("hex"), postgresUrl: "", liveOriginUrl: "https://preview.invalid"
      }
    };
  };
  const preview = sandbox(previewData, "sockets");
  const liveDb = {sqlite: appDbPath, postgres: env.CLOUDRON_POSTGRESQL_URL};
  if (siteConfig.postgresConfigured !== Boolean(liveDb.postgres)) {
    saveSiteConfig({...siteConfig, postgresConfigured: Boolean(liveDb.postgres)});
  }
  const kernbox = new Kernbox(env, join(REPO_ROOT, "vendor/kernbox-runtime.tar.gz"), explicitDevAuth, studioDir);
  const slots = [
    { id: "openresty-live", socketPath: liveSocketPath, runtimeDir: join(runDir, "nginx-live"), appRoot: join(publishedDir, "blue") },
    { id: "openresty-next", socketPath: join(runDir, "live-sockets", "next.sock"), runtimeDir: join(runDir, "nginx-next"), appRoot: join(publishedDir, "green") }
  ] as const;
  let active: typeof slots[number] | undefined;
  const quality = new Quality(eventsDb);
  const refreshContext = () => {
    try { writeContext(join(runDir, "guidance"), projectContext(quality, appRepoDir, kernbox.enabled, insightNotice(eventsDb, getSiteConfig().accessMode==="public"))); }
    catch { console.warn("Could not refresh CLI project memory"); }
  };
  let dataReview: DataReview;
  function reviewData() {
    try {
      const flagged = liveDb.postgres ? [] : dataReview.review().filter(t => t.candidate || t.brokenLinks);
      eventsDb.setSetting("data.review", {at:new Date().toISOString(),flagged});
    } catch {
      try { eventsDb.setSetting("data.review",{unavailable:true}); }
      catch { console.warn("Could not record data review"); }
    }
  }
  const remember = (root:string, sha:string, subject:string) => {
    reviewData();
    try { quality.remember(root,sha,subject); refreshContext(); }
    catch { console.warn("Project observations unavailable. Existing owner notes preserved."); }
  };
  const timeMachine = new TimeMachine({
    prepareWorkspace: async () => { await runtimeBackend.prepareWorkspace?.(); },
    // Boot restores a previously accepted version even during a test infrastructure outage.
    checkRelease: async (root,tree,draft,migration) => { if (active) return checkRelease(root,tree,draft,migration); },
    notes: {
      read: key => eventsDb.getSetting("history." + key),
      readMany: keys => eventsDb.getSettings("history.", keys),
      write: (key, note) => eventsDb.setSetting("history." + key, note)
    },
    onCheckedSave: remember,
    onCheckChange: () => studioServerRef?.broadcast({ type: "checks_changed" }),
    onRejected: (tree, reason, repairable) => quality.finish(quality.begin(tree), false, reason, repairable),
    heldCommit: () => {
      const cfg = getSiteConfig();
      return cfg.liveHeld ? cfg.publishedCommitSha : null;
    },
    activateRelease: async (tree, sha, hold, check, migration) => {
      const selected = check && migration !== undefined
        ? reviewMigration(liveDb, preview.config.dbPath, check).select(migration) : [];
      // The candidate and selected rows were already tested together. Re-read
      // the selection above to verify its revision before touching Live.
      if (check) {
        const current = await schema(liveDb);
        if (JSON.stringify(current) !== JSON.stringify(shape(check.before)))
          throw Error("Live schema changed during release checks. Review publication again.");
        if (compareSchema(check.before,check.after).changes.length || selected.length) await timeMachine.takeDbSnapshot();
      }
      const previous = active;
      const candidate = active === slots[0] ? slots[1] : slots[0];
      await appRouter?.waitUntilIdle(candidate.socketPath);
      await openresty.stop(candidate.id);
      rmSync(candidate.socketPath, { force: true });
      rmSync(candidate.appRoot, { recursive: true, force: true });
      cpSync(tree, candidate.appRoot, { recursive: true });
      timeMachine.setReadOnlyGroupAccess(candidate.appRoot);
      try {
        await startInstance(candidate);
        if (!(await probeUnixHealth(candidate.socketPath))) throw Error("Live worker failed readiness check");
        // Preserve lazy first access for automatic SQLite releases. A reviewed
        // initial transfer must have a verified destination before the switch.
        if (check && (liveDb.postgres || (migration !== undefined && compareSchema(check.before,check.after).changes.length))) {
          if (!await probeUnixHealth(candidate.socketPath, "/")) throw Error("Live database initialization failed.");
          const actual = await schema(liveDb);
          if (JSON.stringify(actual) !== JSON.stringify(shape(check.after)))
            throw Error("Live database differs from the rehearsed schema. Check the migration.");
          await applySelection(liveDb,selected);
        }
        const cfg = getSiteConfig();
        if (cfg.publishedCommitSha !== sha) {
          cfg.lastGoodCommitSha = cfg.publishedCommitSha || sha;
          cfg.publishedCommitSha = sha;
          if (hold !== undefined) cfg.liveHeld = hold;
          saveSiteConfig(cfg);
        }
        const boot = !active;
        if (!boot && eventsDb.getSetting(initialBlankKey)) eventsDb.setSetting(initialBlankKey, null);
        active = candidate;
        if (!boot) reviewData();
        // An optional report must never turn a completed switch into a stop.
        try {
          if (boot) {
            if (!quality.state().facts.PROJECT) remember(tree,sha,"");
          } else {
            const checked = quality.latest();
            if (checked?.passed) quality.promote(checked, sha);
          }
        } catch { console.warn("Could not update quality baseline"); }
      } catch (err) {
        await openresty.stop(candidate.id);
        throw err;
      }
      // Never turn a successful switch into a rollback on a drain timeout.
      if (previous) {
        try {
          await appRouter?.waitUntilIdle(previous.socketPath);
          if (active === candidate) await openresty.stop(previous.id);
        } catch {
          console.warn("Previous worker is still busy. Will drain again before reuse.");
        }
      }
    },
    appRepoDir,
    publishedDir,
    appDbPath,
    uploadsDir,
    postgresUrl: env.CLOUDRON_POSTGRESQL_URL,
    snapshotsDir,
    gitDir: join(studioDir, "app-repo.git"),
    templatesDir: join(REPO_ROOT, "templates"),
    vendorDir: join(REPO_ROOT, "vendor", "static"),
    luaSdkDir: join(REPO_ROOT, "lua")
  });

  const gitRemote = new GitRemoteManager({
    gitDir: join(studioDir, "app-repo.git"),
    workTree: appRepoDir,
    tempDir: join(studioDir, "tmp-git"),
    getAllowedInternalHosts: () => getSiteConfig().allowedInternalHosts,
    allowLocalPathForTests: explicitDevAuth && !cloudron && !origin && env.ALOHA_ALLOW_LOCAL_GIT_REMOTE === "1"
  });

  dataReview = new DataReview(timeMachine, () => active?.appRoot);
  const agentSocket = join(runDir, "guidance", "studio.sock");
  const runtimeBackend: RuntimeBackend = existsSync(launcherSocketPath)
    ? new SocketLauncherBackend(launcherSocketPath)
    : new LocalDirectRuntimeBackend(join(dataDir, "agent-home"));
  if ((origin || cloudron) && runtimeBackend.kind === "local-direct")
    throw Error("Installed deployments require the privilege launcher");
  if (runtimeBackend.kind === "local-direct") {
    installGuides(join(dataDir, "agent-home"));
    const bin = join(toolsDir, "bin");
    mkdirSync(bin, { recursive: true });
    for (const [name, script, key, file] of [
      ["aloha-agent", "aloha-agent.mjs", "ALOHA_AGENT_SOCKET", agentSocket],
      ["aloha-ui", "aloha-ui.mjs", "ALOHA_PREVIEW_SOCKET", previewSocketPath],
      ["aloha-context", "aloha-context", "ALOHA_CONTEXT_FILE", join(runDir, "guidance", "context.json")]
    ]) {
      const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
      const wrapper = "#!/bin/sh\n" + key + "=" + quote(file) + " exec " + quote(join(REPO_ROOT,"scripts",script)) + ' "$@"\n';
      const tmp = join(bin, crypto.randomUUID());
      writeFileSync(tmp, wrapper, { mode: 0o755, flag: "wx" });
      renameSync(tmp, join(bin, name));
    }
  }
  const openresty = new OpenRestyManager(runtimeBackend);

  let editRevision = 0;
  // Filesystem events may arrive after the write has already been included
  // in the frozen draft. Recheck the tree on an event, including new files.
  const verifyRevision = async (revision: number | undefined, record: Report) => {
    if (revision !== undefined && revision !== editRevision) {
      await timeMachine.assertDraftUnchanged(record.tree);
    }
  };
  const reviews = join(appBaseDir, "reviews");
  const checkUi = async (root: string, socketPath: string, record: Report, baseline: boolean, revision: number | undefined, rehearsalUrl?:string) => {
    const account = baseline ? null : getSiteConfig().agentConfig.accountAdapter;
    const uiEnv: Record<string, string> = { PATH: process.env.PATH!, HOME: process.env.HOME || "/tmp" };
    if (rehearsalUrl) uiEnv.ALOHA_REHEARSAL_POSTGRES=rehearsalUrl;
    const checks = !baseline && activeAgent?.currentMigrationChecks();
    if (checks && checks.length) uiEnv.ALOHA_IMPORT_CHECKS = JSON.stringify(checks);
    if (process.env.PLAYWRIGHT_BROWSERS_PATH) uiEnv.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH;
    const timeoutMs = firefoxTimeoutMs(record);
    const result = await runtimeBackend.runShortTask({
      command: join(REPO_ROOT, "scripts", "aloha-ui.mjs"),
      args: [socketPath, "--review"],
      cwd: root,
      env: uiEnv,
      timeoutMs
    });
    if (result.timedOut) throw Error(`Firefox checks timed out after ${timeoutMs / 1000}s. Live version unchanged.`);
    const lines = result.stdout.trimEnd().split("\n");
    const output = lines.pop();
    if (output?.startsWith("ALOHA_EVIDENCE=")) {
      const evidence: Evidence = JSON.parse(output.slice("ALOHA_EVIDENCE=".length));
      if (baseline) Object.assign(record, evidence);
      else quality.compare(record, evidence, result.exitCode === 0);
    }
    if (result.exitCode !== 0) {
      if (/browserType.launch:|Executable doesn.t exist/.test(result.stderr)) throw Error("Firefox failed to start. Check the browser installation and test directory permissions.");
      throw new CheckFailure("UI checks failed. Live version unchanged. " + result.stderr.slice(0, 7800));
    }
    const summary = browserSummary(lines, checks ? checks.length : 0);
    if (record.images.length !== 6) throw Error("Incomplete QA screenshots. Retry checks.");
    if (!baseline && account !== getSiteConfig().agentConfig.accountAdapter) throw Error("AI account changed. Retry checks.");
    if (!baseline) await verifyRevision(revision, record);
    if (account) {
      quality.reserveCall();
      checkProgress?.("Reviewing screenshots");
      await reviewScreenshots(account, record.images, runtimeBackend, toolsDir, reviews, record.before);
      if (account !== getSiteConfig().agentConfig.accountAdapter) throw Error("AI account changed. Retry checks.");
    }
    return summary + (account ? "\nVisual review passed" : "");
  };

  // Only a disposable cluster or a private SQLite copy is passed to the test worker.
  // Capture the shape before synthetic browser journeys can write any records.
  const rehearseDatabase = async (source:string,tree:string,browser:boolean, migration?:unknown) => {
    const root = join(checksDir,"migration-source");
    const data = join(checksDir,"migration-data");
    const socketPath = join(runDir,"checks","test.sock");
    const isolated = sandbox(data,"checks");
    const sqlite = isolated.config.dbPath;
    const clean = () => {
      rmSync(socketPath,{force:true});
      for(const dir of [root,data]) rmSync(dir,{recursive:true,force:true});
    };
    const run = async (postgres?:string) => {
      const target = {sqlite,postgres};
      isolated.config.postgresUrl = postgres ?? "";
      if (!postgres && existsSync(appDbPath)) {
        await execFileAsync("sqlite3",sqliteCli(appDbPath,"VACUUM INTO '"+sqlite.replaceAll("'","''")+"';"),{timeout:20000});
      } else writeFileSync(sqlite,"");
      chmodSync(sqlite,0o660);
      const before = await schema(target,true);
      const observed = postgres ? await watchRehearsalDeletes(postgres) : undefined;
      let summary = postgres ? "PostgreSQL schema rehearsal" : "Live-DB copy migration check passed";
      await isolated.bridge.start();
      try {
        const start = () => startInstance({id:"openresty-test",socketPath,runtimeDir:join(runDir,"nginx-test"),appRoot:root},isolated);
        await start();
        if(!await probeUnixHealth(socketPath,"/"))
          throw new CheckFailure("Candidate failed against a copy of the live database schema ("+(postgres?"PostgreSQL":"SQLite")+"). Live version unchanged.");
        const after = await schema(target,true);
        const check = {tree,before,after,starterRows:await captureStarterRows(target,before,after),warnings:await observed?.()};
        const selected = migration === undefined ? [] : reviewMigration(liveDb,preview.config.dbPath,check).select(migration);
        if (selected.length) {
          await openresty.stop("openresty-test");
          if (postgres) {
            await testOnRehearsalCopy(postgres, copy => applySelection({ sqlite, postgres: copy }, selected));
          } else await applySelection(target,selected);
        }
        if (!postgres) {
          const integrity = await execFileAsync("sqlite3",sqliteCli(sqlite,"PRAGMA integrity_check; PRAGMA foreign_key_check;"),{timeout:15000});
          if(integrity.stdout.trim()!=="ok") throw new CheckFailure("Migration failed SQLite integrity or foreign key checks.");
        } else if (browser) {
          const report=quality.begin(tree);
          Object.assign(report,planFor(root));
          const journeys = async (url: string) => {
            summary += ": " + await checkUi(root,socketPath,report,true,undefined,url);
          };
          try {
            // A schema-only upgrade copy knows which migrations ran but has none
            // of their starter records. Keep it intact for the upgrade checks.
            if (before.some(t => t.name === "_aloha_migrations")) {
              if (!selected.length) await openresty.stop("openresty-test");
              await testOnFreshDatabase(postgres, async fresh => {
                isolated.config.postgresUrl = fresh;
                try {
                  await start();
                  if (!await probeUnixHealth(socketPath, "/")) throw Error("Fresh PostgreSQL setup failed.");
                  const initial = await schema({sqlite, postgres:fresh});
                  const {risks} = compareSchema(initial, after);
                  if (risks.length) throw Error("Fresh and upgraded schemas differ. " + risks.join(". "));
                  await journeys(fresh);
                } finally {
                  await openresty.stop("openresty-test");
                }
              });
            } else {
              if (selected.length) {
                await start();
                if (!await probeUnixHealth(socketPath)) throw Error("Could not restart the migration test worker.");
              }
              await journeys(postgres);
            }
          } catch(error) { throw new CheckFailure("PostgreSQL journeys failed. "+(error instanceof Error?error.message:"")); }
        }
        return {check,summary};
      } finally {
        try {await openresty.stop("openresty-test");}
        finally {await isolated.bridge.stop();}
      }
    };
    clean();
    try {
      cpSync(source,root,{recursive:true});
      timeMachine.setReadOnlyGroupAccess(root);
      mkdirSync(data,{mode:0o2770});
      chmodSync(data,0o2770);
      return liveDb.postgres ? await withPostgresSandbox(studioDir,liveDb.postgres,run) : await run();
    } finally { clean(); }
  };

  const runChecks = async (tree: string, record: Report, revision: number | undefined, baseline = false, migration?: unknown) => {
    const root = join(checksDir, "source");
    const data = join(checksDir, "scratch");
    const socketPath = join(runDir, "checks", "test.sock");
    const test = sandbox(data, "checks");
    const clear = () => {
      rmSync(socketPath, { force: true });
      for (const dir of [root, data]) rmSync(dir, { recursive: true, force: true });
    };
    const results = ["OpenResty, fresh SQLite"];
    let check:Rehearsal|undefined;
    clear();
    try {
      try { Object.assign(record, planFor(tree)); }
      catch { throw new CheckFailure("Invalid ui-checks.json. Provide 1–10 journeys with local paths."); }
      cpSync(tree, root, { recursive: true });
      timeMachine.setReadOnlyGroupAccess(root);
      mkdirSync(data);
      chmodSync(data, 0o2770);
      writeFileSync(test.config.dbPath, "", { mode: 0o660 });
      await test.bridge.start();
      try {
        await startInstance({ id: "openresty-test", socketPath, runtimeDir: join(runDir, "nginx-test"), appRoot: root }, test);
        const required = !baseline && activeAgent?.currentMigrationChecks();
        if (required && required.length) {
          checkProgress?.("Verifying all imported pages");
          const missing = await unavailableRoutes(socketPath,required);
          if (missing.length) throw new CheckFailure("Missing or unavailable migration pages: "+missing.join(", ")+". Check each Lapis route and corresponding view, including the shared layout.");
        }
        if ((!required || !required.some(c=>c.path==="/")) && !await probeUnixHealth(socketPath, "/")) throw new CheckFailure("Candidate homepage failed. Live version unchanged.");
        checkProgress?.(baseline ? "Checking the previous version" : "Testing pages in Firefox at six widths");
        results.push(await checkUi(root, socketPath, record, baseline, revision));
      } finally {
        try { await openresty.stop("openresty-test"); }
        finally { await test.bridge.stop(); }
      }
      if (!baseline) await verifyRevision(revision, record);
      if (!baseline) {
        checkProgress?.("Rehearsing live database changes");
        const result = await rehearseDatabase(tree,record.tree,true,migration);
        check=result.check;
        const {risks,changes}=compareSchema(check.before,check.after);
        risks.push(...check.warnings??[]);
        if(risks.length) throw new CheckFailure("Possible data loss. "+risks.join(". "));
        results.push(result.summary,...changes);
      }
      if (!baseline) await verifyRevision(revision, record);
      if (!baseline) checkProgress?.("Checking database and offline tests");
      if (!baseline && kernbox.enabled) results.push(await kernbox.run(tree, test.config.dbPath));
      else if (!baseline && ["kernbox.sql", "kernbox.lua"].some(name => existsSync(join(tree, "tests", name)))) {
        results.push(await kernbox.runLocal(tree, test.config.dbPath));
      }
      return {check,summary:results.join("\n")};
    } finally {
      clear();
    }
  };

  let activeAgent: AgentOrchestrator | undefined;
  const checkProgress = (stage: string) => activeAgent?.checkStage(stage);
  const checkRelease = async (root: string, tree: string, draft = false, migration?: unknown) => {
    const report = (title: string, detail: string, kind: "gate" | "error" = "gate") => {
      const card = eventsDb.addActivityCard({ runId: "preflight", kind, title, detail });
      studioServerRef?.broadcast({ type: "card", card });
    };
    const revision = draft ? editRevision : undefined;
    const record = quality.begin(tree);
    const live = getSiteConfig().publishedCommitSha;
    // Existing sites have no screenshot history. Replay the last live code once
    // against disposable data, never against visitors or the production database.
    if (active && live && quality.baseline()?.sha !== live) {
      const prior = quality.begin(live);
      try {
        await runChecks(active.appRoot, prior, revision, true);
        quality.promote(prior, live);
      } catch {
        const warning = "The previous version could not be replayed locally.";
        report("No comparison available", warning);
        if (quality.preferences().protectFlows) {
          quality.finish(record,false,warning);
          throw Error(warning + " Protected workflows require a baseline.");
        }
      }
    }
    try {
      await verifyRevision(revision, record);
      const {check,summary:result} = await runChecks(root, record, revision, false, migration);
      await verifyRevision(revision, record);
      quality.finish(record,true,result);
      report("Release checks passed", result);
      return check;
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Test failed";
      if (err instanceof WorkspaceChanged) throw err;
      quality.finish(record,false,reason,err instanceof CheckFailure);
      report("Release checks failed", reason, "error");
      throw err;
    }
  };

  const syncOpenResty = async () => {
    await startInstance({
      id: "openresty-preview",
      socketPath: previewSocketPath,
      runtimeDir: join(runDir, "nginx-preview"),
      appRoot: appRepoDir
    }, preview).catch(() => console.warn("Preview unavailable. Will retry on the next health check."));
    if (active) await startInstance(active);
  };

  const startInstance = async (slot: Pick<OpenRestyInstanceConfig, "id" | "socketPath" | "runtimeDir" | "appRoot">, isolated?: typeof preview) => {
    const cfg = getSiteConfig();
    await openresty.startOrReload({
      ...slot,
      luaSdkDir: join(REPO_ROOT, "lua"),
      dbPath: appDbPath,
      uploadsDir,
      bridgeSocketPath,
      bridgeToken,
      cronToken,
      sessionSecret: appSessionSecret,
      siteName: cfg.siteName,
      safeMode: cfg.safeMode,
      codeCache: slot.id === "openresty-preview" ? "off" : "on",
      postgresUrl: env.CLOUDRON_POSTGRESQL_URL,
      liveOriginUrl: liveOriginResolved,
      ...isolated?.config
    });
  };

  let appRouter: AppRouterServer | null = null;
  let studioServer: StudioServer | null = null;
  let studioServerRef: StudioServer | null = null;
  let startedMailPolling = false;

  let cronScheduler: CronScheduler | null = null;
  let stopAgent: (() => Promise<void>) | undefined;
  const stopPartial = async () => {
    cronScheduler?.stop();
    await stopAgent?.();
    if (startedMailPolling) mailService.stopImapPolling();
    if (studioServer) await studioServer.stop().catch(() => undefined);
    if (appRouter) await appRouter.stop().catch(() => undefined);
    await openresty.stopAll().catch(() => undefined);
    await preview.bridge.stop().catch(() => undefined);
    await bridgeServer.stop().catch(() => undefined);
    await llmProxy.stop().catch(() => undefined);
    eventsDb.close();
  };

  try {
    await llmProxy.start();
    await bridgeServer.start();
    await preview.bridge.start();

    if (!timeMachine.isInitialized()) {
      const initialCp = await timeMachine.initializeFromStarter({
        starterId: getSiteConfig().starterId,
        siteName: getSiteConfig().siteName,
        safeMode: getSiteConfig().safeMode,
        publishMode: getSiteConfig().publishMode
      });
      const cfg = getSiteConfig();
      if (!cfg.onboarded && cfg.starterId === "blank") eventsDb.setSetting(initialBlankKey, initialCp.sha);
      cfg.publishedCommitSha = initialCp.sha;
      cfg.lastGoodCommitSha = initialCp.sha;
      saveSiteConfig(cfg);
    } else {
      // Recover the last publication, never an unfinished edit or unpublished HEAD.
      const cfg = getSiteConfig();
      await timeMachine.publishCommit(cfg.publishedCommitSha ?? undefined, cfg.safeMode);
    }

    refreshContext();
    const dataInspector = new DataInspector(appDbPath);

    const orchestrator = new AgentOrchestrator({
      attachmentRoot: join(runDir, "guidance"),
      reviews,
      quality,
      eventsDb,
      vault,
      llmProxy,
      timeMachine,
      dataInspector: new DataInspector(preview.config.dbPath, true),
      liveSchema: () => schemaForAgent(liveDb),
      kernboxEnabled: kernbox.enabled,
      runtimeBackend,
      toolsDir,
      getSiteConfig,
      saveSiteConfig,
      onReloadPreview: async () => {
        await openresty.reloadCodeOrConfig("openresty-preview");
      },
      broadcast: (ev) => {
        studioServerRef?.broadcast(ev);
      },
      onBudgetReached: async (todayUsd, dailyCapUsd) => {
        await ownerAlerts.notify({
          kind: "budget_cap",
          key: `budget:${new Date().toISOString().slice(0, 10)}`,
          subject: "Daily AI budget cap reached",
          body: `Today's metered AI spend (\$${todayUsd.toFixed(2)}) reached your daily cap of \$${dailyCapUsd.toFixed(2)}.`
        });
      }
    });

    orchestrator.recoverOnStartup();

    const selfHeal = new SelfHealService({
      eventsDb,
      timeMachine,
      orchestrator,
      getSiteConfig,
      saveSiteConfig,
      onReloadApps: syncOpenResty,
      broadcast: (ev) => {
        studioServerRef?.broadcast(ev);
      },
      isWorkspaceActivelyEdited: () => orchestrator.isBusy(),
      onRollbackAlert: async ({ route, errorClass, rolledBackToSha }) => {
        await ownerAlerts.notify({
          kind: "rollback",
          key: `rollback:${route}:${errorClass}`,
          subject: `Auto-rollback triggered on ${route}`,
          body: `Repeated ${errorClass} errors on ${route} tripped the self-healing circuit breaker. Live site was safely restored to ${rolledBackToSha?.slice(0, 7) ?? "the previous working version"}.`
        });
      }
    });

    cronScheduler = new CronScheduler({
      eventsDb,
      getLiveSocketPath: () => active?.socketPath,
      cronToken,
      bridgeToken,
      onRunCompleted: (run) => {
        studioServerRef?.broadcast({ type: "cron_run", run });
      },
      onJobFailed: async (res) => {
        await ownerAlerts.notify({
          kind: "cron_failure",
          key: `cron:${res.jobName}`,
          subject: `Scheduled job '${res.jobName}' failed`,
          body: `Cron job '${res.jobName}' (${res.path}) failed.\nError: ${res.errorMessage ?? `HTTP ${res.statusCode}`}`
        });
      }
    });

    orchestrator.setPostCommitHook((cp) => {
      void selfHeal.runPostCommitAutoReview(cp).catch(() => undefined);
    });

    openresty.on(
      "app_error",
      (err: {
        source: "nginx" | "lua";
        route: string;
        statusCode: number;
        errorClass: string;
        message: string;
        instanceId?: "openresty-test" | "openresty-preview" | "openresty-live" | "openresty-next";
      }) => {
        void selfHeal.reportError({
          source: err.source,
          route: err.route,
          statusCode: err.statusCode,
          errorClass: err.errorClass,
          message: err.message,
          observeOnly: err.instanceId !== active?.id
        });
      }
    );

    appRouter = new AppRouterServer({
      host: origin ? "127.0.0.1" : host,
      port: requestedLivePort,
      previewSocketPath,
      ensurePreview: () => openresty.ensurePreview(),
      getLiveSocketPath: () => active!.socketPath,
      liveRoot: () => active?.appRoot,
      isLiveAdmin: user => studioServerRef?.isLiveAdmin(user) ?? false,
      studioAuth,
      vault,
      selfHeal,
      eventsDb,
      getSiteConfig,
      previewErrorLogPath: join(runDir, "nginx-preview", "logs", "error.log")
    });
    const liveStarted = await appRouter.start();

    if (!origin && !split) {
      liveOriginResolved = `http://127.0.0.1:${liveStarted.port}`;
    }

    await syncOpenResty();

    const allowedStudioUsers = (env.ALOHA_STUDIO_ALLOWED_USERS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const allowedStudioGroups = (env.ALOHA_STUDIO_ALLOWED_GROUPS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    reviewData();
    activeAgent = orchestrator;
    let repoWatcher: FSWatcher | null = null;
    let reloadDebounce: NodeJS.Timeout | null = null;
    let saveDebounce: NodeJS.Timeout | null = null;
    let stopped = false;
    // Explicit guest imports and filesystem notifications share the same timers.
    // A workspace lock can mask a file event, and recursive watch is optional.
    function queueWorkspaceChange(external: boolean, importedAsset = false) {
      if (stopped) return;
      if (!external && !importedAsset) orchestrator.noteWrite();
      const revision = ++editRevision;
      // Preview refresh and release checks have different costs. A managed
      // run checkpoints itself at turn end. A terminal has no turn protocol.
      if (!reloadDebounce) studioServerRef?.broadcast({ type: "checks_changed" });
      if (reloadDebounce) clearTimeout(reloadDebounce);
      reloadDebounce = setTimeout(() => {
        reloadDebounce = null;
        // Let the selected route display errors too. Do not execute the homepage on each save.
        if (!stopped && revision === editRevision) studioServerRef?.broadcast({ type: "preview_reload" });
      }, 180);
      reloadDebounce.unref();
      if (saveDebounce) clearTimeout(saveDebounce);
      if (!external) return;

      const lastWrite = Date.now();
      const save = () => {
        const now = Date.now();
        const quiet = now - (studioServerRef?.lastTerminalOutput ?? 0);
        // Keep grouping while the CLI is still working. A continuously
        // streaming log must not prevent a stable draft being checked.
        if (quiet < 2000 && now - lastWrite < 20000) {
          saveDebounce = setTimeout(save, 2000 - quiet);
          saveDebounce.unref();
          return;
        }
        saveDebounce = null;
        const current = () => !stopped && revision === editRevision;
        if (!current()) return;
        void (async () => {
          const cp = await orchestrator.saveTerminalDraft(current);
          if (!cp || stopped) return;
          studioServerRef?.broadcast({ type: "checkpoint", checkpoint: cp });
          studioServerRef?.broadcast({ type: "config", config: getSiteConfig() });
          if (current()) await selfHeal.runPostCommitAutoReview(cp);
        })().catch(err => {
          if (!current() || err instanceof WorkspaceChanged) return;
          const card = eventsDb.addActivityCard({
            runId: "terminal", kind: "error", title: "Terminal edit could not be released",
            detail: err instanceof Error ? err.message : String(err)
          });
          studioServerRef?.broadcast({ type: "card", card });
        });
      };
      saveDebounce = setTimeout(save, 3500);
      saveDebounce.unref();
    }

    const studioOptions: StudioServerOptions = {
      quality, refreshContext, dataReview, reviewData,
      onGuestApplied: () => queueWorkspaceChange(true),
      onAgentEvent: event => studioServerRef?.broadcast(event),
      host,
      port: requestedStudioPort,
      previewMail: preview.mail,
      previewDbPath: preview.config.dbPath,
      livePostgresUrl: liveDb.postgres,
      publishPlan: sha => timeMachine.inspectCommit(sha, getSiteConfig().safeMode, async (dir,tree) => {
        const result=await rehearseDatabase(dir,tree,false);
        return reviewMigration(liveDb,preview.config.dbPath,result.check).plan;
      }),
      kernboxEnabled: kernbox.enabled,
      webDistDir: join(REPO_ROOT, "dist", "web"),
      toolsDir,
      previewSocketPath,
      eventsDb,
      vault,
      studioAuth,
      timeMachine,
      dataInspector,
      orchestrator,
      selfHeal,
      cronScheduler,
      ownerAlerts,
      gitRemote,
      mailService,
      bridgeServer,
      llmProxy,
      openresty,
      runtimeBackend,
      getSiteConfig,
      saveSiteConfig,
      onSyncRuntimeConfig: syncOpenResty,
      getLiveOriginUrl: () => liveOriginResolved,
      getStudioOriginUrl: () => studioOriginResolved,
      allowedStudioUsers,
      allowedStudioGroups,
      liveAppHandler: split ? undefined : appRouter.getExpressApp(),
      liveUpgradeHandler: split ? undefined : (req, socket, head) => appRouter!.handleUpgrade(req, socket, head),
      getOpenRestySocketsHealth: () => probeServicePair(
        probeUnixHealth(active!.socketPath), openresty.ensurePreview()
      )
    };
    studioServer = new StudioServer(studioOptions);
    studioServerRef = studioServer;
    stopAgent = await serveAgent(agentSocket,studioOptions);
    const studioStarted = await studioServer.start();

    if (!origin && !split) studioOriginResolved = `http://127.0.0.1:${studioStarted.port}`;
    saveSiteConfig(getSiteConfig());

    mailService.startImapPolling(() => active!.socketPath, 30_000);
    startedMailPolling = true;
    cronScheduler.start();

    try {
      repoWatcher = watch(appRepoDir, { recursive: true }, (_eventType, filename) => {
        const name = typeof filename === "string" ? filename : "";
        if (
          !name ||
          name.startsWith(".git") ||
          name.startsWith(".aloha-context") ||
          name === ".aloha-agents.log" ||
          name.startsWith(".agents") ||
          name.endsWith("~") ||
          name.endsWith(".swp") ||
          name.endsWith(".tmp")
        ) {
          return;
        }
        // CLI writes during a check invalidate its frozen tree. Queue the newest
        // revision behind that check, even when the earlier preview is broken.
        if (!/\.(?:lua|etlua|css|js|mjs|html|svg|sql|json|png|jpe?g|webp|woff2?)$/i.test(name)) return;
        queueWorkspaceChange(!orchestrator.isBusy() || timeMachine.isChecking, name.startsWith("static/migrated/"));
      });
    } catch {
      // ignore if recursive watch unsupported
    }

    const stopAll = async () => {
      stopped = true;
      if (saveDebounce) clearTimeout(saveDebounce);
      if (reloadDebounce) {
        clearTimeout(reloadDebounce);
        reloadDebounce = null;
      }
      if (repoWatcher) {
        repoWatcher.close();
        repoWatcher = null;
      }
      await stopPartial();
    };

    return {
      studioUrl: studioOriginResolved,
      liveUrl: liveOriginResolved,
      studioPort: studioStarted.port,
      livePort: liveStarted.port,
      bridgeSocketPath,
      bridgeToken,
      eventsDb,
      vault,
      llmProxy,
      mailService,
      bridgeServer,
      timeMachine,
      dataInspector,
      orchestrator,
      selfHeal,
      cronScheduler,
      ownerAlerts,
      openresty,
      appRouter,
      studioServer,
      stop: stopAll
    };
  } catch (err) {
    await stopPartial();
    throw err;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.env.CLOUDRON_APP_ORIGIN) {
    try { cloudronOrigins(process.env); }
    catch {
      // Keep the settings instructions reachable during legacy upgrades without
      // starting a shared-origin editor or exposing any app endpoints.
      const {createServer} = await import("node:http");
      for (const port of [3000,3001]) createServer((req,res)=>{
        const health=req.url==="/health";
        res.writeHead(health ? 200 : 503,{"Content-Type":"text/plain; charset=utf-8",
          "Cache-Control":"no-store","Content-Security-Policy":"default-src 'none'"});
        res.end(health ? "Setup required" :
          "ALOHA Studio setup required. In Cloudron, open this app’s Location settings. Choose the main address for Studio and a different Live site domain. Save both addresses to restart the app.");
      }).listen(port,"0.0.0.0");
      console.error("Setup required: configure distinct Studio and Live addresses in Cloudron");
      await new Promise<never>(()=>{});
    }
  }
  const handle = await createAlohaPlatform();
  console.log(`[aloha-studio] Studio running on ${handle.studioUrl}`);
  console.log(`[aloha-studio] Live app router running on ${handle.liveUrl}`);

  const shutdown = async () => {
    await handle.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}
