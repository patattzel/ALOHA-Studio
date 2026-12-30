import { tabPrefs } from "./preferences.js";
import { studioFetch } from "./tab.js";
import type { GuestReview } from "../shared/guest-agents.js";
import type {
  AccessMode,
  ActivityCard,
  AgentAdapterId,
  AgentConfig,
  AgentJobSummary,
  AppSecretSummary,
  AppUserSummary,
  BudgetSummary,
  ChatMessageRecord,
  CheckpointSummary,
  CliToolStatus,
  CronJobSummary,
  CronRunSummary,
  GitRemoteSummary,
  InviteSummary,
  ManagedCli,
  CliAction,
  CliId,
  ErrorEventRecord,
  HealthStatus,
  LuaGateResult,
  MailLogRecord,
  OriginIsolationStatus,
  OwnerAlertConfig,
  PendingApprovalSummary,
  PreviewPersona,
  PublishMode,
  RestoreMode,
  SecretMetaSummary,
  SiteConfig,
  StudioBootstrapPayload,
  StudioRole,
  StudioRoleAssignment,
  TableSchemaInfo,
  ThemeTokens
} from "../shared/types.js";

export class ApiError extends Error {
  readonly status: number;
  readonly details: Record<string, unknown> | null;

  constructor(message: string, status: number, details: Record<string, unknown> | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

export interface AuthErrorDetails {
  oidcEnabled?: boolean;
  standalone?: boolean;
  devLoginEnabled?: boolean;
  authMode?: "oidc" | "dev";
  oidcLoginUrl?: string;
  message?: string;
}

export interface DevLoginRequest {
  username: string;
  name?: string;
  email?: string;
  password?: string;
}

export interface OnboardingRequest {
  siteName: string;
  starterId: string;
  idea: string;
  accessMode: AccessMode;
  mailEnabled: boolean;
  agentConfig?: Partial<AgentConfig>;
  apiKey?: string;
  secretName?: string;
}

export interface OnboardingResponse {
  ok?: boolean;
  runId?: string;
  config?: SiteConfig;
  bootstrap?: StudioBootstrapPayload;
}

export interface AppearanceResponse {
  ok?: boolean;
  theme: ThemeTokens;
  checkpoint?: CheckpointSummary;
  config?: SiteConfig;
}

export interface PublishMigration {
  revision: string;
  selections: Array<{ table: string; keys: string[] }>;
}

export interface PublishResponse {
  ok?: boolean;
  publishedCommitSha?: string | null;
  config?: SiteConfig;
  health?: HealthStatus;
  checkpoints?: CheckpointSummary[];
}

export interface RestoreRequest {
  sha: string;
  mode: RestoreMode;
}

export interface RestoreResponse {
  ok?: boolean;
  sha?: string;
  mode?: RestoreMode;
  config?: SiteConfig;
  health?: HealthStatus;
  theme?: ThemeTokens;
  checkpoints?: CheckpointSummary[];
}

function userPath(source: TableSource) {
  return source === "preview" ? "/api/data/preview/users" : "/api/data/users";
}

export type TableSource = "live" | "preview";

export interface TableList {
  tables: TableSchemaInfo[];
  engine: "sqlite" | "postgres";
}

function tablePath(source: TableSource, name?: string) {
  const base = source === "preview" ? "/api/data/preview/tables" : "/api/data/tables";
  if (name === undefined) return base;
  if (!name || name === "." || name === "..") throw Error("Invalid table name");
  return base + "/" + encodeURIComponent(name);
}

export interface TableRowsResponse {
  rows: Record<string, unknown>[];
  total: number;
  columns?: TableSchemaInfo["columns"];
}

export interface CsvImportResponse {
  ok?: boolean;
  imported: number;
  errors?: string[];
}

export interface CreateUserRequest {
  email: string;
  display_name: string;
  role: "admin" | "member";
  password: string;
}

export interface UpdateUserRequest {
  id: number;
  role?: "admin" | "member";
  disabled?: number;
  display_name?: string;
  password?: string;
}

export interface MailFeedResponse {
  logs: MailLogRecord[];
  mailEnabled?: boolean;
  mailFrom?: string;
  mailTo?: string;
}

export interface SendTestMailRequest {
  to?: string;
  subject?: string;
  text?: string;
}

export interface SimulateInboundMailRequest {
  from: string;
  to?: string;
  subject: string;
  text: string;
}

export interface UpdateSettingsRequest {
  siteName?: string;
  accessMode?: AccessMode;
  publishMode?: PublishMode;
  safeMode?: boolean;
  dailyBudgetUsd?: number;
  mailEnabled?: boolean;
  mailFrom?: string;
  mailTo?: string;
  sitePassword?: string;
  allowedInternalHosts?: string[];
  ownerAlerts?: Partial<OwnerAlertConfig>;
  agentConfig?: Partial<AgentConfig>;
}

export interface UpdateSettingsResponse {
  ok?: boolean;
  config: SiteConfig;
  health?: HealthStatus;
  budget?: BudgetSummary;
}

export interface SaveSecretRequest {
  name: string;
  value: string;
}

export interface SecretsResponse {
  ok?: boolean;
  secrets: SecretMetaSummary[];
}

export interface AiProfileExportResponse {
  ok?: boolean;
  encryptedProfile: string;
}

export interface AiProfileImportRequest {
  passphrase: string;
  encryptedProfile: string;
}

export interface AiProfileImportResponse {
  ok?: boolean;
  config?: SiteConfig;
  secrets?: SecretMetaSummary[];
  importedSecretsCount?: number;
}

export interface CliInstallResponse {
  ok?: boolean;
  tool?: CliToolStatus;
  cliTools?: CliToolStatus[];
  message?: string;
}

export interface AppFileEntry {
  path: string;
  size?: number;
  updatedAt?: string;
}

export interface FileContentResponse {
  path: string;
  content: string;
}

export interface SaveFileContentResponse {
  ok: boolean;
  path: string;
  gate?: LuaGateResult;
  checkpoint?: CheckpointSummary;
  error?: string;
}

export interface CheckpointDiffResponse {
  sha: string;
  diff: string;
}

export interface SelfHealDrillResponse {
  ok?: boolean;
  message?: string;
  health?: HealthStatus;
  events?: ErrorEventRecord[];
  cards?: ActivityCard[];
}

export interface TerminalSessionSummary {
  id: string;
  title: string;
  preset: string;
  running: boolean;
  createdAt: string;
}

export interface SkillSummary {
  slug: string;
  name: string;
  description: string;
  path: string;
}

export type StudioWsConnectionState = "connecting" | "open" | "closed";

export type StudioWsEvent =
  | { type: "checks_changed" }
  | { type: "health"; health: HealthStatus }
  | { type: "card"; card: ActivityCard }
  | { type: "chat"; message: ChatMessageRecord }
  | { type: "cli"; line: string; runId?: string; stream?: "stdout" | "stderr" }
  | { type: "checkpoint"; checkpoint: CheckpointSummary }
  | { type: "budget"; budget: BudgetSummary }
  | { type: "config"; config: SiteConfig }
  | { type: "theme"; theme: ThemeTokens }
  | { type: "preview_reload"; route?: string }
  | { type: "error_event"; event: ErrorEventRecord }
  | { type: "mail"; mail: MailLogRecord }
  | { type: "run_start"; runId: string; label?: string }
  | { type: "run_end"; runId: string; status?: string; costUsd?: number; summary?: string }
  | { type: "terminal:review"; sessionId:string; proposal:GuestReview; blocked:boolean }
  | { type: "terminal:review-error"; sessionId:string; error:string }
  | { type: "terminal:applied"; sessionId:string; count:number; closed:boolean }
  | { type: "terminal:started"; preset: string; label: string }
  | {
      type: "terminal:attached";
      sessionId: string;
      title: string;
      preset: string;
      running: boolean;
      scrollback: string;
      url: string | null;
      sessions: TerminalSessionSummary[];
    }
  | { type: "terminal:list"; sessions: TerminalSessionSummary[] }
  | { type: "terminal:data"; sessionId?: string; data: string }
  | { type: "terminal:url"; sessionId?: string; url: string }
  | { type: "terminal:exit"; sessionId?: string; exitCode: number }
  | { type: "terminal:error"; sessionId?: string; error: string }
  | { type: "approval_updated"; approvals: PendingApprovalSummary[] }
  | { type: "cron_run"; run: CronRunSummary };

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

async function parseErrorBody(res: Response): Promise<{ message: string; details: Record<string, unknown> | null }> {
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    try {
      const json = (await res.json()) as unknown;
      if (isRecord(json)) {
        const msg =
          typeof json.error === "string"
            ? json.error
            : typeof json.message === "string"
              ? json.message
              : `HTTP ${res.status}`;
        return { message: msg, details: json };
      }
    } catch {
      // fall through to text handling
    }
  }
  try {
    const text = (await res.text()).trim();
    if (text) {
      return { message: text.slice(0, 300), details: null };
    }
  } catch {
    // ignore read failures
  }
  return { message: `Request failed with status ${res.status}`, details: null };
}

export async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("X-Aloha-Studio", "1");
  if (init.body !== undefined && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await studioFetch(url, {
    credentials: "same-origin",
    ...init,
    headers
  });

  if (!res.ok) {
    const parsed = await parseErrorBody(res);
    throw new ApiError(parsed.message, res.status, parsed.details);
  }

  if (res.status === 204) {
    return {} as T;
  }

  const ct = res.headers.get("content-type")?.split(";")[0].trim() || "";
  if (!/^application\/(?:[\w.-]+\+)?json$/i.test(ct)) {
    throw new ApiError("Studio returned an unexpected response. Check your sign-in and reload.", res.status, null);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError("Studio returned invalid JSON.", res.status, null);
  }
}

// A reload must never resubmit a release or its data selection. Remember
// only the server operation ID for this user, in this browser tab.
type ReleaseKind = "publish" | "restore";
type ReleaseResult = PublishResponse & RestoreResponse;
function releaseKey(kind: ReleaseKind, user: string) { return "aloha-" + kind + ":" + user; }
export function pendingRelease(user: string) {
  for (const kind of ["publish","restore"] as const) {
    const id = tabPrefs.getItem(releaseKey(kind,user));
    if (id && /^[0-9a-f]{32}$/.test(id)) return {kind, id};
  }
}
export async function followRelease(kind: ReleaseKind, user: string, onPhase?: (phase: string) => void,
    body?: string, resumeId?: string): Promise<ReleaseResult> {
  const key = releaseKey(kind,user);
  if (resumeId && !/^[0-9a-f]{32}$/.test(resumeId)) throw Error("Invalid operation ID");
  const id = resumeId ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,"0")).join("");
  const start = Date.now();
  let failedSince = 0;
  let submit = !resumeId && body !== undefined;
  const clear = () => { if (tabPrefs.getItem(key) === id) tabPrefs.removeItem(key); };
  if (submit) tabPrefs.setItem(key,id);
  while (Date.now() - start < 30 * 60_000) {
    try {
      const signal = AbortSignal.timeout(15_000);
      const reply = await requestJson<ReleaseResult & {publishId?:string;restoreId?:string;phase?:string}>(
        "/api/" + kind + (submit ? "" : "/status/" + id),
        submit ? {
          method: "POST",
          headers: {Prefer:"respond-async", [kind === "restore" ? "X-Aloha-Restore-Id" : "X-Aloha-Publish-Id"]: id},
          body, signal
        } : {cache:"no-store",signal}
      );
      if (reply.ok === true) { clear(); return reply; }
      if ((kind === "restore" ? reply.restoreId : reply.publishId) !== id) break;
      if (typeof reply.phase === "string") onPhase?.(reply.phase);
      failedSince = 0;
    } catch (err) {
      if (err instanceof ApiError && err.status < 500 && err.status !== 429) {
        if (err.status !== 401 && err.status !== 403) clear();
        if (err.status === 404) break;
        throw err;
      }
      if (!failedSince) failedSince = Date.now();
      if (Date.now() - failedSince > 60_000) break;
    }
    submit = false;
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw Error((kind === "restore" ? "Restore" : "Publication") + " status unavailable. Check History before trying again.");
}

