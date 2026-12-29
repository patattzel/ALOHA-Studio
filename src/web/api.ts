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
  SelectedElementContext,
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

export interface ChatRequest {
  message: string;
  selectedElement?: SelectedElementContext | null;
}

export interface ChatResponse {
  ok?: boolean;
  runId?: string;
  userMessage?: ChatMessageRecord;
  assistantMessage?: ChatMessageRecord;
  message?: ChatMessageRecord;
  cards?: ActivityCard[];
  checkpoint?: CheckpointSummary;
  health?: HealthStatus;
  budget?: BudgetSummary;
  config?: SiteConfig;
}

export interface AppearanceResponse {
  ok?: boolean;
  theme: ThemeTokens;
  checkpoint?: CheckpointSummary;
  config?: SiteConfig;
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
  | { type: "bootstrap"; bootstrap: StudioBootstrapPayload }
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
  const res = await fetch(url, {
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

  const ct = res.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) {
    const text = await res.text();
    if (!text.trim()) return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return { text } as unknown as T;
    }
  }

  return (await res.json()) as T;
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

  async sendChat(payload: ChatRequest): Promise<ChatResponse> {
    return requestJson<ChatResponse>("/api/chat", {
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

  async publish(sha?: string, hold?: boolean, expectedLiveSha?: string): Promise<PublishResponse> {
    return requestJson<PublishResponse>("/api/publish", {
      method: "POST",
      body: JSON.stringify({ sha, hold, expectedLiveSha })
    });
  },

  async restore(payload: RestoreRequest): Promise<RestoreResponse> {
    return requestJson<RestoreResponse>("/api/restore", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  async listTables(): Promise<TableSchemaInfo[]> {
    const raw = await requestJson<{ tables?: TableSchemaInfo[] } | TableSchemaInfo[]>("/api/data/tables");
    if (Array.isArray(raw)) return raw;
    return Array.isArray(raw.tables) ? raw.tables : [];
  },

  async getTableRows(
    table: string,
    opts: { search?: string; limit?: number; offset?: number } = {}
  ): Promise<TableRowsResponse> {
    const params = new URLSearchParams();
    if (opts.search) params.set("search", opts.search);
    if (opts.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts.offset !== undefined) params.set("offset", String(opts.offset));
    const qs = params.toString();
    const url = `/api/data/tables/${encodeURIComponent(table)}/rows${qs ? `?${qs}` : ""}`;
    const raw = await requestJson<TableRowsResponse | Record<string, unknown>[]>(url);
    if (Array.isArray(raw)) {
      return { rows: raw, total: raw.length };
    }
    const rows = Array.isArray(raw.rows) ? raw.rows : [];
    return {
      rows,
      total: typeof raw.total === "number" ? raw.total : rows.length,
      columns: raw.columns
    };
  },

  async createTableRow(table: string, values: Record<string, unknown>): Promise<{ ok?: boolean; row?: Record<string, unknown> }> {
    return requestJson<{ ok?: boolean; row?: Record<string, unknown> }>(
      `/api/data/tables/${encodeURIComponent(table)}/rows`,
      {
        method: "POST",
        body: JSON.stringify({ values })
      }
    );
  },

  async updateTableRow(
    table: string,
    pkColumn: string,
    pkValue: unknown,
    values: Record<string, unknown>
  ): Promise<{ ok?: boolean; row?: Record<string, unknown> }> {
    return requestJson<{ ok?: boolean; row?: Record<string, unknown> }>(
      `/api/data/tables/${encodeURIComponent(table)}/rows`,
      {
        method: "PATCH",
        body: JSON.stringify({ pkColumn, pkValue, values })
      }
    );
  },

  async deleteTableRow(table: string, pkColumn: string, pkValue: unknown): Promise<{ ok?: boolean }> {
    const params = new URLSearchParams({
      pkColumn,
      pkValue: String(pkValue)
    });
    return requestJson<{ ok?: boolean }>(
      `/api/data/tables/${encodeURIComponent(table)}/rows?${params.toString()}`,
      {
        method: "DELETE",
        body: JSON.stringify({ pkColumn, pkValue })
      }
    );
  },

  async exportTableCsv(table: string): Promise<{ blob: Blob; filename: string }> {
    const res = await fetch(`/api/data/tables/${encodeURIComponent(table)}/csv`, {
      credentials: "same-origin"
    });
    if (!res.ok) {
      const parsed = await parseErrorBody(res);
      throw new ApiError(parsed.message, res.status, parsed.details);
    }
    const blob = await res.blob();
    const disp = res.headers.get("content-disposition") ?? "";
    const match = disp.match(/filename="?([^"]+)"?/i);
    const filename = match?.[1] ?? `${table}.csv`;
    return { blob, filename };
  },

  async importTableCsv(table: string, csv: string): Promise<CsvImportResponse> {
    return requestJson<CsvImportResponse>(`/api/data/tables/${encodeURIComponent(table)}/csv`, {
      method: "POST",
      body: JSON.stringify({ csv })
    });
  },

  async listUsers(): Promise<AppUserSummary[]> {
    const raw = await requestJson<{ users?: AppUserSummary[] } | AppUserSummary[]>("/api/data/users");
    if (Array.isArray(raw)) return raw;
    return Array.isArray(raw.users) ? raw.users : [];
  },

  async createUser(payload: CreateUserRequest): Promise<{ ok?: boolean; user?: AppUserSummary; users?: AppUserSummary[] }> {
    return requestJson<{ ok?: boolean; user?: AppUserSummary; users?: AppUserSummary[] }>("/api/data/users", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  async updateUser(payload: UpdateUserRequest): Promise<{ ok?: boolean; user?: AppUserSummary; users?: AppUserSummary[] }> {
    return requestJson<{ ok?: boolean; user?: AppUserSummary; users?: AppUserSummary[] }>("/api/data/users", {
      method: "PATCH",
      body: JSON.stringify(payload)
    });
  },

  async deleteUser(id: number): Promise<{ ok?: boolean; users?: AppUserSummary[] }> {
    return requestJson<{ ok?: boolean; users?: AppUserSummary[] }>(
      `/api/data/users?id=${encodeURIComponent(String(id))}`,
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

  async agyStatus(): Promise<{ installed: boolean; authenticated: boolean; version: string | null; detail: string }> {
    return requestJson("/api/cli/agy/status");
  },

  async agyLoginStart(): Promise<{
    ok: boolean;
    sessionId: string;
    url: string | null;
    output: string;
    done: boolean;
    exitCode: number | null;
  }> {
    return requestJson("/api/cli/agy/login/start", { method: "POST", body: JSON.stringify({}) });
  },

  async agyLoginPoll(sessionId: string): Promise<{
    ok: boolean;
    sessionId: string;
    url: string | null;
    output: string;
    done: boolean;
    exitCode: number | null;
    authenticated: boolean;
  }> {
    return requestJson(`/api/cli/agy/login/poll?sessionId=${encodeURIComponent(sessionId)}`);
  },

  async agyLoginCode(
    sessionId: string,
    code: string
  ): Promise<{
    ok: boolean;
    authenticated: boolean;
    done: boolean;
    exitCode: number | null;
    output: string;
    detail: string;
  }> {
    return requestJson("/api/cli/agy/login/code", {
      method: "POST",
      body: JSON.stringify({ sessionId, code })
    });
  },

  async agyLogout(): Promise<{ ok: boolean; output: string }> {
    return requestJson("/api/cli/agy/logout", { method: "POST", body: JSON.stringify({}) });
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
    const res = await fetch(`/api/checkpoints/${encodeURIComponent(sha)}/diff`, {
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
    const res = await fetch(mode === "check" ? "/api/export?mode=check" : "/api/export", {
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

function normalizeWsEvent(raw: unknown): StudioWsEvent | null {
  if (!isRecord(raw) || typeof raw.type !== "string") return null;
  const payload = isRecord(raw.payload) ? raw.payload : isRecord(raw.data) ? raw.data : raw;

  switch (raw.type) {
    case "approval_updated":
      return {
        type: "approval_updated",
        approvals: Array.isArray(raw.approvals) ? (raw.approvals as PendingApprovalSummary[]) : []
      };
    case "cron_run":
      return { type: "cron_run", run: (raw.run ?? payload) as CronRunSummary };
    case "checks_changed":
      return { type: "checks_changed" };
    case "health":
      return { type: "health", health: (raw.health ?? payload.health ?? payload) as HealthStatus };
    case "card":
    case "activity":
      return { type: "card", card: (raw.card ?? payload.card ?? payload) as ActivityCard };
    case "chat":
    case "message":
      return { type: "chat", message: (raw.message ?? payload.message ?? payload) as ChatMessageRecord };
    case "cli":
    case "cli_output":
    case "log":
      return {
        type: "cli",
        line: typeof raw.line === "string" ? raw.line : typeof payload.line === "string" ? payload.line : JSON.stringify(payload),
        runId: typeof raw.runId === "string" ? raw.runId : typeof payload.runId === "string" ? payload.runId : undefined,
        stream: raw.stream === "stderr" || payload.stream === "stderr" ? "stderr" : "stdout"
      };
    case "checkpoint":
      return { type: "checkpoint", checkpoint: (raw.checkpoint ?? payload.checkpoint ?? payload) as CheckpointSummary };
    case "budget":
      return { type: "budget", budget: (raw.budget ?? payload.budget ?? payload) as BudgetSummary };
    case "config":
      return { type: "config", config: (raw.config ?? payload.config ?? payload) as SiteConfig };
    case "theme":
      return { type: "theme", theme: (raw.theme ?? payload.theme ?? payload) as ThemeTokens };
    case "preview_reload":
    case "reload":
      return {
        type: "preview_reload",
        route: typeof raw.route === "string" ? raw.route : typeof payload.route === "string" ? payload.route : undefined
      };
    case "error_event":
      return { type: "error_event", event: (raw.event ?? raw.error ?? payload.event ?? payload) as ErrorEventRecord };
    case "mail":
      return { type: "mail", mail: (raw.mail ?? payload.mail ?? payload) as MailLogRecord };
    case "run_start":
      return {
        type: "run_start",
        runId: String(raw.runId ?? payload.runId ?? ""),
        label: typeof raw.label === "string" ? raw.label : typeof payload.label === "string" ? payload.label : undefined
      };
    case "run_end":
      return {
        type: "run_end",
        runId: String(raw.runId ?? payload.runId ?? ""),
        status: typeof raw.status === "string" ? raw.status : typeof payload.status === "string" ? payload.status : undefined,
        costUsd: typeof raw.costUsd === "number" ? raw.costUsd : typeof payload.costUsd === "number" ? payload.costUsd : undefined,
        summary: typeof raw.summary === "string" ? raw.summary : typeof payload.summary === "string" ? payload.summary : undefined
      };
    case "bootstrap":
      return { type: "bootstrap", bootstrap: (raw.bootstrap ?? payload.bootstrap ?? payload) as StudioBootstrapPayload };
    case "terminal:review":
      return {type:"terminal:review",sessionId:String(raw.sessionId),proposal:raw.proposal as GuestReview,blocked:Boolean(raw.blocked)};
    case "terminal:review-error":
      return {type:"terminal:review-error",sessionId:String(raw.sessionId),error:String(raw.error)};
    case "terminal:applied":
      return {type:"terminal:applied",sessionId:String(raw.sessionId),count:Number(raw.count),closed:raw.closed === true};
    case "terminal:started":
      return {
        type: "terminal:started",
        preset: String(raw.preset ?? ""),
        label: String(raw.label ?? "")
      };
    case "terminal:attached":
      return {
        type: "terminal:attached",
        sessionId: String(raw.sessionId ?? "main"),
        title: String(raw.title ?? "Shell"),
        preset: String(raw.preset ?? "shell"),
        running: Boolean(raw.running),
        scrollback: String(raw.scrollback ?? ""),
        url: typeof raw.url === "string" ? raw.url : null,
        sessions: Array.isArray(raw.sessions) ? (raw.sessions as TerminalSessionSummary[]) : []
      };
    case "terminal:list":
      return {
        type: "terminal:list",
        sessions: Array.isArray(raw.sessions) ? (raw.sessions as TerminalSessionSummary[]) : []
      };
    case "terminal:data":
      return {
        type: "terminal:data",
        sessionId: typeof raw.sessionId === "string" ? raw.sessionId : undefined,
        data: String(raw.data ?? "")
      };
    case "terminal:url":
      return {
        type: "terminal:url",
        sessionId: typeof raw.sessionId === "string" ? raw.sessionId : undefined,
        url: String(raw.url ?? "")
      };
    case "terminal:exit":
      return {
        type: "terminal:exit",
        sessionId: typeof raw.sessionId === "string" ? raw.sessionId : undefined,
        exitCode: typeof raw.exitCode === "number" ? raw.exitCode : 0
      };
    case "terminal:error":
      return {
        type: "terminal:error",
        sessionId: typeof raw.sessionId === "string" ? raw.sessionId : undefined,
        error: String(raw.error ?? "Terminal error")
      };
    default:
      return null;
  }
}

export class StudioSocketClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private closedManually = false;
  private attempt = 0;
  private readonly onEvent: (event: StudioWsEvent) => void;
  private readonly onStateChange?: (state: StudioWsConnectionState) => void;

  constructor(
    onEvent: (event: StudioWsEvent) => void,
    onStateChange?: (state: StudioWsConnectionState) => void
  ) {
    this.onEvent = onEvent;
    this.onStateChange = onStateChange;
  }

  send(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  connect(): void {
    this.closedManually = false;
    this.clearReconnectTimer();
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws`;
    this.onStateChange?.("connecting");

    try {
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.addEventListener("open", () => {
        this.attempt = 0;
        this.onStateChange?.("open");
      });

      socket.addEventListener("message", (msg) => {
        if (typeof msg.data !== "string") return;
        try {
          const parsed = JSON.parse(msg.data) as unknown;
          const ev = normalizeWsEvent(parsed);
          if (ev) {
            this.onEvent(ev);
          }
        } catch {
          // ignore malformed WS frames
        }
      });

      socket.addEventListener("close", () => {
        if (this.ws === socket) {
          this.ws = null;
        }
        this.onStateChange?.("closed");
        if (!this.closedManually) {
          this.scheduleReconnect();
        }
      });

      socket.addEventListener("error", () => {
        // close listener handles reconnect scheduling
      });
    } catch {
      this.onStateChange?.("closed");
      if (!this.closedManually) {
        this.scheduleReconnect();
      }
    }
  }

  disconnect(): void {
    this.closedManually = true;
    this.clearReconnectTimer();
    if (this.ws) {
      try {
        this.ws.close(1000, "client disconnect");
      } catch {
        // ignore close error
      }
      this.ws = null;
    }
    this.onStateChange?.("closed");
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const baseMs = Math.min(15000, 1000 * 2 ** Math.min(this.attempt, 4));
    const jitter = Math.round(Math.random() * 350);
    this.attempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      if (!this.closedManually) {
        this.connect();
      }
    }, baseMs + jitter);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
