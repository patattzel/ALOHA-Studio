import { pipeline } from "node:stream/promises";
import { createReadStream } from "node:fs";
import { tableRoutes } from "./table-routes.js";
import {editorDocument,validTab} from "./security/studio-tab.js";
import {getTrustedClientIp} from "./app-router.js";
import { editLiteral } from "./inline-text.js";
import { parseFiles } from "./agents/chat-files.js";
import { defaultProjectName } from "../shared/migration.js";
import {transferPreview} from "./table-transfer.js";
import { inspectArchive, inspectSite, migrationBrand, readMigrationBuild } from "./agents/site-source.js";
import { interviewQuestion } from "./agents/interview.js";
import { mountMcp } from "./mcp.js";
import { CliManager } from "./agents/cli-manager.js";
import { STUDIO_VERSION } from "./version.js";
import crypto from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join, posix, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { initialBlankKey } from "./coming-soon.js";
import { openSqlite } from "./db/safe-sqlite.js";
import { withRepoEntry, writeRepoEntry } from "./security/repo-files.js";
import express from "express";
import { WebSocket, WebSocketServer } from "ws";
import {
  normalizeThemeTokens,
  parseThemeCss,
  renderThemeCss
} from "../shared/theme-presets.js";
import type {
  AgentConfig,
  AppSecretSummary,
  OriginIsolationStatus,
  OwnerAlertConfig,
  PreviewPersona,
  SiteConfig,
  StudioBootstrapPayload,
  StudioRole,
  TerminalPresetId,
  ThemeTokens
} from "../shared/types.js";
import type { AgentOrchestrator } from "./agents/agent-orchestrator.js";
import { AI_ACCOUNTS, isAiAccount, type AiAccount } from "../shared/ai-accounts.js";
import {
  ACCOUNT_LOGIN_ARGS,
  accountStatus,
  requireAiAccount,
  checkAgyAuthStatus,
  listCliToolStatuses,
  logoutAgy,
  resolveCliBinary
} from "./agents/cli-adapters.js";
import type { BridgeServer } from "./bridges/bridge-server.js";
import type { MailService } from "./bridges/mail-service.js";
import { hashScryptPassword, type DataInspector } from "./data-inspector.js";
import { guestAgent, activeGuestLogin, type GuestReview } from "../shared/guest-agents.js";
import { applyReview, prepareReview } from "./runtime/guest-review.js";
import { openGuest } from "./runtime/guest.js";
import type { EventsDb } from "./db/events-db.js";
import type { CronScheduler } from "./loops/cron-scheduler.js";
import { resolveOwnerAlertConfig, type OwnerAlertService } from "./loops/owner-alerts.js";
import type { SelfHealService } from "./loops/self-heal.js";
import type { RuntimeBackend, TerminalHandle } from "./runtime/launcher.js";
import type { OpenRestyManager } from "./runtime/openresty-manager.js";
import type { LlmProxyServer } from "./security/llm-proxy.js";
import { validateSingleFileContent } from "./security/lua-gate.js";
import { LIVE_SSO_VERSION, parseCookies, type StudioAuth, type StudioUser } from "./security/studio-auth.js";
import {
  exportEncryptedAiProfile,
  importEncryptedAiProfile,
  type SecretVault
} from "./security/vault.js";
import { validateGitRemoteUrl, type GitRemoteConfig, type GitRemoteManager } from "./versioning/git-remote.js";
import { LuaGateBlockedError, type TimeMachine } from "./versioning/time-machine.js";

function sanitizeRelativePath(raw: unknown): string {
  if (typeof raw !== "string") return "/";
  if (/[\x00-\x1f\x7f]/.test(raw)) return "/";
  return /^\/(?:[^/\\\x00-\x1f\x7f].*)?$/.test(raw) ? raw : "/";
}

export interface StudioServerOptions {
  onGuestApplied: () => void;
  refreshContext: () => void;
  dataReview: import("./data-review.js").DataReview;
  reviewData: () => void;
  onAgentEvent: (event: Record<string,unknown>) => void;
  quality: import("./quality.js").Quality;
  host?: string;
  port?: number;
  webDistDir: string;
  toolsDir: string;
  previewSocketPath: string;
  previewDbPath?: string;
  publishPlan?: (sha?:string)=>Promise<unknown>;
  previewMail: MailService;
  kernboxEnabled: boolean;
  eventsDb: EventsDb;
  vault: SecretVault;
  studioAuth: StudioAuth;
  timeMachine: TimeMachine;
  dataInspector: DataInspector;
  livePostgresUrl?: string;
  orchestrator: AgentOrchestrator;
  selfHeal: SelfHealService;
  cronScheduler?: CronScheduler;
  ownerAlerts?: OwnerAlertService;
  gitRemote?: GitRemoteManager;
  mailService: MailService;
  bridgeServer: BridgeServer;
  llmProxy: LlmProxyServer;
  openresty: OpenRestyManager;
  runtimeBackend: RuntimeBackend;
  getSiteConfig: () => SiteConfig;
  saveSiteConfig: (cfg: SiteConfig) => void;
  onSyncRuntimeConfig: () => Promise<void>;
  getLiveOriginUrl: () => string;
  getStudioOriginUrl: () => string;
  allowedStudioUsers?: string[];
  allowedStudioGroups?: string[];
  liveAppHandler?: express.Express;
  liveUpgradeHandler?: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => Promise<void>;
  getOpenRestySocketsHealth: () => Promise<{ preview: boolean; live: boolean }>;
}

function stripAnsi(raw: string): string {
  return raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}