export const studioApi = {
  async bootstrap(): Promise<StudioBootstrapPayload> {
    return requestJson<StudioBootstrapPayload>("/api/bootstrap");
  },

  async devLogin(payload: DevLoginRequest): Promise<{ ok?: boolean }> {
    return requestJson<{ ok?: boolean }>("/auth/dev-login", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  async logout(): Promise<{ ok?: boolean }> {
    return requestJson<{ ok?: boolean }>("/auth/logout", {
      method: "POST",
      body: JSON.stringify({})
    });
  },

  async completeOnboarding(payload: OnboardingRequest): Promise<OnboardingResponse> {
    return requestJson<OnboardingResponse>("/api/onboarding", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  async saveAppearance(tokens: ThemeTokens): Promise<AppearanceResponse> {
    return requestJson<AppearanceResponse>("/api/appearance", {
      method: "POST",
      body: JSON.stringify(tokens)
    });
  },

  async testDraft(repair: boolean, expectedReport?: string): Promise<{ summary: string }> {
    return requestJson("/api/tests/run", { method: "POST", body: JSON.stringify({ repair, expectedReport }) });
  },

  async publish(sha?: string, hold?: boolean, expectedLiveSha?: string, migration?: PublishMigration, user = "", onPhase?: (phase:string) => void): Promise<PublishResponse> {
    const body = JSON.stringify({ sha, hold, expectedLiveSha, migration });
    if (hold !== undefined && sha === expectedLiveSha) {
      return requestJson<PublishResponse>("/api/publish", { method: "POST", body });
    }
    return followRelease("publish", user, onPhase, body);
  },

  async restore(payload: RestoreRequest, user = "", onPhase?: (phase:string) => void): Promise<RestoreResponse> {
    return followRelease("restore", user, onPhase, JSON.stringify(payload));
  },

  async listTables(source: TableSource): Promise<TableList> {
    const response = await requestJson<TableList>(tablePath(source));
    if (!Array.isArray(response.tables) || !["sqlite", "postgres"].includes(response.engine)) {
      throw Error("Invalid database response.");
    }
    return response;
  },

  async getTableRows(
    table: string,
    opts: { search?: string; filterColumn?: string; filterValue?: string; limit?: number; offset?: number; source: TableSource }
  ): Promise<TableRowsResponse> {
    const params = new URLSearchParams();
    if (opts.search) params.set("search", opts.search);
    if (opts.filterColumn) {
      params.set("filterColumn", opts.filterColumn);
      params.set("filterValue", opts.filterValue ?? "");
    }
    if (opts.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts.offset !== undefined) params.set("offset", String(opts.offset));
    return requestJson<TableRowsResponse>(`${tablePath(opts.source, table)}/rows?${params}`);
  },

  async createTableRow(source: TableSource, table: string, values: Record<string, unknown>): Promise<{ ok?: boolean; row?: Record<string, unknown> }> {
    return requestJson<{ ok?: boolean; row?: Record<string, unknown> }>(
      `${tablePath(source, table)}/rows`,
      {
        method: "POST",
        body: JSON.stringify({ values })
      }
    );
  },

  async updateTableRow(
    source: TableSource,
    table: string,
    pkColumn: string,
    pkValue: unknown,
    values: Record<string, unknown>
  ): Promise<{ ok?: boolean; row?: Record<string, unknown> }> {
    return requestJson<{ ok?: boolean; row?: Record<string, unknown> }>(
      `${tablePath(source, table)}/rows`,
      {
        method: "PATCH",
        body: JSON.stringify({ pkColumn, pkValue, values })
      }
    );
  },

  async deleteTableRow(source: TableSource, table: string, pkColumn: string, pkValue: unknown): Promise<{ ok?: boolean }> {
    return requestJson<{ ok?: boolean }>(
      `${tablePath(source, table)}/rows`,
      {
        method: "DELETE",
        body: JSON.stringify({ pkColumn, pkValue })
      }
    );
  },

  async exportTableCsv(source: TableSource, table: string): Promise<{ blob: Blob; filename: string }> {
    const res = await studioFetch(`${tablePath(source, table)}/csv`, {
      credentials: "same-origin"
    });
    if (!res.ok) {
      const parsed = await parseErrorBody(res);
      throw new ApiError(parsed.message, res.status, parsed.details);
    }
    if (!res.headers.get("content-type")?.includes("text/csv")) throw Error("Expected a CSV file.");
    const blob = await res.blob();
    const filename = `${source}-${table}.csv`;
    return { blob, filename };
  },

  async importTableCsv(source: TableSource, table: string, csv: string): Promise<CsvImportResponse> {
    return requestJson<CsvImportResponse>(`${tablePath(source, table)}/csv`, {
      method: "POST",
      body: JSON.stringify({ csv })
    });
  },

  async listUsers(source: TableSource = "live") {
    const raw = await requestJson<{ users: AppUserSummary[]; hasAuthTables: boolean } | AppUserSummary[]>(userPath(source));
    if (Array.isArray(raw)) return { users: raw, hasAuthTables: true };
    if (!Array.isArray(raw.users)) throw Error("Invalid site users response.");
    return raw;
  },

  async createUser(payload: CreateUserRequest, source: TableSource = "live"): Promise<{ ok?: boolean; user?: AppUserSummary; users?: AppUserSummary[] }> {
    return requestJson<{ ok?: boolean; user?: AppUserSummary; users?: AppUserSummary[] }>(userPath(source), {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  async updateUser(payload: UpdateUserRequest, source: TableSource = "live"): Promise<{ ok?: boolean; user?: AppUserSummary; users?: AppUserSummary[] }> {
    return requestJson<{ ok?: boolean; user?: AppUserSummary; users?: AppUserSummary[] }>(userPath(source), {
      method: "PATCH",
      body: JSON.stringify(payload)
    });
  },

  async deleteUser(id: number, source: TableSource = "live"): Promise<{ ok?: boolean; users?: AppUserSummary[] }> {
    return requestJson<{ ok?: boolean; users?: AppUserSummary[] }>(
      `${userPath(source)}?id=${encodeURIComponent(String(id))}`,
      {
        method: "DELETE",
        body: JSON.stringify({ id })
      }
    );
  },

  async getMailFeed(): Promise<MailFeedResponse> {
    const raw = await requestJson<MailFeedResponse | MailLogRecord[]>("/api/mail");
    if (Array.isArray(raw)) {
      return { logs: raw };
    }
    return {
      logs: Array.isArray(raw.logs) ? raw.logs : [],
      mailEnabled: raw.mailEnabled,
      mailFrom: raw.mailFrom,
      mailTo: raw.mailTo
    };
  },

  async sendTestMail(payload: SendTestMailRequest = {}): Promise<{ ok?: boolean; log?: MailLogRecord; logs?: MailLogRecord[] }> {
    return requestJson<{ ok?: boolean; log?: MailLogRecord; logs?: MailLogRecord[] }>("/api/mail/test", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  async simulateInboundMail(
    payload: SimulateInboundMailRequest
  ): Promise<{ ok?: boolean; log?: MailLogRecord; logs?: MailLogRecord[]; hookStatus?: number }> {
    return requestJson<{ ok?: boolean; log?: MailLogRecord; logs?: MailLogRecord[]; hookStatus?: number }>(
      "/api/mail/simulate-inbound",
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    );
  },

  async saveSettings(payload: UpdateSettingsRequest): Promise<UpdateSettingsResponse> {
    return requestJson<UpdateSettingsResponse>("/api/settings", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  async saveSecret(payload: SaveSecretRequest): Promise<SecretsResponse> {
    return requestJson<SecretsResponse>("/api/secrets", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  async deleteSecret(name: string): Promise<SecretsResponse> {
    return requestJson<SecretsResponse>(`/api/secrets?name=${encodeURIComponent(name)}`, {
      method: "DELETE",
      body: JSON.stringify({ name })
    });
  },

  async exportAiProfile(passphrase: string, includeSecrets = true): Promise<AiProfileExportResponse> {
    const raw = await requestJson<{ encryptedProfile?: string; profile?: string; ok?: boolean }>(
      "/api/ai-profile/export",
      {
        method: "POST",
        body: JSON.stringify({ passphrase, includeSecrets })
      }
    );
    return {
      ok: raw.ok,
      encryptedProfile: raw.encryptedProfile ?? raw.profile ?? ""
    };
  },

  async importAiProfile(payload: AiProfileImportRequest): Promise<AiProfileImportResponse> {
    return requestJson<AiProfileImportResponse>("/api/ai-profile/import", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  async accountStatus(id: import("../shared/ai-accounts.js").AiAccount): Promise<{ installed: boolean; authenticated: boolean }> {
    return requestJson("/api/cli/account/status", { method: "POST", body: JSON.stringify({ id }) });
  },

  async signOutAccount(id: import("../shared/ai-accounts.js").AiAccount): Promise<{ ok: boolean }> {
    return requestJson("/api/cli/account/logout", { method: "POST", body: JSON.stringify({ id }) });
  },

  async manageCli(action: CliAction | "list", id?: CliId, value?: boolean | string) {
    return requestJson<{ tools: ManagedCli[] }>("/api/cli/manage", {
      method: "POST", body: JSON.stringify({ id, action, value })
    });
  },

  async installCliTool(id: Exclude<AgentAdapterId, "acp" | "direct-llm" | "custom">): Promise<CliInstallResponse> {
    return requestJson<CliInstallResponse>("/api/cli/install", {
      method: "POST",
      body: JSON.stringify({ id, toolId: id })
    });
  },

  async uploadWorkspaceImage(payload: {
    filename: string;
    mimeType: string;
    dataBase64: string;
  }): Promise<{ ok: boolean; relativePath: string; bytes: number }> {
    return requestJson("/api/workspace/upload-image", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  async listSkills(): Promise<{ ok: boolean; skills: SkillSummary[]; hasAgentsMd: boolean }> {
    return requestJson("/api/skills");
  },

  async getSkillContent(slug: string): Promise<{ slug: string; path: string; content: string }> {
    return requestJson(`/api/skills/content?slug=${encodeURIComponent(slug)}`);
  },

  async saveSkill(slug: string, content: string): Promise<{ ok: boolean; slug: string; path: string }> {
    return requestJson("/api/skills", {
      method: "PUT",
      body: JSON.stringify({ slug, content })
    });
  },

  async deleteSkill(slug: string): Promise<{ ok: boolean }> {
    return requestJson("/api/skills", {
      method: "DELETE",
      body: JSON.stringify({ slug })
    });
  },

  async listTerminals(): Promise<{ ok: boolean; sessions: TerminalSessionSummary[] }> {
    return requestJson("/api/terminals");
  },

  async resolveErrors(): Promise<{ ok: boolean; health: HealthStatus }> {
    return requestJson("/api/errors/resolve", {
      method: "POST",
      body: JSON.stringify({})
    });
  },

  async listFiles(): Promise<AppFileEntry[]> {
    const raw = await requestJson<{ files?: Array<AppFileEntry | string> } | Array<AppFileEntry | string>>("/api/files");
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.files) ? raw.files : [];
    return list.map((item) => (typeof item === "string" ? { path: item } : item));
  },

  async getFileContent(path: string): Promise<FileContentResponse> {
    return requestJson<FileContentResponse>(`/api/files/content?path=${encodeURIComponent(path)}`);
  },

  async saveFileContent(path: string, content: string): Promise<SaveFileContentResponse> {
    return requestJson<SaveFileContentResponse>("/api/files/content", {
      method: "PUT",
      body: JSON.stringify({ path, content })
    });
  },

  async getCheckpointDiff(sha: string): Promise<CheckpointDiffResponse> {
    const res = await studioFetch(`/api/checkpoints/${encodeURIComponent(sha)}/diff`, {
      credentials: "same-origin",
      headers: { Accept: "application/json, text/plain" }
    });
    if (!res.ok) {
      const parsed = await parseErrorBody(res);
      throw new ApiError(parsed.message, res.status, parsed.details);
    }
    const ct = res.headers.get("content-type") ?? "";
    if (ct.includes("application/json")) {
      const data = (await res.json()) as { sha?: string; diff?: string };
      return { sha: data.sha ?? sha, diff: data.diff ?? "" };
    }
    return { sha, diff: await res.text() };
  },

  async triggerSelfHealDrill(): Promise<SelfHealDrillResponse> {
    return requestJson<SelfHealDrillResponse>("/api/self-heal/drill", {
      method: "POST",
      body: JSON.stringify({})
    });
  },

  async downloadStandaloneArchive(mode: "full" | "check"): Promise<{ blob: Blob; filename: string }> {
    const res = await studioFetch(mode === "check" ? "/api/export?mode=check" : "/api/export", {
      credentials: "same-origin"
    });
    if (!res.ok) {
      const parsed = await parseErrorBody(res);
      throw new ApiError(parsed.message, res.status, parsed.details);
    }
    const blob = await res.blob();
    const disp = res.headers.get("content-disposition") ?? "";
    const match = disp.match(/filename="?([^"]+)"?/i);
    const filename = match?.[1] ?? "aloha-app-export.tar.gz";
    return { blob, filename };
  },

  async getObservability(): Promise<{
    ok: boolean;
    health: HealthStatus;
    cronJobs: CronJobSummary[];
    cronRuns: CronRunSummary[];
    agentJobs: AgentJobSummary[];
    errorEvents: ErrorEventRecord[];
    mailLogs: MailLogRecord[];
    pendingApprovals: PendingApprovalSummary[];
    originIsolation: OriginIsolationStatus;
    postgresConfigured: boolean;
  }> {
    return await requestJson("/api/observability");
  },

  async runCronJob(name: string): Promise<{ ok: boolean; jobs: CronJobSummary[]; runs: CronRunSummary[] }> {
    return await requestJson(`/api/cron/${encodeURIComponent(name)}/run`, { method: "POST", body: "{}" });
  },

  async deleteCronJob(name: string): Promise<{ ok: boolean; jobs: CronJobSummary[] }> {
    return await requestJson(`/api/cron/${encodeURIComponent(name)}`, { method: "DELETE" });
  },

  async sendTestAlert(): Promise<{ ok: boolean }> {
    return await requestJson("/api/alerts/test", { method: "POST", body: "{}" });
  },

  async getAppSecrets(): Promise<{ ok: boolean; appSecrets: AppSecretSummary[] }> {
    return await requestJson("/api/app-secrets");
  },

  async saveAppSecret(payload: {
    name: string;
    value?: string;
    allowedHosts: string[];
    description?: string;
  }): Promise<{ ok: boolean; appSecrets: AppSecretSummary[] }> {
    return await requestJson("/api/app-secrets", { method: "POST", body: JSON.stringify(payload) });
  },

  async deleteAppSecret(name: string): Promise<{ ok: boolean; appSecrets: AppSecretSummary[] }> {
    return await requestJson(`/api/app-secrets?name=${encodeURIComponent(name)}`, { method: "DELETE" });
  },

  async getInvites(scope?: "studio" | "live"): Promise<{ ok: boolean; invites: InviteSummary[] }> {
    const q = scope ? `?scope=${encodeURIComponent(scope)}` : "";
    return await requestJson(`/api/invites${q}`);
  },

  async createInvite(payload: {
    scope: "studio" | "live";
    role: string;
    label?: string;
    maxUses?: number;
    ttlSeconds?: number;
  }): Promise<{ ok: boolean; invite: InviteSummary; token: string; url: string; invites: InviteSummary[] }> {
    return await requestJson("/api/invites", { method: "POST", body: JSON.stringify(payload) });
  },

  async revokeInvite(id: string): Promise<{ ok: boolean; invites: InviteSummary[] }> {
    return await requestJson(`/api/invites/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async getRoles(): Promise<{ ok: boolean; roles: StudioRoleAssignment[]; originIsolation: OriginIsolationStatus }> {
    return await requestJson("/api/roles");
  },

  async saveRole(payload: {
    subject: string;
    kind: "user" | "group";
    role: StudioRole;
  }): Promise<{ ok: boolean; roles: StudioRoleAssignment[] }> {
    return await requestJson("/api/roles", { method: "POST", body: JSON.stringify(payload) });
  },

  async deleteRole(subject: string, kind: "user" | "group"): Promise<{ ok: boolean; roles: StudioRoleAssignment[] }> {
    return await requestJson(
      `/api/roles?subject=${encodeURIComponent(subject)}&kind=${encodeURIComponent(kind)}`,
      { method: "DELETE" }
    );
  },

  async resolveApproval(
    id: string,
    decision: "approved" | "rejected"
  ): Promise<{ ok: boolean; approvals: PendingApprovalSummary[] }> {
    return await requestJson(`/api/approvals/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
      body: JSON.stringify({ decision })
    });
  },

  async setPreviewPersona(persona: PreviewPersona): Promise<{
    ok: boolean;
    persona: PreviewPersona;
    previewToken: string;
    previewUrl: string;
    sessionActive: boolean;
  }> {
    return await requestJson("/api/preview/persona", {
      method: "POST",
      body: JSON.stringify({ persona })
    });
  },

  async syncLiveToPreview(mode: "schema_only" | "full"): Promise<{ ok: boolean; tablesCopied: number; mode: string }> {
    return await requestJson("/api/data/sync-preview", {
      method: "POST",
      body: JSON.stringify({ mode })
    });
  },

  async getGitRemote(): Promise<{ ok: boolean; remote: GitRemoteSummary }> {
    return await requestJson("/api/git-remote");
  },

  async saveGitRemote(payload: {
    url: string;
    branch?: string;
    enabled?: boolean;
    token?: string;
    clearToken?: boolean;
  }): Promise<{ ok: boolean; remote: GitRemoteSummary }> {
    return await requestJson("/api/git-remote", { method: "POST", body: JSON.stringify(payload) });
  },

  async pushGitRemote(): Promise<{ ok: boolean; remote: GitRemoteSummary }> {
    return await requestJson("/api/git-remote/push", { method: "POST", body: "{}" });
  },

  async pullGitRemote(): Promise<{ ok: boolean; changed: boolean; remote: GitRemoteSummary }> {
    return await requestJson("/api/git-remote/pull", { method: "POST", body: "{}" });
  }
};

export { StudioSocketClient } from "./socket.js";
