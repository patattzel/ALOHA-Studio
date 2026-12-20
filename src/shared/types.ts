export type AccessMode = "only_me" | "cloudron_team" | "password" | "public";

export type PublishMode = "safe" | "turbo";

export type ThemePresetId = "clean" | "warm-paper" | "verein" | "dark-studio" | "kompakt";

export type AgentAdapterId =
  | "antigravity"
  | "opencode"
  | "claude-code"
  | "codex"
  | "gemini"
  | "acp"
  | "direct-llm"
  | "custom";

export type TerminalPresetId =
  | "codex-login"
  | "claude-login"
  | "agy-login"
  | "agy"
  | "claude-code"
  | "codex"
  | "gemini"
  | "opencode"
  | "shell";

export type RestoreMode = "code_only" | "code_and_data";

export type HealthState = "healthy" | "healing" | "reviewing" | "rolled_back" | "error";

export type MailDirection = "outbound" | "inbound";

export interface ThemeTokens {
  preset: ThemePresetId;
  colorMode: "light" | "dark";
  accent: string;
  accentContrast: string;
  background: string;
  surface: string;
  text: string;
  textMuted: string;
  border: string;
  radiusPx: number;
  density: number;
  fontSans: string;
}

export interface SiteConfig {
  siteName: string;
  onboarded: boolean;
  starterId: string;
  accessMode: AccessMode;
  publishMode: PublishMode;
  safeMode: boolean;
  dailyBudgetUsd: number;
  liveHeld?: boolean;
  publishedCommitSha: string | null;
  lastGoodCommitSha: string | null;
  liveOriginUrl: string;
  studioOriginUrl: string;
  mailEnabled: boolean;
  mailFrom: string;
  mailTo: string;
  postgresConfigured: boolean;
  allowedInternalHosts: string[];
  agentConfig: AgentConfig;
}

export interface AgentConfig {
  // An explicit account overrides the configured API adapter without erasing its settings.
  accountAdapter?: import("./ai-accounts.js").AiAccount | null;
  adapter: AgentAdapterId;
  provider: "anthropic" | "openai" | "gemini" | "openrouter" | "ollama" | "custom";
  builderModel: string;
  guardModel: string;
  ollamaBaseUrl?: string;
  customBaseUrl?: string;
  customCommand?: string;
  autoReviewEnabled: boolean;
  agentReviewEnabled?: boolean;
  autoHealEnabled: boolean;
  terminalAutoRepair?: boolean;
}

export interface SelectedElementContext {
  label: string;
  selector: string;
  route: string;
  tagName: string;
  textSnippet: string;
  htmlSnippet: string;
}

export interface ActivityCard {
  id: string;
  runId: string;
  kind: "status" | "file" | "gate" | "review" | "heal" | "rollback" | "error" | "checkpoint";
  title: string;
  detail?: string;
  timestamp: string;
}

export interface ChatMessageRecord {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  selectedElement?: SelectedElementContext | null;
  runId?: string | null;
  costUsd?: number;
  commitSha?: string | null;
  createdAt: string;
}

export interface CheckpointSummary {
  reason?: string;
  files?: string[];
  fileCount?: number;
  sha: string;
  shortSha: string;
  subject: string;
  trigger: string;
  agent: string;
  model: string;
  snapshotDb: string | null;
  snapshotBytes: number | null;
  costUsd: number;
  createdAt: string;
  isPublished: boolean;
  isLastGood: boolean;
}

export interface HealthStatus {
  phaseStartedAt?: number;
  state: HealthState;
  label: string;
  detail: string;
  openErrorsCount: number;
  lastHealAt: string | null;
  lastReviewSummary: string | null;
  pendingPublishCount: number;
  circuitTrippedFingerprints: string[];
}

export interface ErrorEventRecord {
  id: string;
  fingerprint: string;
  source: "nginx" | "lua" | "browser" | "drill";
  route: string;
  statusCode: number;
  errorClass: string;
  message: string;
  attemptCount: number;
  circuitState: "open" | "healing" | "healed" | "tripped" | "acknowledged";
  lastSeenAt: string;
}

export interface MailLogRecord {
  id: string;
  direction: MailDirection;
  fromAddress: string;
  toAddress: string;
  subject: string;
  bodyPreview: string;
  status: "sent" | "logged_local" | "received" | "hook_dispatched" | "failed";
  errorMessage?: string | null;
  createdAt: string;
}

export interface AppUserSummary {
  id: number;
  email: string;
  display_name: string;
  role: string;
  email_verified: number;
  disabled: number;
  created_at: string;
  last_login_at: string | null;
}

export interface TableSchemaInfo {
  name: string;
  rowCount: number;
  columns: Array<{
    name: string;
    type: string;
    pk: boolean;
    notnull: boolean;
  }>;
}

export interface BudgetSummary {
  todayUsd: number;
  dailyCapUsd: number;
  totalUsd: number;
  runCountToday: number;
}

export interface SecretMetaSummary {
  name: string;
  updatedAt: string;
  valueLength: number;
}

export interface CliToolStatus {
  id: Exclude<AgentAdapterId, "acp" | "direct-llm" | "custom">;
  name: string;
  installed: boolean;
  path: string | null;
  source: "system" | "studio-tools" | "missing";
  supportsSubscriptionLogin: boolean;
  authStatus?: "authenticated" | "unauthenticated" | "unknown";
  version?: string | null;
  installMethod?: "agy-script" | "npm";
}

export interface LuaGateIssue {
  severity: "block" | "warn";
  code: string;
  file: string;
  line?: number;
  message: string;
}

export interface LuaGateResult {
  passed: boolean;
  durationMs: number;
  blocks: LuaGateIssue[];
  warnings: LuaGateIssue[];
}

export interface StudioBootstrapPayload {
  kernboxEnabled: boolean;
  user: {
    id: string;
    username: string;
    name: string;
    email?: string;
    authMode: "oidc" | "dev";
  };
  config: SiteConfig;
  health: HealthStatus;
  errorEvents?: ErrorEventRecord[];
  budget: BudgetSummary;
  theme: ThemeTokens;
  messages: ChatMessageRecord[];
  cards: ActivityCard[];
  checkpoints: CheckpointSummary[];
  secrets: SecretMetaSummary[];
  cliTools: CliToolStatus[];
  previewUrl: string;
  previewToken: string;
  liveUrl: string;
}

export type CliId = CliToolStatus["id"];
export interface ManagedCli extends CliToolStatus {
  latest?: string;
  checked?: string;
  automatic: boolean;
  pinned?: string;
  available: string[];
  previous?: string;
  notice?: string;
  history: { at: string; message: string }[];
}
export type CliAction = "check" | "install" | "update" | "rollback" | "select" | "auto" | "pin" | "unpin";