function extractOAuthUrl(raw: string): string | null {
  const clean = stripAnsi(raw).replace(/\r/g, "");
  const matches = clean.match(/https:\/\/[^\s"'<>)\]]+/g) ?? [];
  if (matches.length === 0) return null;
  const authMatches = matches
    .map((u) => u.replace(/[.,;:]+$/, ""))
    .filter((u) => {
      const lower = u.toLowerCase();
      if (
        lower.includes("policies.google.com") ||
        lower.endsWith("/terms") ||
        lower.endsWith("/privacy") ||
        lower.includes("/terms/") ||
        lower.includes("/privacy/") ||
        lower.includes("/docs/") ||
        lower.includes("/support")
      ) {
        return false;
      }
      return (
        lower.includes("accounts.google.com") ||
        lower.includes("oauth") ||
        lower.includes("authorize") ||
        lower.includes("code_challenge") ||
        lower.includes("client_id=") ||
        lower.includes("device") ||
        lower.includes("signin") ||
        lower.includes("/login")
      );
    });
  return authMatches[0] ?? null;
}

interface AgyLoginSession {
  handle: TerminalHandle;
  output: string;
  url: string | null;
  done: boolean;
  exitCode: number | null;
  createdAt: number;
}

interface PersistentTerminalSession {
  guestOwner?: string;
  id: string;
  title: string;
  preset: TerminalPresetId;
  handle: TerminalHandle;
  scrollback: string;
  lastUrl: string | null;
  running: boolean;
  exitCode: number | null;
  createdAt: string;
  subscribers: Set<WebSocket>;
}

import {engine,parseResearch} from "./agents/research.js";
import {configureInsights,insights,exampleInsights,trimInsights,insightNotice} from "./insights.js";
import {schedules,saveSchedule,cancelSchedule,runDue} from "./loops/editorial-scheduler.js";
export class StudioServer {
  private editorialTimer?:NodeJS.Timeout;
  lastTerminalOutput = 0;
  private readonly app = express();
  private server: http.Server | null = null;
  private closeInspector?: () => Promise<void>;
  private closeReleases?: () => Promise<void>;
  private wss: WebSocketServer | null = null;
  private readonly wsClients = new Set<WebSocket>();
  private readonly wsUsers = new WeakMap<WebSocket, StudioUser>();
  private readonly wsTerminals = new Map<WebSocket, TerminalHandle>();
  private readonly persistentTerminals = new Map<string, PersistentTerminalSession>();
  private readonly agyLoginSessions = new Map<string, AgyLoginSession>();
  private boundPort = 0;
  private readonly cliManager: CliManager;

  constructor(private readonly options: StudioServerOptions) {
    this.cliManager = new CliManager({
      tools: options.toolsDir, runtime: options.runtimeBackend,
      cwd: resolve(options.timeMachine.options.appRepoDir, ".."),
      busy: () => options.orchestrator.isBusy() || this.wsTerminals.size > 0 || Array.from(this.persistentTerminals.values()).some(t=>t.running) ||
        Array.from(this.agyLoginSessions.values()).some(session => !session.done)
    });
    this.app.disable("x-powered-by");
    this.app.use((req, res, next) => {
      const p = req.path.toLowerCase() || "/";
      const standalone = this.options.studioAuth.standalone;
      if (this.options.studioAuth.cloudron || standalone) {
        // Cloudron checks the internal port directly, without the external Host.
        const probe = req.path === "/health" && (req.method === "GET" || req.method === "HEAD");
        if (!/^\/(?![\/\\])/.test(req.originalUrl)) {
          res.sendStatus(400);
          return;
        }
        if (!probe && !this.isStudioHost(req)) {
          res.sendStatus(421);
          return;
        }
        if (!standalone || /^\/(?:api|auth|_studio)(?:\/|$)/.test(p)) {
          if (req.headers.origin !== undefined && !this.isTrustedStudioOrigin(req.headers.origin, req)) {
            res.sendStatus(403);
            return;
          }
          res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        }
        if (p.startsWith("/auth/") || p.startsWith("/api/")) {
          res.setHeader("Cache-Control", "private, no-store");
        }
      }
      if(req.get("service-worker") || req.get("sec-fetch-dest")==="serviceworker"){
        res.sendStatus(403);return;
      }
      const isStudioRoute =
        p === "/_studio" ||
        p.startsWith("/_studio/") ||
        p.startsWith("/api/") ||
        p.startsWith("/auth/") ||
        p === "/health";
      if (isStudioRoute) {
        res.setHeader("Cross-Origin-Opener-Policy","same-origin");
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
        res.setHeader("Referrer-Policy", this.options.studioAuth.cloudron && p.startsWith("/auth/") ? "no-referrer" : "same-origin");
      }
      res.setHeader("X-Content-Type-Options", "nosniff");
      next();
    });
    this.app.use(["/api","/auth"],(req,res,next)=>{
      const split = this.options.studioAuth.cloudron;
      if ((split || this.options.studioAuth.standalone) && req.method !== "GET" && req.method !== "HEAD" && !this.isTrustedStudioOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: "Studio origin required" });
        return;
      }
      if((req.baseUrl.toLowerCase()==="/api" || req.method!=="GET") && !validTab(req, false, split)){
        res.status(403).json({error:"Open Studio in a new tab or reload to reconnect."});return;
      }
      next();
    });
    this.app.use("/api", express.json({ limit: "12mb" }));
    this.app.use("/auth", express.json({ limit: "1mb" }));
    this.setupRoutes();
  }

  getPort(): number {
    return this.boundPort;
  }

  private isStudioHost(req: http.IncomingMessage): boolean {
    const studio = new URL(this.options.getStudioOriginUrl());
    const host = req.headers.host?.toLowerCase();
    return req.headersDistinct.host?.length === 1 &&
      (host === studio.host || (!studio.port && host === studio.host + (studio.protocol === "https:" ? ":443" : ":80")));
  }

  private isTrustedStudioOrigin(originHeader: string | undefined, req: http.IncomingMessage): boolean {
    if (!originHeader) return false;
    try {
      const expectedStudio = new URL(this.options.getStudioOriginUrl());
      if (this.options.studioAuth.cloudron) return originHeader === expectedStudio.origin;
      const got = new URL(originHeader);
      const normalizeHost = (h: string) => (h === "localhost" ? "127.0.0.1" : h.toLowerCase());
      const matchesUrl = (expected: URL): boolean =>
        got.protocol === expected.protocol &&
        got.port === expected.port &&
        normalizeHost(got.hostname) === normalizeHost(expected.hostname);

      if (this.options.studioAuth.standalone) return got.origin === expectedStudio.origin;
      if (matchesUrl(expectedStudio)) return true;

      if (typeof req.headers.host === "string" && req.headers.host.trim()) {
        const hostProto = this.options.studioAuth.detectHttps(req) ? "https" : "http";
        const hostUrl = new URL(`${hostProto}://${req.headers.host}`);
        if (matchesUrl(hostUrl)) return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  private resolveStudioRole(user: StudioUser, claimOwnerIfUnset = true): StudioRole | null {
    if (user.authMode === "invite") {
      if(!user.inviteId)return null;
      if (user.inviteId) {
        const inv = this.options.eventsDb.getInviteById(user.inviteId,"studio");
        if (!inv || inv.revokedAt || new Date(inv.expiresAt).getTime() <= Date.now()) {
          return null;
        }
      }
      // Studio invites can only grant viewer or editor, never admin.
      return user.role === "editor" ? "editor" : "viewer";
    }
    if (user.authMode === "dev") {
      return user.role ?? "admin";
    }

    const roleRank: Record<StudioRole, number> = { viewer: 1, editor: 2, admin: 3 };
    let bestRole: StudioRole | null = null;
    const consider = (r: StudioRole | null) => {
      if (r && (!bestRole || roleRank[r] > roleRank[bestRole])) bestRole = r;
    };

    // Check explicit DB studio_roles assignments first
    const assignments = this.options.eventsDb.listStudioRoles();
    const userIds = new Set(
      [user.id, user.username, user.email].filter((v): v is string => Boolean(v)).map((v) => v.toLowerCase())
    );
    const userGroups = new Set((user.groups ?? []).map((g) => g.toLowerCase()));
    for (const a of assignments) {
      if (a.kind === "user" && userIds.has(a.subject.toLowerCase())) consider(a.role);
      if (a.kind === "group" && userGroups.has(a.subject.toLowerCase())) consider(a.role);
    }

    const allowedUsers = this.options.allowedStudioUsers ?? [];
    const allowedGroups = this.options.allowedStudioGroups ?? [];
    if (allowedUsers.length > 0 || allowedGroups.length > 0) {
      if (
        allowedUsers.includes(user.id) ||
        allowedUsers.includes(user.username) ||
        (user.email ? allowedUsers.includes(user.email) : false) ||
        (user.groups ?? []).some((g) => allowedGroups.includes(g))
      ) {
        consider("admin");
      }
      return bestRole;
    }

    let ownerSub = this.options.eventsDb.getSetting<string>("studio_owner_sub");
    if (!ownerSub && claimOwnerIfUnset && user.groups?.some(g=>["admin","admins","owners"].includes(g.toLowerCase()))) {
      this.options.eventsDb.setSetting("studio_owner_sub", user.id);
      ownerSub = user.id;
    }
    if (ownerSub && user.id === ownerSub) {
      return "admin";
    }
    const adminGroupMatch = (user.groups ?? []).some((g) =>
      ["admin", "admins", "owners"].includes(g.toLowerCase())
    );
    if (adminGroupMatch) {
      consider("admin");
    }
    return bestRole;
  }

  isLiveAdmin(user: StudioUser): boolean {
    return this.resolveStudioRole(user, false) === "admin";
  }

  private hasMinimumRole(actual: StudioRole, required: StudioRole): boolean {
    const rank: Record<StudioRole, number> = { viewer: 1, editor: 2, admin: 3 };
    return rank[actual] >= rank[required];
  }

  private requiredRoleForApi(method: string, path: string): StudioRole {
    const m = method.toUpperCase();
    path=path.toLowerCase().replace(/\/+$/,"");
    // Admin-only routes (secrets, publishing, restore, CLI/terminal, settings, invites/roles, git sync, alerts, cleanup)
    if (
      /^\/onboarding\/?$/i.test(path) ||
      /^\/research(\/|$)/.test(path) || (path==="/insights" && m!=="GET" && m!=="HEAD") ||
      path.toLowerCase().startsWith("/migration/") ||
      path === "/settings" ||
      path === "/secrets" ||
      path === "/app-secrets" ||
      /^\/(publish|restore|data|mail|observability|self-heal|errors)(\/|$)/.test(path) ||
      (/^\/(skills|quality)(\/|$)/.test(path) && m !== "GET" && m !== "HEAD") ||
      path === "/export" ||
      path === "/terminals" ||
      path === "/alerts/test" ||
      path.startsWith("/cli/") ||
      path.startsWith("/ai-profile/") ||
      path.startsWith("/invites") ||
      path.startsWith("/roles") ||
      path.startsWith("/git-remote") ||
      (path.startsWith("/approvals/") && path.endsWith("/resolve")) ||
      (path.startsWith("/cron/") && m !== "GET")
    ) {
      return "admin";
    }
    if (m === "GET" || m === "HEAD") {
      return "viewer";
    }
    return "editor";
  }

  private listAppSecrets(): AppSecretSummary[] {
    return this.options.eventsDb.listAppSecretPolicies().map((p) => ({
      name: p.name,
      allowedHosts: p.allowedHosts,
      description: p.description,
      configured: Boolean(this.options.vault.getSecret(`APP_SECRET_${p.name}`)),
      updatedAt: p.updatedAt
    }));
  }

  private getOriginIsolationStatus(studioOriginUrl: string, liveOriginUrl: string): OriginIsolationStatus {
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

  broadcast(event: Record<string, unknown>): void {
    const data = JSON.stringify(event);
    for (const client of this.wsClients) {
      if (client.readyState === WebSocket.OPEN) {
        if (event.type === "cron_run" || event.type === "mail" || event.type === "error_event") {
          const user = this.wsUsers.get(client);
          if (!user || this.resolveStudioRole(user, false) !== "admin") continue;
        }
        client.send(data);
      }
    }
  }

  private disconnectRole(subject: string, kind: string) {
    for (const client of this.wsClients) {
      const user = this.wsUsers.get(client);
      if (!user) continue;
      const ids = kind === "group" ? user.groups ?? [] : [user.id, user.email, user.username];
      if (ids.some(id => id?.toLowerCase() === subject.trim().toLowerCase())) client.terminate();
    }
  }

  private readCurrentTheme(): ThemeTokens {
    try {
      const css = this.options.timeMachine.readRepoFile("static/css/theme.css");
      return parseThemeCss(css);
    } catch {
      return normalizeThemeTokens({});
    }
  }

  private async buildBootstrapPayload(user: StudioBootstrapPayload["user"]): Promise<StudioBootstrapPayload> {
    const rawCfg = this.options.getSiteConfig();
    const config: SiteConfig = {
      ...rawCfg,
      ownerAlerts: resolveOwnerAlertConfig(rawCfg),
      liveOriginUrl: this.options.getLiveOriginUrl(),
      studioOriginUrl: this.options.getStudioOriginUrl()
    };
    const role: StudioRole = user.role ?? "admin";
    const previewToken = await this.options.studioAuth.signPreviewToken({
      sub: user.id,
      mode: "preview",
      commitSha: config.publishedCommitSha
    });
    const health = await this.options.selfHeal.getHealthStatus();
    const budget = this.options.eventsDb.getBudgetSummary(config.dailyBudgetUsd);
    const theme = this.readCurrentTheme();
    const messages = this.options.eventsDb.listChatMessages(100);
    const cards = this.options.eventsDb.listActivityCards(120);
    const checkpoints = await this.options.timeMachine.listCheckpoints(
      50,
      config.publishedCommitSha,
      config.lastGoodCommitSha
    );
    const secrets = role === "admin"
      ? this.options.vault.listSecrets().filter((s) => !s.name.startsWith("APP_SECRET_") && s.name !== "GIT_REMOTE_TOKEN")
      : [];
    const appSecrets = role === "admin" ? this.listAppSecrets() : [];
    const pendingApprovals = this.options.eventsDb.listPendingApprovals(false);
    const originIsolation = this.getOriginIsolationStatus(config.studioOriginUrl, config.liveOriginUrl);
    const cliTools = listCliToolStatuses(this.options.toolsDir);

    const liveUrl = config.liveOriginUrl.replace(/\/+$/, "");
    const previewUrl = `${liveUrl}/?__aloha_preview_token=${encodeURIComponent(previewToken)}`;

    return {
      standalone: this.options.studioAuth.standalone,
      user: { ...user, role },
      kernboxEnabled: this.options.kernboxEnabled,
      config,
      health,
      budget,
      theme,
      messages,
      cards,
      errorEvents: role === "admin" ? this.options.eventsDb.listErrorEvents(100, true) : [],
      checkpoints,
      secrets,
      appSecrets,
      pendingApprovals,
      originIsolation,
      cliTools,
      previewUrl,
      previewToken,
      liveUrl
    };
  }

  private setupRoutes(): void {
    mountMcp(this.app, this.options);
    // 1. Cloudron / Docker healthcheck
    this.app.get("/health", async (_req, res) => {
      res.set("Cache-Control", "no-store");
      const launcherOk = await this.options.runtimeBackend.ping().catch(() => false);
      const sockets = await this.options.getOpenRestySocketsHealth();
      // A broken editor preview must not cause Cloudron to restart a healthy live site.
      const allOk = launcherOk && sockets.live;
      res.status(allOk ? 200 : 503).json({
        ok: allOk,
        studio: true,
        launcher: launcherOk,
        openrestyPreview: sockets.preview,
        openrestyLive: sockets.live,
        version: STUDIO_VERSION
      });
    });

    // A sibling Live domain must never be able to set the OIDC state cookie.
    const split = this.options.studioAuth.cloudron;
    const stateCookie = split ? "__Host-aloha_oidc_state" : "aloha_oidc_state";
    const statePath = split ? "/" : "/auth";
    // 2. Authentication routes (OIDC + Dev Fallback + Dual-Origin SSO Handoff)
    this.app.get("/auth/login", async (req, res) => {
      if (!this.options.studioAuth.isOidcConfigured()) {
        res.redirect("/");
        return;
      }
      try {
        const origin = this.options.getStudioOriginUrl();
        const safeReturnTo =
          typeof req.query.returnTo === "string" && req.query.returnTo.trim()
            ? sanitizeRelativePath(req.query.returnTo)
            : "/_studio";
        const { url, oidcStateCookie } = await this.options.studioAuth.createAuthorizationUrl({
          redirectUri: `${origin}/auth/callback`,
          returnTo: safeReturnTo
        });
        const isHttps = this.options.studioAuth.detectHttps(req);
        res.append(
          "Set-Cookie",
          `${stateCookie}=${encodeURIComponent(oidcStateCookie)}; Path=${statePath}; HttpOnly; SameSite=Lax; Max-Age=600${isHttps ? "; Secure" : ""}`
        );
        res.redirect(url);
      } catch (err) {
        res.status(500).type("text").send(err instanceof Error ? err.message : "OIDC init failed");
      }
    });

    this.app.get("/auth/callback", async (req, res) => {
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      const cookies = parseCookies(req.headers.cookie);
      const oidcStateCookie = cookies[stateCookie] ?? "";
      const isHttps = this.options.studioAuth.detectHttps(req);
      res.append(
        "Set-Cookie",
        `${stateCookie}=; Path=${statePath}; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? "; Secure" : ""}`
      );
      try {
        const result = await this.options.studioAuth.handleOidcCallback({
          code,
          state,
          oidcStateCookie,
          redirectUri: `${this.options.getStudioOriginUrl()}/auth/callback`
        });
        res.append(
          "Set-Cookie",
          this.options.studioAuth.buildSessionCookieHeader(result.sessionToken, { isHttps })
        );
        res.redirect(sanitizeRelativePath(result.returnTo));
      } catch (err) {
        res.status(401).type("text").send(err instanceof Error ? err.message : "OIDC authentication failed");
      }
    });

    this.app.get("/auth/live-handoff", async (req, res) => {
      const user = await this.options.studioAuth.authenticateCookieHeader(req.headers.cookie,this.options.studioAuth.detectHttps?.(req));
      if (!user) {
        if (this.options.studioAuth.isOidcConfigured()) {
          res.redirect(`/auth/login?returnTo=${encodeURIComponent(sanitizeRelativePath(req.originalUrl))}`);
        } else {
          res.redirect("/_studio/");
        }
        return;
      }

      const config = this.options.getSiteConfig();
      const isAdmin = this.isLiveAdmin(user);
      if (user.authMode === "invite" || (config.accessMode === "only_me" && !isAdmin) ||
          !["only_me", "cloudron_team"].includes(config.accessMode)) {
        res.status(403).type("html").send(
          `<!doctype html><html><body style="font-family:system-ui;padding:40px"><h2>Owner Access Only</h2><p>This site is restricted to the site owner.</p></body></html>`
        );
        return;
      }

      const accessMode = config.accessMode === "only_me" ? "only_me" : "cloudron_team";
      const handoffToken = split
        ? this.options.studioAuth.issueLiveHandoff(user, accessMode)
        : await this.options.studioAuth.signVisitorToken({
          accessMode,
          purpose: "live_handoff",
          version: LIVE_SSO_VERSION,
          ssoUser: {
            id: user.id,
            username: user.username,
            name: user.name,
            email: user.email,
            role: isAdmin ? "admin" : "member"
          }
        }, 60);
      const liveOrigin = this.options.getLiveOriginUrl().replace(/\/+$/, "");
      const safeReturnTo = sanitizeRelativePath(req.query.returnTo);
      res.redirect(
        `${liveOrigin}/__aloha_access/sso?token=${encodeURIComponent(handoffToken)}&returnTo=${encodeURIComponent(safeReturnTo)}`
      );
    });

    this.app.post("/auth/dev-login", async (req, res) => {
      if (req.headers.origin && !this.isTrustedStudioOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: "Cross-origin login blocked" });
        return;
      }
      try {
        const { user, sessionToken } = await this.options.studioAuth.loginWithDevAuth({
          username: typeof req.body?.username === "string" ? req.body.username : undefined,
          password: typeof req.body?.password === "string" ? req.body.password : undefined
        },getTrustedClientIp(req));
        const isHttps = this.options.studioAuth.detectHttps(req);
        res.append(
          "Set-Cookie",
          this.options.studioAuth.buildSessionCookieHeader(sessionToken, { isHttps })
        );
        res.json({ ok: true, user });
      } catch (err) {
        res.status(403).json({ error: err instanceof Error ? err.message : "Login failed" });
      }
    });

    this.app.post("/auth/logout", async (req, res) => {
      if (req.headers.origin && !this.isTrustedStudioOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: "Cross-origin logout blocked" });
        return;
      }
      const isHttps = this.options.studioAuth.detectHttps(req);
      res.append("Set-Cookie", this.options.studioAuth.buildClearSessionCookieHeader(isHttps));
      if(isHttps)res.append("Set-Cookie",this.options.studioAuth.buildClearSessionCookieHeader(false));
      if (split || this.options.studioAuth.standalone) {
        const user = await this.options.studioAuth.authenticateCookieHeader(req.headers.cookie, isHttps);
        if (user) {
          this.options.studioAuth.invalidateLiveSessions(user.id);
          for (const ws of this.wsClients) {
            if (this.wsUsers.get(ws)?.id === user.id) ws.terminate();
          }
        }
      }
      for (const name of ["aloha_live_sso", "aloha_preview_token"]) {
        res.append("Set-Cookie", `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? "; Secure" : ""}`);
      }
      res.json({ ok: true });
    });

    this.app.get("/auth/invite/:token", async (req, res) => {
      const token = String(req.params.token ?? "").trim();
      const redeemed = token
        ? this.options.eventsDb.redeemInvite(token, "studio")
        : { ok: false as const, reason: "Invalid invite link" };
      if (!redeemed.ok) {
        res.status(403).type("html").send(
          `<!doctype html><html><body style="font-family:system-ui;padding:40px;max-width:460px;margin:auto">` +
            `<h2>Studio Invite Invalid</h2><p>${redeemed.reason.replace(/[<>&"]/g, "")}</p>` +
            `</body></html>`
        );
        return;
      }
      const inv = redeemed.invite;
      const role: StudioRole = inv.role === "editor" ? "editor" : "viewer";
      const ttlSeconds = Math.max(
        300,
        Math.min(7 * 24 * 3600, Math.floor((new Date(inv.expiresAt).getTime() - Date.now()) / 1000))
      );
      const sessionToken = await this.options.studioAuth.signSessionToken(
        {
          id: `invite:${inv.id}`,
          username: `invite-${inv.id.slice(0, 6)}`,
          name: inv.label || `Invited ${role}`,
          authMode: "invite",
          role,
          inviteId: inv.id
        },
        ttlSeconds
      );
      const isHttps = this.options.studioAuth.detectHttps(req);
      res.append("Set-Cookie", this.options.studioAuth.buildSessionCookieHeader(sessionToken, { isHttps, maxAgeSeconds: ttlSeconds }));
      res.redirect("/_studio/");
    });

    // 3. Protect all /api/* endpoints behind authenticated, authorized Studio session + RBAC + CSRF guards
    this.app.use("/api", async (req, res, next) => {
      const user = await this.options.studioAuth.authenticateCookieHeader(req.headers.cookie,this.options.studioAuth.detectHttps?.(req));
      if (!user) {
        res.status(401).json({
          error: "Authentication required",
          oidcEnabled: this.options.studioAuth.isOidcConfigured(),
          standalone: this.options.studioAuth.standalone,
          devLoginEnabled: this.options.studioAuth.isDevAuthEnabled(),
          authMode: this.options.studioAuth.getAuthMode(),
          oidcLoginUrl: "/auth/login"
        });
        return;
      }
      const resolvedRole = this.resolveStudioRole(user, true);
      if (!resolvedRole) {
        res.status(403).json({ error: "Forbidden: Studio access is restricted to authorized owners/admins" });
        return;
      }

      const secFetchSite = String(req.headers["sec-fetch-site"] ?? "").toLowerCase();
      if (secFetchSite === "cross-site") {
        res.status(403).json({ error: "Forbidden: Cross-site API request blocked" });
        return;
      }

      const method = req.method.toUpperCase();
      if (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") {
        if (req.headers.origin && !this.isTrustedStudioOrigin(req.headers.origin, req)) {
          res.status(403).json({ error: "Forbidden: Cross-origin mutating request blocked" });
          return;
        }
        const hasStudioHeader = req.get("x-aloha-studio") === "1";
        const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
        if (!hasStudioHeader && !contentType.includes("application/json")) {
          res.status(403).json({ error: "CSRF check failed: JSON or X-Aloha-Studio header required" });
          return;
        }
      }

      const requiredRole = this.requiredRoleForApi(method, req.path);
      if (!this.hasMinimumRole(resolvedRole, requiredRole)) {
        res.status(403).json({
          error: `Forbidden: '${requiredRole}' role required for this action (current role: '${resolvedRole}')`
        });
        return;
      }

      (req as express.Request & { studioUser: StudioBootstrapPayload["user"] }).studioUser = {
        ...user,
        role: resolvedRole
      };
      next();
    });

    const getReqUser = (req: express.Request): StudioBootstrapPayload["user"] =>
      (req as express.Request & { studioUser: StudioBootstrapPayload["user"] }).studioUser;

    const editMode = (req: express.Request) => getReqUser(req).role === "admin"
      ? this.options.getSiteConfig().publishMode : "safe";
    // 4. Studio API endpoints
    this.app.get("/api/bootstrap", async (req, res) => {
      const payload = await this.buildBootstrapPayload(getReqUser(req));
      res.json(payload);
    });

    this.app.get("/api/guard/status", async (req,res) => {
      res.set("Cache-Control","no-store").json({
        health: await this.options.selfHeal.getHealthStatus(),
        cards: this.options.eventsDb.listActivityCards(120),
        errorEvents: getReqUser(req).role === "admin" ? this.options.eventsDb.listErrorEvents(100,true) : []
      });
    });

    const verifyAccount = async (id: unknown) => {
      if (id == null) return;
      if (!isAiAccount(id)) throw Error("Unsupported AI account");
      await requireAiAccount(id, this.options.toolsDir, this.options.timeMachine.options.appRepoDir, this.options.runtimeBackend);
    };

    const importZip = express.raw({type:"application/zip",limit:"32mb",inflate:false});
    this.app.post("/api/migration/source", importZip, async (req,res) => {
      res.set("Cache-Control","no-store");
      try {
        if (Buffer.isBuffer(req.body)) res.json(await inspectArchive(req.body));
        else if (typeof req.body?.url === "string") res.json(await inspectSite(req.body.url));
        else res.status(400).json({error:"Provide a site URL or ZIP file."});
      } catch (err) {
        res.status(400).json({error:err instanceof Error ? err.message.slice(0,250) : "Unable to read this site."});
      }
    });
    this.app.post("/api/migration/question", async (req,res) => {
      res.set("Cache-Control","no-store");
      try {
        res.json(await interviewQuestion(this.options,req.body));
      } catch {
        res.status(422).json({error:"AI interview unavailable. Check sign-in and budget, or continue with guided questions."});
      }
    });


    this.app.post("/api/onboarding", async (req, res) => {
      try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const cur = this.options.getSiteConfig();
        const siteName =
          typeof body.siteName === "string" && body.siteName.trim()
            ? body.siteName.trim().slice(0, 80)
            : cur.siteName;
        const starterId =
          typeof body.starterId === "string" && body.starterId.trim()
            ? body.starterId.trim()
            : cur.starterId || "blank";
        const accessMode =
          body.accessMode === "only_me" ||
          body.accessMode === "cloudron_team" ||
          body.accessMode === "password" ||
          body.accessMode === "public"
            ? body.accessMode
            : cur.accessMode;
        const publishMode = cur.publishMode;
        const mailEnabled = typeof body.mailEnabled === "boolean" ? body.mailEnabled : cur.mailEnabled;

        const nextAgentConfig: AgentConfig = {
          ...cur.agentConfig,
          ...(body.agentConfig && typeof body.agentConfig === "object"
            ? (body.agentConfig as Partial<AgentConfig>)
            : {})
        };

        await verifyAccount(nextAgentConfig.accountAdapter);
        if (!nextAgentConfig.accountAdapter && typeof body.secretName === "string" && typeof body.apiKey === "string" && body.apiKey.trim()) {
          this.options.vault.setSecret(body.secretName.trim(), body.apiKey.trim());
        }

        const nextConfig: SiteConfig = {
          ...cur,
          siteName,
          starterId,
          accessMode,
          publishMode,
          mailEnabled,
          onboarded: true,
          agentConfig: nextAgentConfig
        };

        const cp = await this.options.orchestrator.withWorkspaceLock(() =>
          this.options.timeMachine.initializeFromStarter({
            starterId,
            siteName,
            theme: this.readCurrentTheme(),
            safeMode: nextConfig.safeMode,
            publishMode: nextConfig.publishMode
          })
        );

        this.options.eventsDb.setSetting(initialBlankKey, starterId === "blank" ? cp.sha : null);
        nextConfig.publishedCommitSha = cp.sha;
        nextConfig.lastGoodCommitSha = cp.sha;
        this.options.saveSiteConfig(nextConfig);
        await this.options.onSyncRuntimeConfig();

        const idea = typeof body.idea === "string" ? body.idea.trim() : "";
        let runId: string | undefined;
        if (idea.length > 0) {
          const userMsg = this.options.eventsDb.addChatMessage({ role: "user", content: idea });
          this.broadcast({ type: "chat", message: userMsg });
          void this.options.orchestrator
            .enqueueRun({ prompt: idea, trigger: "user-prompt" })
            .then((outcome) => {
              const aMsg = this.options.eventsDb.addChatMessage({
                role: "assistant",
                content: outcome.summary,
                runId: outcome.runId,
                costUsd: outcome.costUsd,
                commitSha: outcome.checkpoint?.sha ?? null
              });
              this.broadcast({ type: "chat", message: aMsg });
            }).catch(()=>console.warn("Initial draft run interrupted"));
          runId = "queued";
        }

        const bootstrap = await this.buildBootstrapPayload(getReqUser(req));
        this.broadcast({ type: "config", config: bootstrap.config });
        this.broadcast({ type: "checkpoint", checkpoint: cp });
        this.broadcast({ type: "preview_reload" });
        res.json({ ok: true, runId, config: bootstrap.config, bootstrap });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get("/api/research", (_req,res)=>{res.json({engine:engine(),tasks:schedules(this.options.eventsDb)});});
    this.app.post("/api/research", (req,res)=>{
      try {res.json(saveSchedule(this.options.eventsDb,req.body));}
      catch(err){res.status(400).json({error:(err as Error).message});}
    });
    this.app.delete("/api/research/:id",(req,res)=>{
      cancelSchedule(this.options.eventsDb,req.params.id);
      res.json({ok:true});
    });
    this.app.get("/api/insights",(req,res)=>{
      res.setHeader("Cache-Control", "no-store");
      try {
        const report=req.query.example==="1" ? exampleInsights(req.query) : insights(this.options.eventsDb,Date.now(),req.query);
        res.json(getReqUser(req).role==="admin" ? report : {...report,exclusions:[]});
      }
      catch(err){ res.status(400).json({error:(err as Error).message}); }
    });
    this.app.put("/api/insights",(req,res)=>{
      try {configureInsights(this.options.eventsDb,req.body?.paths,req.body);this.options.refreshContext();res.json(insights(this.options.eventsDb));}
      catch(err){res.status(400).json({error:(err as Error).message});}
    });

    this.app.get(["/api/chat/:requestId", "/api/migration/build/:requestId"], (req, res) => {
      const migration = req.path.toLowerCase().startsWith("/api/migration/");
      if (!migration && getReqUser(req).role === "viewer") {
        res.status(403).json({ error: "Editor access required." });
        return;
      }
      res.set("Cache-Control", "no-store");
      const job = this.options.eventsDb.getAgentJobByRequestId((migration ? "migration:" : "chat:") + req.params.requestId);
      if (!job || job.trigger !== "user-prompt") {
        res.status(404).json({ error: "Unknown build request." });
        return;
      }
      res.json({ status: job.status, error: job.errorMessage, ...(job.status === "running" && {
        startedAt:job.startedAt, progress:this.options.orchestrator.getProgress?.(job.requestId ?? "")
      }) });
    });

    this.app.post("/api/migration/build", express.raw({type:"multipart/form-data",limit:"33mb",inflate:false}));
    this.app.post(["/api/chat", "/api/migration/build"], async (req, res) => {
      const migration = req.path.toLowerCase().startsWith("/api/migration/");
      const draftOnly = migration || getReqUser(req).role === "editor";
      try {
        let upload: Awaited<ReturnType<typeof readMigrationBuild>> | undefined;
        if (migration && Buffer.isBuffer(req.body)) {
          try {
            upload = await readMigrationBuild(req.body, req.get("content-type") || "", this.options.getSiteConfig().accessMode==="only_me");
          } catch {
            res.status(400).json({error: "Media could not be verified. Inspect the ZIP again and review your selection."});
            return;
          }
        }
        const body = (upload?.body ?? req.body ?? {}) as Record<string, unknown>;
        let research;
        const insightsAction=body.insights==="suggest"||body.insights==="edit"?body.insights:undefined;
        let insightRange;
        if(body.research||insightsAction){
          if(migration || getReqUser(req).role!=="admin"){res.status(403).json({error:"Administrator required."});return;}
          if((body.research&&insightsAction)||(Array.isArray(body.attachments)&&body.attachments.length)){
            res.status(400).json({error:"Use one task without file attachments."});return;
          }
          if (insightsAction && body.insightRange !== undefined) {
            try {
              const {from,to,page} = insights(this.options.eventsDb, Date.now(), body.insightRange as Partial<import("../shared/insights.js").InsightRange>);
              insightRange = {from,to,page};
            } catch { res.status(400).json({error:"Invalid insights period or path."});return; }
          }
          if(body.research){
            try{research=parseResearch(body.research);}catch(err){res.status(400).json({error:(err as Error).message});return;}
          }
        }
        const messageText = typeof body.message === "string" ? body.message.trim() : "";
        if (!messageText) {
          res.status(400).json({ error: "Message is required" });
          return;
        }
        const selectedElement =
          body.selectedElement && typeof body.selectedElement === "object"
            ? (body.selectedElement as StudioBootstrapPayload["messages"][0]["selectedElement"])
            : null;

        const deferred = req.get("Prefer") === "respond-async";
        const rawId = typeof body.requestId === "string" ? body.requestId.trim() : "";
        if (deferred && !/^[a-zA-Z0-9_-]{1,100}$/.test(rawId)) {
          res.status(400).json({ error: "A valid build request ID is required." });
          return;
        }
        const requestId = rawId.slice(0, 120) || undefined;
        const jobId = deferred ? (migration ? "migration:" : "chat:") + rawId : requestId;
        if (deferred && jobId && this.options.eventsDb.getAgentJobByRequestId(jobId)) {
          res.status(202).json({ requestId });
          return;
        }

        if (!migration && draftOnly) {
          const cfg = this.options.getSiteConfig();
          if (cfg.publishMode !== "safe" && !cfg.liveHeld) {
            res.status(409).json({ error: "Ask the owner to enable Safe Preview before editing." });
            return;
          }
        }
        if (!deferred && requestId && /^(chat|migration):/.test(requestId)) {
          res.status(400).json({ error: "Reserved request ID." });
          return;
        }
        let attachments: ReturnType<typeof parseFiles> = [];
        try {
          if (!migration && body.attachments !== undefined) {
            const ai = this.options.getSiteConfig().agentConfig;
            attachments = parseFiles(body.attachments, ai.accountAdapter || ai.adapter);
          }
        } catch (err) {
          res.status(400).json({error:(err as Error).message});
          return;
        }
        if ((attachments.length || upload) && this.options.orchestrator.isBusy()) {
          res.status(409).json({error:"Wait for the current task to finish before sending files."});
          return;
        }
        // Only include recent turns explicitly referenced by this conversation.
        const ids = !migration && Array.isArray(body.contextIds) ? body.contextIds.slice(-4) : [];
        const context = ids.length ? this.options.eventsDb.listChatMessages(4)
          .filter(m => ids.includes(m.id) && m.role !== "system" && m.content.length <= 3000)
          .map(m => ({ role: m.role, text: m.content.slice(0, 1200), element: m.selectedElement?.label })) : [];

        const userMessage = this.options.eventsDb.addChatMessage({
          // The browser can resume its own thread even if navigation loses the POST reply.
          ...(deferred && !migration ? {id:jobId} : {}),
          role: "user",
          content: messageText + (attachments.length ? "\n\n📎 " + attachments.map(f=>f.name).join(", ") : ""),
          selectedElement
        });
        this.broadcast({ type: "chat", message: userMessage });

        const autoName = migration && body.nameProject === true && getReqUser(req).role === "admin" &&
          defaultProjectName(this.options.getSiteConfig().siteName);
        const pending = this.options.orchestrator.enqueueRun({
          draftOnly,research,insights:insightsAction,insightRange,
          prompt: messageText,
          attachments,
          migration, migrationMedia: upload?.files, migrationChecks: upload?.checks,
          conversation: context,
          trigger: "user-prompt",
          requestId: jobId,
          selectedElement
        });

        // enqueueRun persists the job synchronously, before waiting for the workspace lock.
        if (deferred) res.status(202).json({ requestId, userMessage });
        const outcome = await pending;
        if (autoName && outcome.ok && outcome.checkpoint && !outcome.checkpoint.isPublished) {
          try {
            const tm = this.options.timeMachine;
            if (await tm.isCleanCheckpoint(outcome.checkpoint.sha)) {
              const siteName = migrationBrand(tm.readRepoFile("views/layout.etlua"));
              const current = this.options.getSiteConfig();
              if (siteName && !defaultProjectName(siteName) && defaultProjectName(current.siteName)) {
                const config = { ...current, siteName };
                this.options.saveSiteConfig(config);
                this.broadcast({ type: "config", config });
              }
            }
          } catch {
            // Naming is optional. A missing layout must not invalidate a saved migration.
          }
        }
        const assistantMessage = this.options.eventsDb.addChatMessage({
          role: "assistant",
          content: outcome.summary,
          runId: outcome.runId,
          costUsd: outcome.costUsd,
          commitSha: outcome.checkpoint?.sha ?? null
        });
        this.broadcast({ type: "chat", message: assistantMessage });

        if (res.headersSent) return;

        const config = {
          ...this.options.getSiteConfig(),
          liveOriginUrl: this.options.getLiveOriginUrl(),
          studioOriginUrl: this.options.getStudioOriginUrl()
        };
        const health = await this.options.selfHeal.getHealthStatus();
        const budget = this.options.eventsDb.getBudgetSummary(config.dailyBudgetUsd);

        res.status(outcome.ok ? 200 : 422).json({
          ok: outcome.ok,
          runId: outcome.runId,
          userMessage,
          assistantMessage,
          checkpoint: outcome.checkpoint,
          health,
          budget,
          config,
          ...(outcome.errorMessage ? { error: outcome.errorMessage } : {})
        });
      } catch (err) {
        if (res.headersSent) return; // The job records its own failure.
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/appearance", async (req, res) => {
      try {
        const raw = (req.body?.tokens ?? req.body ?? {}) as Partial<ThemeTokens>;
        const theme = normalizeThemeTokens(raw);
        const css = renderThemeCss(theme);
        const config = this.options.getSiteConfig();

        const checkpoint = await this.options.orchestrator.withWorkspaceLock(() =>
          this.options.timeMachine.writeRepoFileChecked({
            relPath: "static/css/theme.css",
            content: css,
            safeMode: config.safeMode,
            publishMode: editMode(req),
            trigger: "appearance",
            subject: `style: Apply "${theme.preset}" appearance (${theme.accent})`
          })
        );

        Object.assign(config, this.options.getSiteConfig());

        const card = this.options.eventsDb.addActivityCard({
          runId: checkpoint.shortSha,
          kind: "checkpoint",
          title: `Updated appearance (${theme.preset})`,
          detail: `Saved to static/css/theme.css without an LLM call`
        });
        this.broadcast({ type: "card", card });
        this.broadcast({ type: "theme", theme });
        this.broadcast({ type: "checkpoint", checkpoint });
        this.broadcast({ type: "preview_reload" });
        const health = await this.options.selfHeal.getHealthStatus();
        this.broadcast({ type: "health", health });

        res.json({ ok: true, theme, checkpoint, config });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/errors/resolve", async (_req, res) => {
      try {
        const health = await this.options.selfHeal.resolveAllErrors();
        res.json({ ok: true, health });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    const quality = this.options.quality;
    this.app.use("/api/quality", (_req,res,next) => { res.set("Cache-Control","no-store"); next(); });
    this.app.get("/api/quality", (_req,res) => {
      res.json({...quality.state(), mcpRepair:Boolean(this.options.eventsDb.getSetting("quality.mcpRepair"))});
    });
    this.app.get("/api/quality/status", async (_req, res) => {
      const tm = this.options.timeMachine;
      if (tm.isChecking || this.options.orchestrator.getActiveRunId()) return res.json({ phase: "running" });
      const report = quality.latest();
      if (!report) return res.json({ phase: "idle" });
      const date = report.date;
      if (report.tree !== "draft" && !await tm.matchesReport(report.tree)) {
        return res.json({ phase: "stale", date });
      }
      return res.json({
        phase: report.passed ? "passed" : "failed", date,
        detail: report.passed ? undefined : report.summary.slice(0, 220),
        repairable: !report.passed && report.repairable && quality.preferences().repairLimit > 0
      });
    });
    this.app.get("/api/quality/report", (_req,res) => { res.json(quality.latest()); });
    this.app.delete("/api/quality/notebook/:key", (req,res) => {
      try {
        const notebook = quality.editNote(req.params.key, null, req.body?.revision);
        this.options.refreshContext();
        res.json({notebook});
      } catch { res.status(409).json({error:"Note changed. Refresh project memory."}); }
    });
    this.app.post("/api/quality", (req,res) => {
      try {
        if (this.options.orchestrator.isBusy()) throw Error("Wait for the current check or edit to finish.");
        quality.save(req.body);
        this.options.refreshContext();
        res.json(quality.state());
      } catch(e) { res.status(400).json({error:e instanceof Error ? e.message : "Invalid settings"}); }
    });
    this.app.post("/api/quality/mcp", (req,res) => {
      if (typeof req.body?.enable !== "boolean") return void res.sendStatus(400);
      const token=quality.rotate(req.body.enable);
      this.options.eventsDb.setSetting("quality.mcpRepair", Boolean(token) && req.body.allowRepair===true);
      res.json({token});
    });

    this.app.post("/api/tests/run", async (req, res) => {
      try {
        const summary = await this.options.orchestrator.testDraft(req.body?.repair === true, false, req.body?.expectedReport, getReqUser(req).role !== "admin");
        res.json({ ok: true, summary });
      } catch (err) {
        res.status(422).json({ error: err instanceof Error ? err.message : "Release checks failed" });
      }
    });

    this.app.post("/api/publish/plan", async (req,res) => {
      res.set("Cache-Control","no-store");
      const {sha} = req.body ?? {};
      try {
        const plan=this.options.publishPlan;
        if (!plan || (sha !== undefined && (typeof sha !== "string" || !/^[a-f0-9]{7,40}$/i.test(sha)))) throw Error("Invalid checkpoint");
        res.json(await this.options.orchestrator.withWorkspaceLock(()=>plan(sha)));
      } catch (err) {
        res.status(409).json({error:err instanceof Error ? err.message : "Database rehearsal failed."});
      }
    });

    type Progress = (phase: string) => void;
    const publish = async (input: { sha?: string; hold?: boolean; expectedLiveSha?: string; migration?: unknown }, progress: Progress) => {
      const { sha, hold, expectedLiveSha, migration } = input;
      if (sha !== undefined && (typeof sha !== "string" || !/^[a-f0-9]{7,40}$/i.test(sha))) {
        throw Error("Invalid checkpoint");
      }
      if (hold !== undefined && (typeof hold !== "boolean" || !sha || !expectedLiveSha)) {
        throw Error("Choose a checkpoint and confirm the current live version.");
      }
      const publishedSha = await this.options.orchestrator.withWorkspaceLock(async () => {
        const cfg = this.options.getSiteConfig();
        if (expectedLiveSha !== undefined && expectedLiveSha !== cfg.publishedCommitSha) {
          throw Error("Live version changed. Refresh History before continuing.");
        }
        if (hold !== undefined && sha === cfg.publishedCommitSha) {
          this.options.saveSiteConfig({ ...cfg, liveHeld: hold });
          return cfg.publishedCommitSha!;
        }
        if (hold === false || (cfg.liveHeld && !hold)) throw Error("Live version held. Choose a version in History.");
        progress("Checking the selected version");
        const selected = await this.options.timeMachine.publishCommit(sha, cfg.safeMode, hold, migration, progress);
        this.options.eventsDb.resetTrippedCircuits();
        return selected;
      });
      const config = this.options.getSiteConfig();

      progress("Refreshing release history");
      const card = this.options.eventsDb.addActivityCard({
        runId: publishedSha.slice(0, 7),
        kind: "checkpoint",
        title: `Live version ${publishedSha.slice(0, 7)}${config.liveHeld ? " held" : ""}`,
        detail: config.liveHeld ? "New edits stay in preview." : "Automatic publication follows the configured mode."
      });
      const health = await this.options.selfHeal.getHealthStatus();
      const checkpoints = await this.options.timeMachine.listCheckpoints(
        50,
        config.publishedCommitSha,
        config.lastGoodCommitSha
      );
      this.broadcast({ type: "card", card });
      this.broadcast({ type: "config", config });
      this.broadcast({ type: "health", health });
      return { ok: true, publishedCommitSha: publishedSha, config, health, checkpoints };
    };

    const restore = async (input: { sha?: string; mode?: string }, progress: Progress) => {
      const { sha, mode = "code_only" } = input;
      if (typeof sha !== "string" || !/^[a-f0-9]{7,40}$/i.test(sha)) throw Error("Invalid checkpoint");
      if (mode !== "code_and_data" && mode !== "code_only") throw Error("Invalid restore mode");
      const cp = await this.options.orchestrator.withWorkspaceLock(async () => {
        const config = this.options.getSiteConfig();
        if (mode === "code_and_data" && (config.publishMode !== "turbo" || config.liveHeld)) {
          throw Error("Full restore requires Turbo mode and a released live version. Restore code only to keep a draft.");
        }
        let stopped = false;
        try {
          progress("Checking the restored version");
          return await this.options.timeMachine.restoreCheckpoint({
            sha, mode, safeMode: config.safeMode, publishMode: config.publishMode,
            forcePublish: config.publishMode === "turbo",
            beforeDatabaseSwap: async () => {
              progress("Restoring live data and uploads");
              stopped = true;
              await this.options.runtimeBackend.stopService("openresty-live");
              await this.options.runtimeBackend.stopService("openresty-next");
            }
          });
        } finally {
          if (stopped) {
            progress("Restarting live services");
            await this.options.onSyncRuntimeConfig();
          }
        }
      });
      progress("Refreshing release history");
      const config = this.options.getSiteConfig();
      const theme = this.readCurrentTheme();
      const health = await this.options.selfHeal.getHealthStatus();
      const checkpoints = await this.options.timeMachine.listCheckpoints(50, config.publishedCommitSha, config.lastGoodCommitSha);
      this.broadcast({ type: "theme", theme });
      this.broadcast({ type: "config", config });
      this.broadcast({ type: "health", health });
      this.broadcast({ type: "checkpoint", checkpoint: cp });
      this.broadcast({ type: "preview_reload" });
      return { ok: true, sha: cp.sha, mode, config, health, theme, checkpoints };
    };

    // A proxy timeout must never cause a second release. Both operations share
    // one queue. Keep only final responses, never the request or selected rows.
    type Job = {
      owner: string; action: string; phase: string; expiry?: NodeJS.Timeout;
      result?: Awaited<ReturnType<typeof publish | typeof restore>> | { error: string };
    };
    const releases = new Map<string, Job>();
    let running: Promise<void> | undefined;
    this.closeReleases = async () => {
      await running;
      for (const job of releases.values()) clearTimeout(job.expiry);
      releases.clear();
    };
    const owner = (req: express.Request) => {
      const user = getReqUser(req);
      return user.authMode + ":" + user.id;
    };
    const failure = (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) });
    for (const [action, run] of Object.entries({ publish, restore })) {
      const field = action + "Id";
      this.app.post("/api/" + action, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const deferred = req.get("Prefer") === "respond-async";
        const key = (deferred ? req.get("X-Aloha-" + action + "-Id") : undefined) ?? crypto.randomBytes(16).toString("hex");
        if (!/^[a-f0-9]{32}$/.test(key)) {
          res.status(400).json({ error: "Invalid request ID." });
          return;
        }
        if (releases.has(key) || running) {
          res.status(409).json({ error: "A release was already submitted. Check History before trying again." });
          return;
        }
        if (releases.size >= 8) {
          const oldest = releases.keys().next().value!;
          clearTimeout(releases.get(oldest)?.expiry);
          releases.delete(oldest);
        }
        const job: Job = { owner: owner(req), action, phase: "Waiting for the workspace" };
        releases.set(key, job);
        running = run(req.body ?? {}, phase => { job.phase = phase; }).catch(failure).then(result => {
          job.result = result;
          if (deferred) job.expiry = setTimeout(() => releases.delete(key), 5 * 60_000).unref();
          else releases.delete(key);
          running = undefined;
        });
        if (deferred) {
          res.status(202).set("Preference-Applied", "respond-async").json({ [field]: key });
          return;
        }
        await running;
        res.status("error" in job.result! ? 400 : 200).json(job.result);
      });

      this.app.get("/api/" + action + "/status/:id", (req, res) => {
        res.set("Cache-Control", "no-store");
        const id = String(req.params.id);
        const job = releases.get(id);
        if (!job || job.owner !== owner(req) || job.action !== action) {
          res.status(404).json({ error: "Status unavailable. Check History before trying again." });
          return;
        }
        if (!job.result) res.status(202).json({ [field]: id, phase: job.phase });
        else res.status("error" in job.result ? 400 : 200).json(job.result);
      });
    }

    // 5. Data & Users Inspector
    this.app.get("/api/data/review", (_req,res) => {
      if (this.options.livePostgresUrl) return res.json([]);
      try { res.json(this.options.dataReview.review()); }
      catch { res.status(409).json({error:"Review unavailable. Check the workspace and SQLite schema."}); }
    });
    this.app.post("/api/data/cleanup",async (req,res) => {
      if (this.options.livePostgresUrl) return res.status(409).json({ error: "Quick cleanup is only available for SQLite." });
      const {name,revision,confirm} = req.body ?? {};
      try {
        if (typeof name !== "string") throw Error("Choose a table");
        if (revision === undefined) return res.json(this.options.dataReview.preview(name));
        const result = await this.options.orchestrator.withWorkspaceLock(() =>
          this.options.dataReview.remove(name,revision,confirm));
        this.options.reviewData();
        const card = this.options.eventsDb.addActivityCard({runId:"cleanup",kind:"status",title:"Owner removed table " + name,
          detail:result.rows + " rows, " + result.snapshot});
        this.broadcast({type:"card",card});
        res.json(result);
      } catch (err) { res.status(409).json({error:err instanceof Error ? err.message : "Review the data again."}); }
    });
    this.app.post("/api/migration/tables", async (req,res)=>{
      res.set("Cache-Control","no-store");
      const file=this.options.previewDbPath;
      if(!file || this.options.orchestrator.isBusy()) {
        res.status(409).json({error:"Open the preview and wait for edits to finish."});
        return;
      }
      try {
        const report=await this.options.orchestrator.withWorkspaceLock(async()=>{
          return transferPreview(file,req.body?.data,req.body?.apply===true);
        });
        res.json({report});
      } catch(err) {res.status(400).json({error:err instanceof Error ? err.message:"Check table export."});}
    });
    this.closeInspector = tableRoutes(this.app, this.options);

    // 6. Cloudron Mail Inspector & Testing
    this.app.get("/api/mail", (_req, res) => {
      const config = this.options.getSiteConfig();
      res.json({
        logs: this.options.eventsDb.listMailLogs(100),
        mailEnabled: config.mailEnabled,
        mailFrom: config.mailFrom,
        mailTo: config.mailTo
      });
    });

    this.app.post("/api/mail/test", async (req, res) => {
      try {
        const config = this.options.getSiteConfig();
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
        const sendRes = await this.options.mailService.sendMail({ to, subject, text });
        const logs = this.options.eventsDb.listMailLogs(100);
        res.status(sendRes.ok ? 200 : 502).json({ ok: sendRes.ok, log: logs[0], logs });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/mail/simulate-inbound", async (req, res) => {
      try {
        const config = this.options.getSiteConfig();
        const from = typeof req.body?.from === "string" ? req.body.from.trim() : "";
        const subject = typeof req.body?.subject === "string" ? req.body.subject.trim() : "";
        const text = typeof req.body?.text === "string" ? req.body.text : "";
        const to = typeof req.body?.to === "string" && req.body.to.trim() ? req.body.to.trim() : config.mailTo;
        if (!from || !subject) {
          res.status(400).json({ error: "from and subject are required" });
          return;
        }
        const dispatch = await this.options.previewMail.dispatchInboundWebhook(
          this.options.previewSocketPath,
          { from, to, subject, text }
        );
        const logs = this.options.eventsDb.listMailLogs(100);
        this.broadcast({ type: "preview_reload" });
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

    // 7. Share, Settings, Vault, AI Profile, CLI Installer
    this.app.post("/api/settings", async (req, res) => {
      try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const cur = this.options.getSiteConfig();
        const prevSafeMode = cur.safeMode;

        const curAlerts = resolveOwnerAlertConfig(cur);
        const rawAlerts = body.ownerAlerts && typeof body.ownerAlerts === "object" ? (body.ownerAlerts as Partial<OwnerAlertConfig>) : null;
        const nextAlerts: OwnerAlertConfig = rawAlerts
          ? {
              enabled: typeof rawAlerts.enabled === "boolean" ? rawAlerts.enabled : curAlerts.enabled,
              email: typeof rawAlerts.email === "string" ? rawAlerts.email.trim().slice(0, 160) : curAlerts.email,
              onRollback: typeof rawAlerts.onRollback === "boolean" ? rawAlerts.onRollback : curAlerts.onRollback,
              onBudgetCap: typeof rawAlerts.onBudgetCap === "boolean" ? rawAlerts.onBudgetCap : curAlerts.onBudgetCap,
              onCronFailure: typeof rawAlerts.onCronFailure === "boolean" ? rawAlerts.onCronFailure : curAlerts.onCronFailure,
              onMailHookFailure: typeof rawAlerts.onMailHookFailure === "boolean" ? rawAlerts.onMailHookFailure : curAlerts.onMailHookFailure
            }
          : curAlerts;

        const nextConfig: SiteConfig = {
          ...cur,
          ...(typeof body.siteName === "string" && body.siteName.trim()
            ? { siteName: body.siteName.trim().slice(0, 80) }
            : {}),
          ...(body.accessMode === "only_me" ||
          body.accessMode === "cloudron_team" ||
          body.accessMode === "password" ||
          body.accessMode === "invite" ||
          body.accessMode === "public"
            ? { accessMode: body.accessMode }
            : {}),
          ...(body.publishMode === "safe" || body.publishMode === "turbo"
            ? { publishMode: body.publishMode }
            : {}),
          ...(typeof body.safeMode === "boolean" ? { safeMode: body.safeMode } : {}),
          ...(typeof body.dailyBudgetUsd === "number" && body.dailyBudgetUsd >= 0
            ? { dailyBudgetUsd: Math.round(body.dailyBudgetUsd * 100) / 100 }
            : {}),
          ...(typeof body.mailEnabled === "boolean" ? { mailEnabled: body.mailEnabled } : {}),
          ...(typeof body.mailFrom === "string" ? { mailFrom: body.mailFrom.trim() } : {}),
          ...(typeof body.mailTo === "string" ? { mailTo: body.mailTo.trim() } : {}),
          ...(Array.isArray(body.allowedInternalHosts)
            ? {
                allowedInternalHosts: body.allowedInternalHosts
                  .filter((x): x is string => typeof x === "string")
                  .map((s) => s.trim())
                  .filter(Boolean)
              }
            : {}),
          ownerAlerts: nextAlerts,
          agentConfig: {
            ...cur.agentConfig,
            ...(body.agentConfig && typeof body.agentConfig === "object"
              ? (body.agentConfig as Partial<AgentConfig>)
              : {})
          }
        };

        if (nextConfig.agentConfig.accountAdapter !== cur.agentConfig.accountAdapter) {
          await verifyAccount(nextConfig.agentConfig.accountAdapter);
        }
        if (nextConfig.safeMode && nextConfig.agentConfig.customCommand?.trim()) {
          res.status(400).json({ error: "Custom CLI commands cannot be enabled while Safe Mode is active." });
          return;
        }

        if (typeof body.sitePassword === "string" && body.sitePassword.trim().length > 0) {
          this.options.vault.setSecret("SITE_VISITOR_PASSWORD_HASH", await hashScryptPassword(body.sitePassword));
        }

        // An OAuth status check can overlap a live switch. Preserve publication state.
        const latest = this.options.getSiteConfig();
        nextConfig.liveHeld = latest.liveHeld;
        nextConfig.publishedCommitSha = latest.publishedCommitSha;
        nextConfig.lastGoodCommitSha = latest.lastGoodCommitSha;
        this.options.saveSiteConfig(nextConfig);
        if (prevSafeMode !== nextConfig.safeMode || nextConfig.publishMode === "turbo") {
          await this.options.onSyncRuntimeConfig();
        }
        const health = await this.options.selfHeal.getHealthStatus();
        const budget = this.options.eventsDb.getBudgetSummary(nextConfig.dailyBudgetUsd);
        this.broadcast({ type: "config", config: nextConfig });
        this.broadcast({ type: "budget", budget });
        res.json({ ok: true, config: nextConfig, health, budget });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/secrets", (req, res) => {
      try {
        const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
        const value = typeof req.body?.value === "string" ? req.body.value : "";
        if (!name || !value) {
          res.status(400).json({ error: "Secret name and value are required" });
          return;
        }
        this.options.vault.setSecret(name, value);
        res.json({
          ok: true,
          secrets: this.options.vault
            .listSecrets()
            .filter((s) => !s.name.startsWith("APP_SECRET_") && s.name !== "GIT_REMOTE_TOKEN")
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.delete("/api/secrets", (req, res) => {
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
        this.options.vault.deleteSecret(name);
        res.json({
          ok: true,
          secrets: this.options.vault
            .listSecrets()
            .filter((s) => !s.name.startsWith("APP_SECRET_") && s.name !== "GIT_REMOTE_TOKEN")
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/ai-profile/export", async (req, res) => {
      try {
        const passphrase = typeof req.body?.passphrase === "string" ? req.body.passphrase : "";
        const includeSecrets = req.body?.includeSecrets !== false;
        const config = this.options.getSiteConfig();
        const secrets = includeSecrets ? this.options.vault.getAllSecretsMap() : {};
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

    this.app.post("/api/ai-profile/import", async (req, res) => {
      try {
        const passphrase = typeof req.body?.passphrase === "string" ? req.body.passphrase : "";
        const bundle = typeof req.body?.encryptedProfile === "string" ? req.body.encryptedProfile : "";
        const payload = await importEncryptedAiProfile(passphrase, bundle);
        const cur = this.options.getSiteConfig();
        const { customCommand: _ignoredCustom, ...safeImportedAgent } = payload.agentConfig;
        const nextConfig: SiteConfig = {
          ...cur,
          dailyBudgetUsd: payload.dailyBudgetUsd,
          allowedInternalHosts: payload.allowedInternalHosts,
          agentConfig: { ...cur.agentConfig, ...safeImportedAgent }
        };
        this.options.saveSiteConfig(nextConfig);

        let importedSecretsCount = 0;
        for (const [k, v] of Object.entries(payload.secrets)) {
          this.options.vault.setSecret(k, v);
          importedSecretsCount++;
        }

        this.broadcast({ type: "config", config: nextConfig });
        res.json({
          ok: true,
          config: nextConfig,
          secrets: this.options.vault
            .listSecrets()
            .filter((s) => !s.name.startsWith("APP_SECRET_") && s.name !== "GIT_REMOTE_TOKEN"),
          importedSecretsCount
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/cli/account/status", async (req, res) => {
      const id = req.body?.id;
      if (!isAiAccount(id)) {
        res.status(400).json({ error: "Unsupported AI account" });
        return;
      }
      try {
        const status = await accountStatus(id, this.options.toolsDir, this.options.timeMachine.options.appRepoDir, this.options.runtimeBackend);
        res.json(status);
      } catch {
        res.status(503).json({ error: "Cannot check CLI login. Verify the CLI installation." });
      }
    });

    this.app.post("/api/cli/account/logout", async (req, res) => {
      const id = req.body?.id;
      if (!isAiAccount(id)) {
        res.status(400).json({ error: "Unsupported AI account" });
        return;
      }
      try {
        const command = resolveCliBinary(id, this.options.toolsDir).path;
        if (!command) throw Error("CLI missing");
        const result = await this.options.runtimeBackend.runShortTask({
          command, args: id === "claude-code" ? ["auth", "logout"] : ["logout"],
          cwd: this.options.timeMachine.options.appRepoDir, env: { NO_COLOR: "1" }, timeoutMs: 15000
        });
        if (result.exitCode !== 0 || result.timedOut) throw Error("Logout failed");
        // Keep the account selected. A later run requires login instead of switching to API billing.
        res.json({ ok: true });
      } catch {
        res.status(503).json({ error: "Could not sign out. Check the CLI session." });
      }
    });

    this.app.post("/api/cli/manage", async (req, res) => {
      try {
        const { id, action, value } = req.body ?? {};
        if (action === "list") await this.cliManager.inspect();
        else await this.cliManager.act(id, action, value);
        res.json({ tools: this.cliManager.list() });
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : "CLI operation failed." });
      }
    });

    this.app.post("/api/cli/install", async (req, res) => {
      try {
        const toolId = String(req.body?.toolId ?? req.body?.id ?? "");
        if (
          toolId !== "antigravity" &&
          toolId !== "opencode" &&
          toolId !== "claude-code" &&
          toolId !== "codex" &&
          toolId !== "gemini"
        ) {
          res.status(400).json({ error: `Unsupported CLI installer target: ${toolId}` });
          return;
        }
        await this.cliManager.act(toolId, "install");
        const cliTools = listCliToolStatuses(this.options.toolsDir);
        const tool = cliTools.find(t => t.id === toolId)!;
        res.json({ ok: true, tool, cliTools, message: `Installed ${tool.name} into studio tools.` });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get("/api/cli/agy/status", async (_req, res) => {
      try {
        const status = await checkAgyAuthStatus(
          this.options.toolsDir,
          this.options.timeMachine.options.appRepoDir,
          this.options.runtimeBackend
        );
        res.json(status);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/cli/agy/login/start", async (_req, res) => {
      try {
        const resolved = resolveCliBinary("antigravity", this.options.toolsDir);
        if (!resolved.path) {
          res.status(400).json({ error: "Antigravity CLI (agy) is not installed yet. Click Install agy first." });
          return;
        }
        // Clean up any stale login sessions
        for (const [sid, existing] of this.agyLoginSessions) {
          if (existing.done || Date.now() - existing.createdAt > 10 * 60_000) {
            existing.handle.close();
            this.agyLoginSessions.delete(sid);
          }
        }
        const sessionId = crypto.randomBytes(12).toString("hex");
        const session: AgyLoginSession = {
          handle: { write() {}, resize() {}, close() {} },
          output: "",
          url: null,
          done: false,
          exitCode: null,
          createdAt: Date.now()
        };
        const handle = await this.options.runtimeBackend.openTerminal(
          {
            command: resolved.path,
            args: ["login", "--no-browser"],
            cwd: this.options.timeMachine.options.appRepoDir,
            env: {
              PATH: `${this.options.toolsDir}/bin:/usr/local/node-24/bin:/usr/local/bin:/usr/bin:/bin`,
              NO_COLOR: "1"
            },
            cols: 120,
            rows: 30
          },
          {
            onData: (chunk) => {
              if (session.output.length < 32_000) {
                session.output += chunk;
              }
              if (!session.url) {
                const found = extractOAuthUrl(session.output);
                if (found) session.url = found;
              }
            },
            onExit: (code) => {
              session.done = true;
              session.exitCode = code;
            },
            onError: (err) => {
              session.output += `\n[error] ${err.message}\n`;
              session.done = true;
              session.exitCode = 1;
            }
          }
        );
        session.handle = handle;
        this.agyLoginSessions.set(sessionId, session);
        setTimeout(()=>{
          if(this.agyLoginSessions.get(sessionId)!==session)return;
          this.agyLoginSessions.delete(sessionId);
          session.handle.close();
        },600000).unref();

        // Wait briefly (up to 3.5s) for agy login --no-browser to print the authorization URL
        const deadline = Date.now() + 3500;
        while (Date.now() < deadline && !session.url && !session.done) {
          await new Promise((r) => setTimeout(r, 120));
        }

        res.json({
          ok: true,
          sessionId,
          url: session.url,
          output: stripAnsi(session.output),
          done: session.done,
          exitCode: session.exitCode
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get("/api/cli/agy/login/poll", async (req, res) => {
      const sessionId = typeof req.query.sessionId === "string" ? req.query.sessionId : "";
      const session = this.agyLoginSessions.get(sessionId);
      if (!session) {
        res.status(404).json({ error: "Login session not found or expired." });
        return;
      }
      let authenticated = false;
      if (session.done && session.exitCode === 0) {
        const status = await checkAgyAuthStatus(
          this.options.toolsDir,
          this.options.timeMachine.options.appRepoDir,
          this.options.runtimeBackend
        ).catch(() => ({ authenticated: false }));
        authenticated = status.authenticated;
      }
      res.json({
        ok: true,
        sessionId,
        url: session.url,
        output: stripAnsi(session.output),
        done: session.done,
        exitCode: session.exitCode,
        authenticated
      });
    });

    this.app.post("/api/cli/agy/login/code", async (req, res) => {
      try {
        const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId : "";
        const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
        if (!sessionId || !code) {
          res.status(400).json({ error: "sessionId and authorization code are required." });
          return;
        }
        const session = this.agyLoginSessions.get(sessionId);
        if (!session) {
          res.status(404).json({ error: "Login session not found or expired. Please start sign-in again." });
          return;
        }
        session.handle.write(code + "\r");
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline && !session.done) {
          await new Promise((r) => setTimeout(r, 150));
        }
        const status = await checkAgyAuthStatus(
          this.options.toolsDir,
          this.options.timeMachine.options.appRepoDir,
          this.options.runtimeBackend
        );
        if (session.done) {
          this.agyLoginSessions.delete(sessionId);
        }
        res.json({
          ok: status.authenticated,
          authenticated: status.authenticated,
          done: session.done,
          exitCode: session.exitCode,
          output: stripAnsi(session.output),
          detail: status.detail
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/cli/agy/logout", async (_req, res) => {
      try {
        const result = await logoutAgy(
          this.options.toolsDir,
          this.options.timeMachine.options.appRepoDir,
          this.options.runtimeBackend
        );
        res.json({ ok: result.ok, output: result.output });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    // 8. Expert Mode Files, Diffs, Self-Heal Drill & Standalone Export
    this.app.get("/api/files", async (_req, res) => {
      try {
        const files = await this.options.timeMachine.listEditableFiles();
        res.json({ files });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get("/api/files/content", (req, res) => {
      try {
        const relPath = typeof req.query.path === "string" ? req.query.path : "";
        const content = this.options.timeMachine.readRepoFile(relPath);
        res.json({ path: relPath, content });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.put("/api/preview/text", async (req,res) => {
      const {sha,tag,before,after,contextId}=req.body ?? {};
      try {
        const checkpoint = await this.options.orchestrator.withWorkspaceLock(async () => {
          const tm=this.options.timeMachine;
          if(typeof sha!=="string" || !/^[a-f0-9]{40}$/.test(sha) || !await tm.isCleanCheckpoint(sha))
            throw Error("The draft has changed. Reload the preview and select the text again.");
          const change=editLiteral(tm,tag,before,after,contextId);
          const config=this.options.getSiteConfig();
          return tm.writeRepoFileChecked({...change,safeMode:config.safeMode,publishMode:editMode(req),
            subject:"Edit text in "+change.relPath, trigger:"manual-edit"});
        });
        this.broadcast({type:"checkpoint",checkpoint});
        this.broadcast({type:"preview_reload"});
        const health = await this.options.selfHeal.getHealthStatus();
        this.broadcast({type:"health",health});
        const config = this.options.getSiteConfig();
        if (checkpoint.isPublished) this.broadcast({type:"config",config});
        res.json({ok:true,checkpoint,health,config});
      } catch(err) {
        res.status(409).json({error:err instanceof Error ? err.message:"Text could not be saved."});
      }
    });

    this.app.put("/api/files/content", async (req, res) => {
      const relPath = typeof req.body?.path === "string" ? req.body.path : "";
      const content = typeof req.body?.content === "string" ? req.body.content : "";
      const path = posix.normalize("/" + relPath.replaceAll("\\", "/"));
      if (getReqUser(req).role !== "admin" &&
        /\/(?:AGENTS\.md|CLAUDE\.md|GEMINI\.md|SKILL\.md|\.[^/]+)(?:\/|$)/i.test(path)) {
        res.status(403).json({ error: "Only an administrator can edit agent instructions or hidden files." });
        return;
      }
      const config = this.options.getSiteConfig();

      try {
        const gate = await validateSingleFileContent(relPath, content, { safeMode: config.safeMode });
        if (!gate.passed) {
          res.status(422).json({
            ok: false,
            path: relPath,
            gate,
            error: gate.blocks.map((b) => `Line ${b.line ?? 1}: ${b.message}`).join("; ")
          });
          return;
        }

        const checkpoint = await this.options.orchestrator.withWorkspaceLock(() =>
          this.options.timeMachine.writeRepoFileChecked({
            relPath,
            content,
            safeMode: config.safeMode,
            publishMode: editMode(req)
          })
        );

        Object.assign(config, this.options.getSiteConfig());

        this.broadcast({ type: "checkpoint", checkpoint });
        this.broadcast({ type: "preview_reload" });
        if (getReqUser(req).role === "admin") void this.options.selfHeal.runPostCommitAutoReview(checkpoint).catch(() => undefined);
        res.json({ ok: true, path: relPath, gate, checkpoint });
      } catch (err) {
        if (err instanceof LuaGateBlockedError) {
          res.status(422).json({ ok: false, path: relPath, gate: err.gate, error: err.message });
          return;
        }
        res.status(400).json({ ok: false, path: relPath, error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get("/api/checkpoints/:sha/diff", async (req, res) => {
      try {
        const diff = await this.options.timeMachine.getCheckpointDiff(req.params.sha);
        res.json({ sha: req.params.sha, diff });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/self-heal/drill", async (_req, res) => {
      try {
        const res1 = await this.options.selfHeal.reportError({
          source: "drill",
          route: "/__errortest/drill",
          statusCode: 500,
          errorClass: "DrillLuaException",
          message: "Simulated runtime error to verify self-healing & circuit breaker",
          allowErrorTest: true,
          simulateHealFailure: true
        });
        res.json({
          ok: true,
          message: res1.circuitTripped
            ? "Circuit breaker tripped and auto-rolled back to last healthy version."
            : `Self-heal drill attempt ${res1.event.attemptCount}/3 recorded.`,
          health: res1.health,
          events: this.options.eventsDb.listErrorEvents(20),
          cards: this.options.eventsDb.listActivityCards(30)
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get("/api/export", async (req, res) => {
      try {
        if (req.query.mode !== undefined) {
          if (req.query.mode !== "check") {
            res.status(400).json({ error: "Unknown export mode" });
            return;
          }
          const bundle = await this.options.timeMachine.exportCheckBundle();
          res.setHeader("content-type", "application/gzip");
          res.setHeader("content-disposition", 'attachment; filename="aloha-check.tar.gz"');
          res.send(bundle);
          return;
        }
        const config = this.options.getSiteConfig();
        const slug = config.siteName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "aloha-app";
        await this.options.timeMachine.withStandaloneExport(config.siteName, async file => {
          res.setHeader("Cache-Control","no-store");
          res.setHeader("content-type", "application/gzip");
          res.setHeader("content-disposition", `attachment; filename="${slug}-aloha-export.tar.gz"`);
          await pipeline(createReadStream(file),res);
        });
      } catch {
        if (!res.headersSent && !res.destroyed) res.status(500).json({error:"Could not export the app. Check storage and database availability."});
      }
    });

    // 8b. Drag & Drop Image Upload for CLI Context + Agent Skills Manager + Persistent Terminals List
    this.app.post("/api/workspace/upload-image", (req, res) => {
      try {
        const rawFilename = typeof req.body?.filename === "string" ? req.body.filename : "screenshot.png";
        const mimeType = typeof req.body?.mimeType === "string" ? req.body.mimeType.toLowerCase() : "";
        const dataBase64 = typeof req.body?.dataBase64 === "string" ? req.body.dataBase64 : "";
        const extMap: Record<string, string> = {
          "image/png": "png",
          "image/jpeg": "jpg",
          "image/jpg": "jpg",
          "image/webp": "webp",
          "image/gif": "gif"
        };
        const ext = extMap[mimeType];
        if (!ext || !dataBase64) {
          res.status(400).json({ error: "Only PNG, JPEG, WebP, or GIF images are supported." });
          return;
        }
        const stripped = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
        const buf = Buffer.from(stripped, "base64");
        if (buf.length === 0 || buf.length > 8 * 1024 * 1024) {
          res.status(400).json({ error: "Image must be between 1 byte and 8 MB." });
          return;
        }
        const baseSlug =
          rawFilename
            .replace(/\.[^.]+$/, "")
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 40) || "image";
        const fileName = `${crypto.randomUUID()}-${baseSlug}.${ext}`;
        const relativePath = `.aloha-context/uploads/${fileName}`;
        const tm = this.options.timeMachine;
        writeRepoEntry(tm.options.appRepoDir, tm.resolveSafeRepoPath(relativePath), buf);
        res.json({ ok: true, relativePath, bytes: buf.length });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get("/api/skills", (_req, res) => {
      try {
        const tm = this.options.timeMachine;
        const skillsRoot = tm.resolveSafeRepoPath(".agents/skills");
        const skills: Array<{ slug: string; name: string; description: string; path: string }> = [];
        if (existsSync(skillsRoot)) {
          for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
            if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9_-]{0,48}$/.test(entry.name)) continue;
            const skillMd = tm.resolveSafeRepoPath(`.agents/skills/${entry.name}/SKILL.md`);
            if (!existsSync(skillMd)) continue;
            const content = tm.readRepoFile(`.agents/skills/${entry.name}/SKILL.md`);
            const nameMatch = content.match(/^name:\s*(.+)$/m);
            const descMatch = content.match(/^description:\s*(.+)$/m);
            skills.push({
              slug: entry.name,
              name: (nameMatch?.[1] || entry.name).trim().replace(/^['"]|['"]$/g, ""),
              description: (descMatch?.[1] || "").trim().replace(/^['"]|['"]$/g, ""),
              path: `.agents/skills/${entry.name}/SKILL.md`
            });
          }
        }
        const agentsMdPath = tm.resolveSafeRepoPath("AGENTS.md");
        const hasAgentsMd = existsSync(agentsMdPath);
        res.json({ ok: true, skills, hasAgentsMd });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get("/api/skills/content", (req, res) => {
      try {
        const slug = typeof req.query.slug === "string" ? req.query.slug.trim() : "";
        const tm = this.options.timeMachine;
        if (slug === "__agents__") {
          const p = tm.resolveSafeRepoPath("AGENTS.md");
          res.json({ slug, path: "AGENTS.md", content: existsSync(p) ? tm.readRepoFile("AGENTS.md") : "" });
          return;
        }
        if (!/^[a-z0-9][a-z0-9_-]{0,48}$/.test(slug)) {
          res.status(400).json({ error: "Invalid skill slug" });
          return;
        }
        const p = tm.resolveSafeRepoPath(`.agents/skills/${slug}/SKILL.md`);
        if (!existsSync(p)) {
          res.status(404).json({ error: "Skill not found" });
          return;
        }
        res.json({ slug, path: `.agents/skills/${slug}/SKILL.md`, content: tm.readRepoFile(`.agents/skills/${slug}/SKILL.md`) });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.put("/api/skills", (req, res) => {
      try {
        const slug = typeof req.body?.slug === "string" ? req.body.slug.trim().toLowerCase() : "";
        const content = typeof req.body?.content === "string" ? req.body.content : "";
        const tm = this.options.timeMachine;
        if (slug === "__agents__") {
          writeRepoEntry(tm.options.appRepoDir, tm.resolveSafeRepoPath("AGENTS.md"), content);
          res.json({ ok: true, slug, path: "AGENTS.md" });
          return;
        }
        if (!/^[a-z0-9][a-z0-9_-]{0,48}$/.test(slug)) {
          res.status(400).json({ error: "Skill slug must be lowercase letters, numbers, dashes, or underscores." });
          return;
        }
        writeRepoEntry(tm.options.appRepoDir, tm.resolveSafeRepoPath(`.agents/skills/${slug}/SKILL.md`), content);
        res.json({ ok: true, slug, path: `.agents/skills/${slug}/SKILL.md` });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.delete("/api/skills", (req, res) => {
      try {
        const slug = typeof req.body?.slug === "string" ? req.body.slug.trim().toLowerCase() : "";
        if (!/^[a-z0-9][a-z0-9_-]{0,48}$/.test(slug)) {
          res.status(400).json({ error: "Invalid skill slug" });
          return;
        }
        const tm = this.options.timeMachine;
        const dir = tm.resolveSafeRepoPath(`.agents/skills/${slug}`);
        if (existsSync(dir)) withRepoEntry(tm.options.appRepoDir, dir, false,
          path => rmSync(path, { recursive: true, force: true }));
        res.json({ ok: true });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    // 8b. Cron Scheduler, Observability, Owner Alerts, App Secrets, Invites, Roles, Approvals, Personas, Preview Sync & Git Remote
    this.app.get("/api/cron", (_req, res) => {
      res.json({
        ok: true,
        jobs: this.options.eventsDb.listCronJobs(),
        runs: this.options.eventsDb.listCronRuns(60)
      });
    });

    this.app.post("/api/cron/:name/run", async (req, res) => {
      try {
        if (!this.options.cronScheduler) {
          res.status(503).json({ error: "Cron scheduler is not active" });
          return;
        }
        const name = String(req.params.name ?? "").trim();
        const result = await this.options.cronScheduler.runJobNow(name);
        res.json({
          ok: true,
          result,
          jobs: this.options.eventsDb.listCronJobs(),
          runs: this.options.eventsDb.listCronRuns(60)
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.delete("/api/cron/:name", (req, res) => {
      const name = String(req.params.name ?? "").trim();
      const deleted = this.options.eventsDb.deleteCronJob(name);
      res.json({
        ok: true,
        deleted,
        jobs: this.options.eventsDb.listCronJobs()
      });
    });

    this.app.get("/api/observability", async (_req, res) => {
      const cfg = this.options.getSiteConfig();
      res.set("Cache-Control", "no-store").json({
        ok: true,
        health: await this.options.selfHeal.getHealthStatus(),
        cronJobs: this.options.eventsDb.listCronJobs(),
        cronRuns: this.options.eventsDb.listCronRuns(50),
        agentJobs: this.options.eventsDb.listAgentJobs(40),
        errorEvents: this.options.eventsDb.listErrorEvents(60, false),
        mailLogs: this.options.eventsDb.listMailLogs(40),
        pendingApprovals: this.options.eventsDb.listPendingApprovals(true, 30),
        originIsolation: this.getOriginIsolationStatus(this.options.getStudioOriginUrl(), this.options.getLiveOriginUrl()),
        postgresConfigured: cfg.postgresConfigured
      });
    });

    this.app.post("/api/alerts/test", async (_req, res) => {
      try {
        if (!this.options.ownerAlerts) {
          res.status(503).json({ error: "Owner alert service is unavailable" });
          return;
        }
        const result = await this.options.ownerAlerts.notify({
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

    this.app.get("/api/app-secrets", (_req, res) => {
      res.json({ ok: true, appSecrets: this.listAppSecrets() });
    });

    this.app.post("/api/app-secrets", (req, res) => {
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

        const existingVal = name ? this.options.vault.getSecret(`APP_SECRET_${name}`) : null;
        if (!value && !existingVal) {
          res.status(400).json({ error: "App secret value is required for a new secret" });
          return;
        }
        this.options.eventsDb.upsertAppSecretPolicy(name, allowedHosts, description);
        if (value) {
          this.options.vault.setSecret(`APP_SECRET_${name}`, value);
        }
        res.json({ ok: true, appSecrets: this.listAppSecrets() });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.delete("/api/app-secrets", (req, res) => {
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
        this.options.eventsDb.deleteAppSecretPolicy(name);
        this.options.vault.deleteSecret(`APP_SECRET_${name}`);
        res.json({ ok: true, appSecrets: this.listAppSecrets() });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get("/api/invites", (req, res) => {
      const scope = req.query.scope === "studio" || req.query.scope === "live" ? req.query.scope : undefined;
      res.json({ ok: true, invites: this.options.eventsDb.listInvites(scope) });
    });

    this.app.post("/api/invites", (req, res) => {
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
        const { invite, token } = this.options.eventsDb.createInvite({
          scope,
          role,
          label,
          maxUses: Number.isFinite(maxUses) ? maxUses : 1,
          ttlSeconds: Number.isFinite(ttlSeconds) ? ttlSeconds : 7 * 24 * 3600,
          createdBy: user.username
        });
        const base =
          scope === "studio"
            ? this.options.getStudioOriginUrl().replace(/\/+$/, "")
            : this.options.getLiveOriginUrl().replace(/\/+$/, "");
        const url =
          scope === "studio"
            ? `${base}/auth/invite/${encodeURIComponent(token)}`
            : `${base}/__aloha_access/invite/${encodeURIComponent(token)}`;
        res.json({ ok: true, invite, token, url, invites: this.options.eventsDb.listInvites() });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.delete("/api/invites/:id", (req, res) => {
      const id = String(req.params.id ?? "").trim();
      const revoked = this.options.eventsDb.revokeInvite(id);
      res.json({ ok: true, revoked, invites: this.options.eventsDb.listInvites() });
    });

    this.app.get("/api/roles", (_req, res) => {
      res.json({
        ok: true,
        roles: this.options.eventsDb.listStudioRoles(),
        originIsolation: this.getOriginIsolationStatus(this.options.getStudioOriginUrl(), this.options.getLiveOriginUrl())
      });
    });

    this.app.post("/api/roles", (req, res) => {
      try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const subject = typeof body.subject === "string" ? body.subject : "";
        const kind = body.kind === "group" ? "group" : "user";
        const role: StudioRole =
          body.role === "admin" || body.role === "editor" || body.role === "viewer" ? body.role : "viewer";
        this.options.eventsDb.upsertStudioRole(subject, kind, role);
        this.disconnectRole(subject, kind);
        res.json({ ok: true, roles: this.options.eventsDb.listStudioRoles() });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.delete("/api/roles", (req, res) => {
      const subject = typeof req.body?.subject === "string" ? req.body.subject : String(req.query.subject ?? "");
      const kind = (req.body?.kind ?? req.query.kind) === "group" ? "group" : "user";
      const deleted = this.options.eventsDb.deleteStudioRole(subject, kind);
      if (deleted) this.disconnectRole(subject, kind);
      res.json({ ok: true, deleted, roles: this.options.eventsDb.listStudioRoles() });
    });

    this.app.get("/api/approvals", (req, res) => {
      const all = req.query.all === "1" || req.query.all === "true";
      res.json({ ok: true, approvals: this.options.eventsDb.listPendingApprovals(all) });
    });

    this.app.post("/api/approvals", (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const detail = typeof body.detail === "string" ? body.detail.trim() : "";
      const kind =
        body.kind === "acp_permission" || body.kind === "cleanup" || body.kind === "publish" ? body.kind : "custom";
      if (!title) {
        res.status(400).json({ error: "Approval title is required" });
        return;
      }
      const { approval } = this.options.orchestrator.requestApproval({ kind, title, detail });
      res.json({ ok: true, approval, approvals: this.options.eventsDb.listPendingApprovals(false) });
    });

    this.app.post("/api/approvals/:id/resolve", (req, res) => {
      const id = String(req.params.id ?? "").trim();
      const decision = req.body?.decision === "approved" ? "approved" : "rejected";
      const user = getReqUser(req);
      const updated = this.options.orchestrator.resolveApproval(id, decision, user.username);
      if (!updated) {
        res.status(404).json({ error: "Approval not found" });
        return;
      }
      res.json({ ok: true, approval: updated, approvals: this.options.eventsDb.listPendingApprovals(false) });
    });

    this.app.get("/api/jobs", (_req, res) => {
      res.json({ ok: true, jobs: this.options.eventsDb.listAgentJobs(40) });
    });

    this.app.post("/api/preview/persona", async (req, res) => {
      try {
        const persona: PreviewPersona =
          req.body?.persona === "admin" || req.body?.persona === "member" ? req.body.persona : "guest";
        const user = getReqUser(req);
        const config = this.options.getSiteConfig();
        const previewToken = await this.options.studioAuth.signPreviewToken({
          sub: user.id,
          mode: "preview",
          commitSha: config.publishedCommitSha,
          persona
        });

        const isHttps = this.options.studioAuth.detectHttps(req);
        let previewSessionCookie: string | null = null;
        const previewDbPath = this.options.previewDbPath;

        if (persona !== "guest" && previewDbPath && existsSync(previewDbPath)) {
          const personaPassword=await hashScryptPassword(crypto.randomBytes(16).toString("hex"));
          const db = openSqlite(previewDbPath, false);
          try {
            const hasUsers = db
              .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_aloha_users'")
              .get();
            const hasSessions = db
              .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_aloha_sessions'")
              .get();
            if (hasUsers && hasSessions) {
              const email = `preview-${persona}@aloha.local`;
              const displayName = persona === "admin" ? "Preview Admin" : "Preview Member";
              const nowIso = new Date().toISOString();
              const existing = db
                .prepare("SELECT id FROM _aloha_users WHERE email = ?")
                .get(email) as { id: number } | undefined;
              let userId: number;
              if (existing) {
                userId = existing.id;
                db.prepare("UPDATE _aloha_users SET role = ?, disabled = 0, email_verified = 1 WHERE id = ?").run(
                  persona,
                  userId
                );
              } else {
                const ins = db
                  .prepare(
                    "INSERT INTO _aloha_users (email, display_name, password_hash, role, email_verified, disabled, created_at) VALUES (?, ?, ?, ?, 1, 0, ?)"
                  )
                  .run(email, displayName, personaPassword, persona, nowIso);
                userId = Number(ins.lastInsertRowid);
              }
              const rawToken = crypto.randomBytes(32).toString("base64url");
              const tokenHash = crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
              const csrfToken = crypto.randomBytes(24).toString("base64url");
              const expiresAt = Math.floor(Date.now() / 1000) + 12 * 3600;
              db.prepare(
                "INSERT INTO _aloha_sessions (user_id, token_hash, csrf_token, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)"
              ).run(userId, tokenHash, csrfToken, expiresAt, nowIso, nowIso);
              previewSessionCookie = rawToken;
            }
          } finally {
            db.close();
          }
        }

        if (split) {
          // Only the Live host can set the draft cookies. Redeem once during
          // the iframe navigation without exposing the app session to JS.
          this.options.studioAuth.registerPreviewPersonaSession(previewToken, previewSessionCookie);
        } else {
          const session = `aloha_app_sid=${encodeURIComponent(previewSessionCookie ?? "")}; Path=/; HttpOnly; Max-Age=${previewSessionCookie ? 43200 : 0}`;
          res.append("Set-Cookie", `aloha_draft_${session}; SameSite=Lax${isHttps ? "; Secure" : ""}`);
          if (isHttps) res.append("Set-Cookie", `aloha_frame_${session}; Secure; SameSite=None; Partitioned`);
        }

        const liveUrl = this.options.getLiveOriginUrl().replace(/\/+$/, "");
        const previewUrl = `${liveUrl}/?__aloha_preview_token=${encodeURIComponent(previewToken)}`;
        res.json({
          ok: true,
          persona,
          previewToken,
          previewUrl,
          sessionActive: Boolean(previewSessionCookie)
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/data/sync-preview", async (req, res) => {
      try {
        if (this.options.livePostgresUrl) throw Error("PostgreSQL cannot replace a SQLite draft. Use a reviewed table import instead.");
        if (!this.options.previewDbPath) {
          res.status(400).json({ error: "Preview database path is unavailable" });
          return;
        }
        const mode = req.body?.mode === "full" ? "full" : "schema_only";
        const result = await this.options.orchestrator.withWorkspaceLock(async () => {
          const out = await this.options.timeMachine.syncLiveToPreview(this.options.previewDbPath!, mode);
          await this.options.openresty.reloadCodeOrConfig("openresty-preview").catch(() => undefined);
          return out;
        });
        this.broadcast({ type: "preview_reload" });
        res.json({ ok: true, ...result });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get("/api/git-remote", (_req, res) => {
      const cfg = this.options.eventsDb.getSetting<GitRemoteConfig>("git.remote") ?? {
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
          hasToken: Boolean(this.options.vault.getSecret("GIT_REMOTE_TOKEN"))
        }
      });
    });

    this.app.post("/api/git-remote", (req, res) => {
      try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const cur = this.options.eventsDb.getSetting<GitRemoteConfig>("git.remote") ?? {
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
          if (body.token.trim()) this.options.vault.setSecret("GIT_REMOTE_TOKEN", body.token.trim());
          else if (body.clearToken === true) this.options.vault.deleteSecret("GIT_REMOTE_TOKEN");
        }
        const next: GitRemoteConfig = { ...cur, url: cleanUrl, branch, enabled };
        this.options.eventsDb.setSetting("git.remote", next);
        res.json({
          ok: true,
          remote: {
            ...next,
            hasToken: Boolean(this.options.vault.getSecret("GIT_REMOTE_TOKEN"))
          }
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post("/api/git-remote/push", async (_req, res) => {
      try {
        if (!this.options.gitRemote) {
          res.status(503).json({ error: "Git remote manager unavailable" });
          return;
        }
        const cfg = this.options.eventsDb.getSetting<GitRemoteConfig>("git.remote");
        if (!cfg?.url) {
          res.status(400).json({ error: "Configure a Git remote URL first" });
          return;
        }
        const token = this.options.vault.getSecret("GIT_REMOTE_TOKEN");
        const result = await this.options.orchestrator.withWorkspaceLock(() =>
          this.options.gitRemote!.push(cfg.url, cfg.branch || "main", token)
        );
        const updated: GitRemoteConfig = {
          ...cfg,
          lastSyncAt: new Date().toISOString(),
          lastSyncStatus: "ok",
          lastSyncMessage: `Pushed ${result.headSha?.slice(0, 7) ?? ""} to ${result.branch}`
        };
        this.options.eventsDb.setSetting("git.remote", updated);
        res.json({
          ok: true,
          result,
          remote: { ...updated, hasToken: Boolean(token) }
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const cfg = this.options.eventsDb.getSetting<GitRemoteConfig>("git.remote");
        if (cfg) {
          this.options.eventsDb.setSetting("git.remote", {
            ...cfg,
            lastSyncAt: new Date().toISOString(),
            lastSyncStatus: "error",
            lastSyncMessage: msg.slice(0, 240)
          });
        }
        res.status(400).json({ error: msg });
      }
    });

    this.app.post("/api/git-remote/pull", async (_req, res) => {
      try {
        if (!this.options.gitRemote) {
          res.status(503).json({ error: "Git remote manager unavailable" });
          return;
        }
        const cfg = this.options.eventsDb.getSetting<GitRemoteConfig>("git.remote");
        if (!cfg?.url) {
          res.status(400).json({ error: "Configure a Git remote URL first" });
          return;
        }
        const token = this.options.vault.getSecret("GIT_REMOTE_TOKEN");
        const siteCfg = this.options.getSiteConfig();
        const outcome = await this.options.orchestrator.withWorkspaceLock(async () => {
          const fetched = await this.options.gitRemote!.fetchToWorktree(cfg.url, cfg.branch || "main", token);
          if (!fetched.changed) {
            return { changed: false, fetchedSha: fetched.fetchedSha, checkpoint: null };
          }
          try {
            const checkpoint = await this.options.timeMachine.createCheckpoint({
              subject: `sync: Pull ${cfg.branch || "main"} (${fetched.fetchedSha.slice(0, 7)})`,
              agent: "git-remote",
              model: "sync",
              trigger: "git-pull",
              costUsd: 0,
              safeMode: siteCfg.safeMode,
              publishMode: siteCfg.publishMode
            });
            await this.options.openresty.reloadCodeOrConfig("openresty-preview").catch(() => undefined);
            return { changed: true, fetchedSha: fetched.fetchedSha, checkpoint };
          } catch (err) {
            await this.options.timeMachine.discardUncommittedChanges().catch(() => undefined);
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
        this.options.eventsDb.setSetting("git.remote", updated);
        if (outcome.checkpoint) {
          this.broadcast({ type: "checkpoint", checkpoint: outcome.checkpoint });
          this.broadcast({ type: "preview_reload" });
        }
        res.json({
          ok: true,
          ...outcome,
          remote: { ...updated, hasToken: Boolean(token) }
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const cfg = this.options.eventsDb.getSetting<GitRemoteConfig>("git.remote");
        if (cfg) {
          this.options.eventsDb.setSetting("git.remote", {
            ...cfg,
            lastSyncAt: new Date().toISOString(),
            lastSyncStatus: "error",
            lastSyncMessage: msg.slice(0, 240)
          });
        }
        res.status(400).json({ error: msg });
      }
    });

    this.app.get("/api/terminals", (_req, res) => {
      res.json({
        ok: true,
        sessions: this.listPersistentTerminals()
      });
    });

    // 9. Serve compiled Vite Studio frontend under /_studio
    const webDir = resolve(this.options.webDistDir);
    if (existsSync(webDir)) {
      this.app.get("/_studio",(req,res,next)=>{if(req.path==="/_studio"){res.redirect("/_studio/");return;}next()});
      this.app.use("/_studio", express.static(webDir,{index:false,redirect:false}));
      this.app.get(/^\/_studio(?:\/.*)?$/, (req, res, next) => {
        const indexHtml = join(webDir, "index.html");
        if (existsSync(indexHtml)) {
          editorDocument(req,res,readFileSync(indexHtml,"utf8"),this.options.studioAuth.detectHttps(req));
          return;
        }
        next();
      });
    }

    // Never let a misconfigured handler serve visitor code with Studio cookies.
    if (split) {
      this.app.get("/", (_req, res) => res.redirect("/_studio/"));
      return;
    }
    if (this.options.liveAppHandler) {
      this.app.use((req, res, next) => {
        if (
          req.path === "/_studio" ||
          req.path.startsWith("/_studio/") ||
          req.path.startsWith("/api/") ||
          req.path.startsWith("/auth/") ||
          req.path === "/health"
        ) {
          next();
          return;
        }
        this.options.liveAppHandler!(req, res, next);
      });
    } else if (existsSync(webDir)) {
      this.app.use(express.static(webDir));
      this.app.use((req, res, next) => {
        if (req.method !== "GET" || req.path.startsWith("/api/") || req.path.startsWith("/auth/")) {
          next();
          return;
        }
        const indexHtml = join(webDir, "index.html");
        if (existsSync(indexHtml)) {
          editorDocument(req,res,readFileSync(indexHtml,"utf8"),this.options.studioAuth.detectHttps(req));
          return;
        }
        next();
      });
    }
  }

  async start(): Promise<{ port: number }> {
    if (this.server) return { port: this.boundPort };
    const host = this.options.host ?? "0.0.0.0";
    const port = this.options.port ?? 3000;

    this.cliManager.start();
    this.server = http.createServer(this.app);
    this.wss = new WebSocketServer({ noServer: true });

    this.server.on("upgrade", (req, socket, head) => {
      const pathname = (req.url ?? "/").split("?")[0];
      const split = this.options.studioAuth.cloudron;
      if ((split && pathname !== "/ws") || ((split || this.options.studioAuth.standalone) && !this.isStudioHost(req))) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
      }
      if (pathname !== "/ws") {
        if (this.options.liveUpgradeHandler) {
          void Promise.resolve().then(()=>this.options.liveUpgradeHandler!(req,socket,head)).catch(()=>socket.destroy());
          return;
        }
        socket.destroy();
        return;
      }
      if (!validTab(req, true, split) || !this.isTrustedStudioOrigin(req.headers.origin, req)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      void this.options.studioAuth
        .authenticateCookieHeader(req.headers.cookie,this.options.studioAuth.detectHttps?.(req))
        .then((user) => {
          const wsRole = user ? this.resolveStudioRole(user, false) : null;
          if (!user || !wsRole || !this.wss) {
            socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
            socket.destroy();
            return;
          }
          this.wss.handleUpgrade(req, socket, head, (ws) => {
            this.wsClients.add(ws);
            this.wsUsers.set(ws, user);
            let attachedSessionId: string | null = null;
            let attachRevision = 0;
            let review: GuestReview | undefined;
            let reviewing = false;
            const owner = user.authMode + ":" + user.id;
            const detachPersistent = () => {
              review = undefined;
              if (!attachedSessionId) return;
              const sess = this.persistentTerminals.get(attachedSessionId);
              if (sess) sess.subscribers.delete(ws);
              attachedSessionId = null;
            };
            const closeWsTerminal = () => {
              const existing = this.wsTerminals.get(ws);
              if (existing) {
                this.wsTerminals.delete(ws);
                existing.close();
              }
            };
            const sendWs = (payload: Record<string, unknown>) => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify(payload));
              }
            };

            ws.on("message", (raw) => {
              let msg: Record<string, unknown>;
              try {
                msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
              } catch {
                return;
              }

              if (typeof msg.type === "string" && msg.type.startsWith("terminal:") && (wsRole !== "admin" || this.resolveStudioRole(user, false) !== "admin")) {
                sendWs({ type: "terminal:error", error: "Terminal access requires the Studio admin role." });
                return;
              }

              if (msg.type === "terminal:list") {
                sendWs({ type: "terminal:list", sessions: this.listPersistentTerminals() });
                return;
              }

              if (msg.type === "terminal:review" || msg.type === "terminal:apply") {
                const id = attachedSessionId;
                const sess = id && this.persistentTerminals.get(id);
                if (!sess || id !== msg.sessionId || sess.guestOwner !== owner || !sess.subscribers.has(ws) ||
                    !sess.running || !sess.handle.review || !sess.handle.baseline || reviewing) return;
                const base = sess.handle.baseline;
                const revision = attachRevision;
                const current = () => revision === attachRevision && sess.running && sess.subscribers.has(ws) &&
                  this.persistentTerminals.get(sess.id) === sess && ws.readyState === WebSocket.OPEN;
                const proposal = review;
                review = undefined;
                reviewing = true;
                void (async () => {
                  if (msg.type === "terminal:review") {
                    const next = await prepareReview(base,await sess.handle.review!());
                    if (!current()) return;
                    review = next;
                    const cfg = this.options.getSiteConfig();
                    sendWs({type:"terminal:review",sessionId:id,proposal:next,
                      blocked:cfg.publishMode !== "safe" && !(cfg.liveHeld && cfg.publishedCommitSha)});
                  } else {
                    if (!proposal || msg.id !== proposal.id) throw Error("Review expired. Review changes again.");
                    const count = await this.options.orchestrator.withWorkspaceLock(async () => {
                      if (!current()) throw Error("Guest closed");
                      return applyReview(this.options.timeMachine.options.appRepoDir,base,proposal,this.options.getSiteConfig());
                    });
                    // Release the kernel before browser checks, only after a successful import.
                    const closed = count > 0 && msg.closeGuest === true;
                    if (closed) sess.handle.close();
                    if (count > 0) this.options.onGuestApplied();
                    sendWs({type:"terminal:applied",sessionId:id,count,closed});
                  }
                })().catch(err => {
                  if (current()) sendWs({type:"terminal:review-error",sessionId:id,error:err.message});
                }).finally(() => { reviewing = false; });
                return;
              }

              if (msg.type === "terminal:attach") {
                const revision = ++attachRevision;
                detachPersistent();
                const requestedId =
                  typeof msg.sessionId === "string" && /^[a-zA-Z0-9_-]{1,36}$/.test(msg.sessionId)
                    ? msg.sessionId
                    : "main";
                const agent = guestAgent(requestedId);
                if (requestedId.startsWith("guest-") && !agent) {
                  sendWs({type:"terminal:error",sessionId:requestedId,error:"Unknown guest CLI."});
                  return;
                }
                const preset = agent ? "isolated" : requestedId === "sandbox" ? "sandbox" :
                  (typeof msg.preset === "string" && msg.preset !== "sandbox" && msg.preset !== "isolated" ? msg.preset : "shell") as TerminalPresetId;
                const title = typeof msg.title === "string" && msg.title.trim() ? msg.title.trim().slice(0, 32) : "";
                const cols = Math.min(240, Math.max(40, Number(msg.cols) || 100));
                const rows = Math.min(80, Math.max(12, Number(msg.rows) || 28));

                const existing = this.persistentTerminals.get(requestedId);
                if (existing?.guestOwner && existing.guestOwner !== owner && existing.running) {
                  sendWs({type:"terminal:error",sessionId:requestedId,error:"Another administrator is using this guest."});
                  return;
                }
                if (existing && existing.running) {
                  existing.subscribers.add(ws);
                  attachedSessionId = existing.id;
                  existing.handle.resize(cols, rows);
                  sendWs({
                    type: "terminal:attached",
                    sessionId: existing.id,
                    title: existing.title,
                    preset: existing.preset,
                    running: existing.running,
                    scrollback: existing.scrollback,
                    url: existing.lastUrl,
                    sessions: this.listPersistentTerminals()
                  });
                  return;
                }

                // If previous session exited, replace it cleanly
                if (existing) {
                  existing.handle.close();
                  this.persistentTerminals.delete(requestedId);
                }

                if (agent && msg.startAgent !== agent) {
                  sendWs({type:"terminal:error",sessionId:requestedId,error:"Session ended. Choose Isolate to start a new guest."});
                  return;
                }
                const resolved = agent || preset === "sandbox"
                  ? {ok:true as const,command:"/bin/sh",args:["-i"],label:"Offline"}
                  : this.resolveTerminalPreset(preset);
                if (!resolved.ok) {
                  sendWs({ type: "terminal:error", sessionId: requestedId, error: resolved.error });
                  return;
                }

                const session: PersistentTerminalSession = {
                  id: requestedId,
                  guestOwner: agent || preset === "sandbox" ? owner : undefined,
                  title: agent ? "Isolated, " + agent : preset === "sandbox" ? "Offline" : title || (requestedId === "main" ? "Shell" : resolved.label),
                  preset,
                  handle: { write() {}, resize() {}, close() {} },
                  scrollback: "",
                  lastUrl: null,
                  running: true,
                  exitCode: null,
                  createdAt: new Date().toISOString(),
                  // Early PTY output is replayed in terminal:attached. Subscribe
                  // after startup so the banner is not also sent as live data.
                  subscribers: new Set()
                };

                const open: typeof this.options.runtimeBackend.openTerminal = agent
                  ? (spec, handlers) => openGuest(spec,handlers,900_000,
                    {name:agent,cache:resolve(this.options.toolsDir,"../studio/guest-tools"),
                     privacy: insightNotice(this.options.eventsDb,this.options.getSiteConfig().accessMode==="public")})
                  : preset === "sandbox" ? openGuest :
                  this.options.runtimeBackend.openTerminal.bind(this.options.runtimeBackend);
                void open(
                    {
                      command: resolved.command,
                      args: resolved.args,
                      cwd: this.options.timeMachine.options.appRepoDir,
                      env: {
                        PATH: `${this.options.toolsDir}/bin:/usr/local/node-24/bin:/usr/local/bin:/usr/bin:/bin`,
                        TERM: "xterm-256color",
                        PS1: "\\[\\e[38;5;43m\\]aloha\\[\\e[0m\\]:\\[\\e[38;5;249m\\]\\W\\[\\e[0m\\]\\$ "
                      },
                      cols,
                      rows
                    },
                    {
                      onData: (chunk) => {
                        if (!session.guestOwner) this.lastTerminalOutput = Date.now();
                        session.scrollback = (session.scrollback + chunk).slice(-65_536);
                        const recent = session.scrollback.slice(-8192);
                        const foundUrl = agent ? activeGuestLogin(agent,stripAnsi(recent).replace(/\r/g, "")) :
                          preset === "sandbox" ? null : extractOAuthUrl(recent);
                        if ((agent || foundUrl) && foundUrl !== session.lastUrl) {
                          session.lastUrl = foundUrl;
                          for (const sub of session.subscribers) {
                            if (sub.readyState === WebSocket.OPEN) {
                              sub.send(JSON.stringify({ type: "terminal:url", sessionId: session.id, url: foundUrl ?? "" }));
                            }
                          }
                        }
                        for (const sub of session.subscribers) {
                          if (sub.readyState === WebSocket.OPEN) {
                            sub.send(JSON.stringify({ type: "terminal:data", sessionId: session.id, data: chunk }));
                          }
                        }
                      },
                      onExit: (exitCode) => {
                        session.running = false;
                        if(this.persistentTerminals.get(session.id)===session)this.persistentTerminals.delete(session.id);
                        if (agent) {
                          session.scrollback = "";
                          session.lastUrl = null;
                          session.handle = {write(){},resize(){},close(){}};
                          if (this.persistentTerminals.get(session.id) === session) this.persistentTerminals.delete(session.id);
                        }
                        session.exitCode = exitCode;
                        for (const sub of session.subscribers) {
                          if (sub.readyState === WebSocket.OPEN) {
                            sub.send(JSON.stringify({ type: "terminal:exit", sessionId: session.id, exitCode }));
                          }
                        }
                        this.broadcast({ type: "terminal:list", sessions: this.listPersistentTerminals() });
                      },
                      onError: (err) => {
                        session.running = false;
                        if(this.persistentTerminals.get(session.id)===session)this.persistentTerminals.delete(session.id);
                        for (const sub of session.subscribers) {
                          if (sub.readyState === WebSocket.OPEN) {
                            sub.send(JSON.stringify({ type: "terminal:error", sessionId: session.id, error: err.message }));
                          }
                        }
                      }
                    }
                  )
                  .then((handle) => {
                    if (ws.readyState !== WebSocket.OPEN || revision !== attachRevision || this.persistentTerminals.has(session.id)) {
                      handle.close();
                      return;
                    }
                    session.handle = handle;
                    session.subscribers.add(ws);
                    this.persistentTerminals.set(session.id, session);
                    attachedSessionId = session.id;
                    sendWs({
                      type: "terminal:attached",
                      sessionId: session.id,
                      title: session.title,
                      preset: session.preset,
                      running: session.running,
                      scrollback: session.scrollback,
                      url: session.lastUrl,
                      sessions: this.listPersistentTerminals()
                    });
                    this.broadcast({ type: "terminal:list", sessions: this.listPersistentTerminals() });
                  })
                  .catch((err) => {
                    sendWs({
                      type: "terminal:error",
                      sessionId: requestedId,
                      error: err instanceof Error ? err.message : String(err)
                    });
                  });
                return;
              }

              if (msg.type === "terminal:kill") {
                const targetId = typeof msg.sessionId === "string" ? msg.sessionId : attachedSessionId;
                if (targetId) {
                  const sess = this.persistentTerminals.get(targetId);
                  if (sess?.guestOwner && sess.guestOwner !== owner) return;
                  if (sess) {
                    sess.running = false;
                    sess.handle.close();
                    this.persistentTerminals.delete(targetId);
                    if (attachedSessionId === targetId) detachPersistent();
                    this.broadcast({ type: "terminal:list", sessions: this.listPersistentTerminals() });
                  }
                }
                return;
              }

              if (msg.type === "terminal:start") {
                closeWsTerminal();
                const preset = String(msg.preset ?? "agy-login") as TerminalPresetId;
                const cols = Math.min(240, Math.max(40, Number(msg.cols) || 100));
                const rows = Math.min(80, Math.max(12, Number(msg.rows) || 26));
                const resolved = this.resolveTerminalPreset(preset);
                if (!resolved.ok) {
                  sendWs({ type: "terminal:error", error: resolved.error });
                  return;
                }
                let seenBuffer = "";
                let lastUrl: string | null = null;
                void this.options.runtimeBackend
                  .openTerminal(
                    {
                      command: resolved.command,
                      args: resolved.args,
                      cwd: this.options.timeMachine.options.appRepoDir,
                      env: {
                        PATH: `${this.options.toolsDir}/bin:/usr/local/node-24/bin:/usr/local/bin:/usr/bin:/bin`,
                        TERM: "xterm-256color"
                      },
                      cols,
                      rows
                    },
                    {
                      onData: (chunk) => {
                        sendWs({ type: "terminal:data", data: chunk });
                        seenBuffer = (seenBuffer + chunk).slice(-8192);
                        const foundUrl = extractOAuthUrl(seenBuffer);
                        if (foundUrl && foundUrl !== lastUrl) {
                          lastUrl = foundUrl;
                          sendWs({ type: "terminal:url", url: foundUrl });
                        }
                      },
                      onExit: (exitCode) => {
                        this.wsTerminals.delete(ws);
                        sendWs({ type: "terminal:exit", exitCode });
                      },
                      onError: (err) => {
                        this.wsTerminals.delete(ws);
                        sendWs({ type: "terminal:error", error: err.message });
                      }
                    }
                  )
                  .then((handle) => {
                    if (ws.readyState !== WebSocket.OPEN) {
                      handle.close();
                      return;
                    }
                    this.wsTerminals.set(ws, handle);
                    sendWs({ type: "terminal:started", preset, label: resolved.label });
                  })
                  .catch((err) => {
                    sendWs({
                      type: "terminal:error",
                      error: err instanceof Error ? err.message : String(err)
                    });
                  });
              } else if (msg.type === "terminal:input" && typeof msg.data === "string") {
                // Explicit workbench IDs go to the persistent shell. Login codes belong to the modal PTY.
                const targetId = typeof msg.sessionId === "string" ? msg.sessionId : null;
                if (targetId) {
                  if (attachedSessionId !== targetId) return;
                  const target = this.persistentTerminals.get(targetId);
                  if (target?.subscribers.has(ws) && (!target.guestOwner || target.guestOwner === owner)) target.handle.write(msg.data);
                } else {
                  this.wsTerminals.get(ws)?.write(msg.data);
                }
              } else if (msg.type === "terminal:resize") {
                const cols = Math.min(240, Math.max(40, Number(msg.cols) || 100));
                const rows = Math.min(80, Math.max(12, Number(msg.rows) || 26));
                // Explicit workbench IDs go to the persistent shell. Login codes belong to the modal PTY.
                const targetId = typeof msg.sessionId === "string" ? msg.sessionId : null;
                if (targetId) {
                  if (attachedSessionId !== targetId) return;
                  const target = this.persistentTerminals.get(targetId);
                  if (target?.subscribers.has(ws) && (!target.guestOwner || target.guestOwner === owner)) target.handle.resize(cols, rows);
                } else {
                  this.wsTerminals.get(ws)?.resize(cols, rows);
                }
              } else if (msg.type === "terminal:stop") {
                closeWsTerminal();
                sendWs({ type: "terminal:exit", exitCode: 0 });
              }
            });
            ws.on("close", () => {
              detachPersistent();
              closeWsTerminal();
              this.wsClients.delete(ws);
            });
            ws.on("error", () => {
              detachPersistent();
              closeWsTerminal();
              this.wsClients.delete(ws);
            });
          });
        })
        .catch(() => socket.destroy());
    });

    await new Promise<void>((resolvePromise, rejectPromise) => {
      this.server!.once("error", rejectPromise);
      this.server!.listen(port, host, () => resolvePromise());
    });
    const addr = this.server.address() as AddressInfo;
    this.editorialTimer=setInterval(()=>{
      try {trimInsights(this.options.eventsDb);}catch{}
      void runDue(this.options.eventsDb,this.options.orchestrator,message=>this.broadcast({type:"chat",message})).catch(()=>undefined);
    },60000);
    this.editorialTimer.unref();
    this.boundPort = addr.port;
    return { port: this.boundPort };
  }

  private listPersistentTerminals(): Array<{
    id: string;
    title: string;
    preset: TerminalPresetId;
    running: boolean;
    createdAt: string;
  }> {
    return Array.from(this.persistentTerminals.values()).map((s) => ({
      id: s.id,
      title: s.title,
      preset: s.preset,
      running: s.running,
      createdAt: s.createdAt
    }));
  }

  private resolveTerminalPreset(
    preset: TerminalPresetId
  ): { ok: true; command: string; args: string[]; label: string } | { ok: false; error: string } {
    if (preset === "shell") {
      return { ok: true, command: "/bin/bash", args: ["-i"], label: "Shell" };
    }
    const login = (Object.keys(AI_ACCOUNTS) as AiAccount[]).find(id => AI_ACCOUNTS[id].preset === preset);
    if (login) {
      const command = resolveCliBinary(login, this.options.toolsDir).path;
      return command
        ? { ok: true, command, args: ACCOUNT_LOGIN_ARGS[login], label: AI_ACCOUNTS[login].label }
        : { ok: false, error: "Install the selected CLI first." };
    }
    if (preset === "agy") {
      const bin = resolveCliBinary("antigravity", this.options.toolsDir).path;
      if (!bin) {
        return {
          ok: false,
          error: "Antigravity CLI (agy) is not installed yet. Click Install agy or run the installer in Shell."
        };
      }
      return { ok: true, command: bin, args: [], label: "agy" };
    }
    if (preset === "claude-code" || preset === "codex" || preset === "gemini" || preset === "opencode") {
      const bin = resolveCliBinary(preset, this.options.toolsDir).path;
      if (!bin) {
        return {
          ok: false,
          error: `${preset} CLI is not installed yet. Install it via Quick Actions or directly in Shell.`
        };
      }
      return { ok: true, command: bin, args: [], label: preset };
    }
    return { ok: false, error: `Unknown terminal preset: ${preset}` };
  }

  async stop(): Promise<void> {
    clearInterval(this.editorialTimer);
    this.cliManager.stop();
    for (const sess of this.persistentTerminals.values()) {
      sess.handle.close();
    }
    this.persistentTerminals.clear();
    for (const handle of this.wsTerminals.values()) {
      handle.close();
    }
    this.wsTerminals.clear();
    for (const session of this.agyLoginSessions.values()) {
      session.handle.close();
    }
    this.agyLoginSessions.clear();
    for (const client of this.wsClients) {
      client.terminate();
    }
    this.wsClients.clear();
    if (this.wss) {
      await new Promise<void>((resolvePromise) => this.wss!.close(() => resolvePromise()));
      this.wss = null;
    }
    if (this.server) {
      const srv = this.server;
      this.server = null;
      this.boundPort = 0;
      await new Promise<void>((resolvePromise, rejectPromise) => {
        srv.close((err) => (err ? rejectPromise(err) : resolvePromise()));
        srv.closeAllConnections();
      });
    }
    await this.closeReleases?.();
    await this.closeInspector?.();
  }
}
