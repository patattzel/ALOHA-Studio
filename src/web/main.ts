import {bindTransfer,previewTransfer} from "./table-transfer.js";
import {showRunConsole} from "./run-console.js";
import { showEditorial,type Task } from "./editorial.js";
import { inferResearch } from "../shared/research.js";
import { formatSafeRichText } from "./chat-markdown.js";
import { showPageDetails } from "./page-details.js";
import { openTextEditor } from "./inline-text.js";
import { chatFiles } from "./chat-files.js";
import { migrateSite } from "./migration.js";
import { chooseGuest, showGuestReview } from "./guest.js";
import { guestAgent, guestAgents, type GuestAgent } from "../shared/guest-agents.js";
import { WorkspaceChecks, testsPane } from "./workspace-checks.js";
import { mountQuality, panels } from "./quality.js";
import { mountCliManager } from "./cli-manager.js";
import {
  bindApprovalBanner,
  mountOpsSubtab,
  mountSiteOperationsCards,
  renderApprovalBannerHtml
} from "./ops-and-access.js";
import type { CliId, PreviewPersona } from "../shared/types.js";
import { AI_ACCOUNTS, isAiAccount, type AiAccount } from "../shared/ai-accounts.js";
import {
  ApiError,
  requestJson,
  StudioSocketClient,
  studioApi,
  type AppFileEntry,
  type AuthErrorDetails,
  type SkillSummary,
  type StudioWsConnectionState,
  type StudioWsEvent,
  type TerminalSessionSummary
} from "./api.js";
import { Terminal as XTerm } from "@xterm/xterm";
import { enableTerminalTouch, showTerminalText } from "./terminal-touch.js";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { icon, type IconName } from "./icons.js";
import {
  THEME_PRESETS,
  normalizeThemeTokens,
  renderThemeCss
} from "../shared/theme-presets.js";
import type {
  AccessMode,
  ActivityCard,
  AgentAdapterId,
  AgentConfig,
  AppUserSummary,
  BudgetSummary,
  ChatMessageRecord,
  CheckpointSummary,
  CliToolStatus,
  ErrorEventRecord,
  HealthStatus,
  LuaGateResult,
  MailLogRecord,
  PublishMode,
  RestoreMode,
  SecretMetaSummary,
  SelectedElementContext,
  SiteConfig,
  StudioBootstrapPayload,
  TableSchemaInfo,
  TerminalPresetId,
  ThemePresetId,
  ThemeTokens
} from "../shared/types.js";

// ==================== XSS-SAFE ESCAPING & FORMATTERS ====================

export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("`", "&#96;");
}

export function safeUrl(raw: string | null | undefined, fallback = "#"): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (trimmed.startsWith("/")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // reject malformed or unsafe schemes
  }
  return fallback;
}

function safeHex(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  return /^#[0-9a-fA-F]{6}$/.test(raw.trim()) ? raw.trim().toLowerCase() : fallback;
}

function formatUsd(amount: number): string {
  const n = Number.isFinite(amount) ? amount : 0;
  return `$${n.toFixed(n > 0 && n < 0.01 ? 3 : 2)}`;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function getDateBucket(iso: string): "Today" | "Yesterday" | "Older" {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Older";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const t = d.getTime();
  if (t >= startOfToday) return "Today";
  if (t >= startOfYesterday) return "Yesterday";
  return "Older";
}

function buildPreviewIframeUrl(baseUrl: string, route: string, previewToken: string): string {
  const cleanRoute = route.startsWith("/") ? route : `/${route}`;
  try {
    const parsed = new URL(baseUrl || "/", window.location.origin);
    const routeUrl = new URL(cleanRoute, parsed.origin);
    const merged = new URLSearchParams(parsed.search);
    routeUrl.searchParams.forEach((v, k) => merged.set(k, v));
    if (previewToken && !merged.has("__aloha_preview_token")) {
      merged.set("__aloha_preview_token", previewToken);
    }
    routeUrl.search = merged.toString();
    return routeUrl.toString();
  } catch {
    return cleanRoute;
  }
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ==================== APPLICATION STATE ====================

type PrimaryTab = "design" | "data" | "history" | "settings";
type DataSubTab = "users" | "tables" | "mail" | "ops";
type ExpertSubTab = "files" | "diff" | "logs";
type ViewportMode = "desktop" | "tablet" | "mobile";

interface ToastItem {
  id: number;
  kind: "info" | "success" | "warning" | "danger";
  message: string;
}

type ModalState =
  | { kind: "none" }
  | { kind: "onboarding"; step: 1 | 2 | 3 }
  | { kind: "agy_login" }
  | { kind: "cli_terminal"; preset: TerminalPresetId }
  | { kind: "restore"; checkpoint: CheckpointSummary }
  | { kind: "create_user" }
  | { kind: "reset_password"; user: AppUserSummary }
  | { kind: "delete_user"; user: AppUserSummary }
  | { kind: "add_row"; table: TableSchemaInfo }
  | { kind: "import_csv"; table: string }
  | { kind: "test_mail" }
  | { kind: "simulate_inbound_mail" }
  | { kind: "ai_profile"; mode: "export" | "import"; exportedText: string };

interface AgyStatusInfo {
  installed: boolean;
  authenticated: boolean;
  version: string | null;
  detail: string;
}

interface StudioState {
  phase: "loading" | "unauthenticated" | "error" | "ready";
  authError: AuthErrorDetails | null;
  loadError: string | null;
  studioTheme: "light" | "dark";
  wsState: StudioWsConnectionState;

  bootstrap: StudioBootstrapPayload | null;
  activeTab: PrimaryTab;
  dataSubTab: DataSubTab;

  // Design & Preview
  mobilePane: "chat" | "preview" | "tests";
  mobilePreviewUnread: boolean;
  viewport: ViewportMode;
  previewRoute: string;
  previewPersona: PreviewPersona;
  previewNonce: number;
  pickerEnabled: boolean;
  selectedElement: SelectedElementContext | null;
  chatPending: boolean;
  activeRunId: string | null;
  healthPopoverOpen: boolean;

  // Appearance Drawer
  appearanceOpen: boolean;
  draftTheme: ThemeTokens;
  appearanceSaving: boolean;

  // Data, Users & Mail
  dataLoaded: boolean;
  dataLoading: boolean;
  tables: TableSchemaInfo[];
  selectedTable: string;
  tableSearch: string;
  tableRows: Record<string, unknown>[];
  tableTotal: number;
  editingRowPk: string | null;
  editingRowDraft: Record<string, string>;
  users: AppUserSummary[];
  userSearch: string;
  mailLogs: MailLogRecord[];

  // Settings drafts
  draftSitePassword: string;
  draftSecretName: string;
  draftSecretValue: string;
  installingCliId: string | null;

  // Kernbox Persistent Terminal Workbench (v0.3.0)
  wbSessions: TerminalSessionSummary[];
  wbActiveSessionId: string;
  wbAttachedUrl: string | null;
  wbUploadingImage: boolean;

  // Skills & Guide Drawers
  skillsDrawerOpen: boolean;
  skillsList: SkillSummary[];
  skillsHasAgentsMd: boolean;
  activeSkillSlug: string;
  activeSkillContent: string;
  skillsLoading: boolean;
  skillsSaving: boolean;
  guideDrawerOpen: boolean;
  healDrawerOpen: boolean;

  // Antigravity CLI & Legacy Modal Terminal
  agyStatus: AgyStatusInfo | null;
  agyStatusLoading: boolean;
  agyLoginSessionId: string | null;
  agyLoginUrl: string | null;
  agyLoginOutput: string;
  agyLoginBusy: boolean;
  agyLoginError: string | null;
  terminalPreset: TerminalPresetId;
  terminalLabel: string;
  terminalRunning: boolean;
  terminalOutput: string;
  terminalUrl: string | null;
  terminalError: string | null;

  // Onboarding drafts
  obAdapter: AgentAdapterId;
  obProvider: AgentConfig["provider"];
  obApiKey: string;
  obSiteName: string;
  obStarterId: string;
  obIdea: string;
  obAccessMode: AccessMode;
  obMailEnabled: boolean;
  obSubmitting: boolean;

  // Expert Mode Drawer
  expertOpen: boolean;
  expertTab: ExpertSubTab;
  files: AppFileEntry[];
  filesLoaded: boolean;
  activeFilePath: string;
  activeFileContent: string;
  activeFileDirty: boolean;
  fileSaving: boolean;
  gateResult: LuaGateResult | null;
  diffSha: string;
  diffText: string;
  diffLoading: boolean;
  cliLogs: string[];
  errorEvents: ErrorEventRecord[];
  drillRunning: boolean;

  // Modal & Toasts
  modal: ModalState;
  toasts: ToastItem[];
}

const savedStudioTheme = localStorage.getItem("aloha_studio_theme") === "dark" ? "dark" : "light";

const state: StudioState = {
  phase: "loading",
  authError: null,
  loadError: null,
  studioTheme: savedStudioTheme,
  wsState: "closed",

  bootstrap: null,
  activeTab: "design",
  dataSubTab: "users",

  mobilePane: "chat",
  mobilePreviewUnread: false,
  viewport: "desktop",
  previewRoute: "/",
  previewPersona: "guest",
  previewNonce: 0,
  pickerEnabled: false,
  selectedElement: null,
  chatPending: false,
  activeRunId: null,
  healthPopoverOpen: false,

  appearanceOpen: false,
  draftTheme: normalizeThemeTokens(THEME_PRESETS.clean),
  appearanceSaving: false,

  dataLoaded: false,
  dataLoading: false,
  tables: [],
  selectedTable: "",
  tableSearch: "",
  tableRows: [],
  tableTotal: 0,
  editingRowPk: null,
  editingRowDraft: {},
  users: [],
  userSearch: "",
  mailLogs: [],

  draftSitePassword: "",
  draftSecretName: "",
  draftSecretValue: "",
  installingCliId: null,

  wbSessions: [{ id: "main", title: "Shell 1", preset: "shell", running: false, createdAt: "" }],
  wbActiveSessionId: "main",
  wbAttachedUrl: null,
  wbUploadingImage: false,

  skillsDrawerOpen: false,
  skillsList: [],
  skillsHasAgentsMd: false,
  activeSkillSlug: "__agents__",
  activeSkillContent: "",
  skillsLoading: false,
  skillsSaving: false,
  guideDrawerOpen: false,
  healDrawerOpen: false,

  agyStatus: null,
  agyStatusLoading: false,
  agyLoginSessionId: null,
  agyLoginUrl: null,
  agyLoginOutput: "",
  agyLoginBusy: false,
  agyLoginError: null,
  terminalPreset: "agy-login",
  terminalLabel: "agy login --no-browser",
  terminalRunning: false,
  terminalOutput: "",
  terminalUrl: null,
  terminalError: null,

  obAdapter: "antigravity",
  obProvider: "gemini",
  obApiKey: "",
  obSiteName: "My ALOHA Site",
  obStarterId: "blank",
  obIdea: "",
  obAccessMode: "only_me",
  obMailEnabled: false,
  obSubmitting: false,

  expertOpen: false,
  expertTab: "files",
  files: [],
  filesLoaded: false,
  activeFilePath: "",
  activeFileContent: "",
  activeFileDirty: false,
  fileSaving: false,
  gateResult: null,
  diffSha: "",
  diffText: "",
  diffLoading: false,
  cliLogs: [],
  errorEvents: [],
  drillRunning: false,

  modal: { kind: "none" },
  toasts: []
};

document.documentElement.setAttribute("data-studio-theme", state.studioTheme);

let nextToastId = 1;
let wsClient: StudioSocketClient | null = null;
let lastPreviewIframeSrc = "";

function addToast(message: string, kind: ToastItem["kind"] = "info"): void {
  const id = nextToastId++;
  state.toasts.push({ id, kind, message });
  renderToasts();
  window.setTimeout(() => {
    state.toasts = state.toasts.filter((t) => t.id !== id);
    renderToasts();
  }, 4200);
}

// ==================== IFRAME POSTMESSAGE BRIDGE ====================

function getPreviewIframe(): HTMLIFrameElement | null {
  return document.getElementById("preview-iframe") as HTMLIFrameElement | null;
}

function getExpectedLiveOrigin(): string | null {
  const liveUrl = state.bootstrap?.liveUrl;
  if (!liveUrl) return null;
  try {
    const parsed = new URL(liveUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin === "null" ? null : parsed.origin;
  } catch {
    return null;
  }
}

function postToPreviewIframe(payload: unknown): void {
  const iframe = getPreviewIframe();
  const expectedOrigin = getExpectedLiveOrigin();
  if (!iframe?.contentWindow || expectedOrigin === null) return;
  try {
    iframe.contentWindow.postMessage(payload, expectedOrigin);
  } catch {
    // ignore cross-origin postMessage errors if frame is navigating
  }
}

let textMode = false;
function sendPickerStateToIframe(): void {
  postToPreviewIframe({
    type: "aloha:toggle-picker",
    enabled: state.pickerEnabled, textMode
  });
}

function sendLiveThemeToIframe(tokens: ThemeTokens): void {
  postToPreviewIframe({
    type: "aloha:preview-theme",
    tokens,
    css: renderThemeCss(tokens)
  });
}

let previewHealthRequest = 0;

async function showPreviewStatus(): Promise<void> {
  const banner = document.getElementById("preview-status");
  if (!banner) return;
  const request = ++previewHealthRequest;
  let message = "";
  try {
    const response = await fetch("/health", { cache: "no-store", signal: AbortSignal.timeout(10000) });
    const health = await response.json();
    if (health.openrestyPreview !== true) {
      message = "Preview unavailable. Wait a few seconds, then choose Reload preview.";
    }
  } catch {
    message = "Could not check the preview. Check your connection and reload the preview.";
  }
  if (request !== previewHealthRequest) return;
  banner.hidden = !message;
  banner.textContent = message;
}

function reloadPreviewIframe(): void {
  state.previewNonce += 1;
  syncPreviewIframeSrc(true);
}

function setPreviewRoute(route: string): void {
  state.previewRoute = route;
  const input = document.getElementById("preview-route-input") as HTMLInputElement | null;
  if (input && document.activeElement !== input) input.value = route;
}

function syncPreviewIframeSrc(forceReload = false): void {
  const iframe = getPreviewIframe();
  const b = state.bootstrap;
  if (!iframe || !b) return;
  const target = buildPreviewIframeUrl(b.previewUrl, state.previewRoute, b.previewToken);
  const urlWithNonce = forceReload
    ? `${target}${target.includes("?") ? "&" : "?"}_r=${state.previewNonce}`
    : target;

  if (forceReload || lastPreviewIframeSrc !== target) {
    lastPreviewIframeSrc = target;
    iframe.src = urlWithNonce;
  }
}

function extractSelectedElement(raw: unknown): SelectedElementContext | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const source =
    typeof obj.element === "object" && obj.element !== null
      ? (obj.element as Record<string, unknown>)
      : obj;

  const label = typeof source.label === "string" ? source.label.trim() : "";
  const selector = typeof source.selector === "string" ? source.selector.trim() : "";
  if (!label && !selector) return null;

  return {
    label: label || selector || "Selected Element",
    selector: selector || "*",
    route: typeof source.route === "string" && source.route.trim() ? source.route.trim() : state.previewRoute,
    tagName: typeof source.tagName === "string" ? source.tagName : "div",
    textSnippet: typeof source.textSnippet === "string" ? source.textSnippet.slice(0, 180) : "",
    htmlSnippet: typeof source.htmlSnippet === "string" ? source.htmlSnippet.slice(0, 400) : ""
  };
}

window.addEventListener("message", (event: MessageEvent) => {
  const iframe = getPreviewIframe();
  if (!iframe || event.source !== iframe.contentWindow) return;
  const expectedOrigin = getExpectedLiveOrigin();
  if (expectedOrigin === null || event.origin !== expectedOrigin) return;
  if (typeof event.data !== "object" || event.data === null) return;
  const data = event.data as Record<string, unknown>;

  if (data.type === "aloha:text" && textMode && canEdit()) {
    if (!data.selection) {
      addToast("Select a single heading, label or paragraph. For mixed content use Pick Element.");
      return;
    }
    textMode=false;
    sendPickerStateToIframe();
    renderPreviewToolbar();
    openTextEditor(iframe,data.selection,state.bootstrap?.checkpoints[0]?.sha || "",()=>{
      addToast("Saved in the draft. Review it before publishing.","success");
      syncPreviewIframeSrc(true);
    });
    return;
  }
  if (data.type === "aloha:element-selected") {
    if (!state.pickerEnabled) return;
    const selected = extractSelectedElement(data);
    if (!selected) return;
    state.selectedElement = selected;
    state.pickerEnabled = false;
    sendPickerStateToIframe();

    if (phoneLayout.matches) {
      state.mobilePane = "chat";
      renderMobilePaneSwitch();
    }
    renderPreviewToolbar();

    if (phoneLayout.matches) setTerminal(false);
    renderComposerSelectionChip();
    document.getElementById("chat-input")?.focus();
    return;
  }

  if (data.type === "aloha:route-changed" && typeof data.route === "string") {
    setPreviewRoute(data.route);
    return;
  }

  if (data.type === "aloha:ready") {
    if (state.pickerEnabled || textMode) {
      sendPickerStateToIframe();
    }
    if (state.appearanceOpen) {
      sendLiveThemeToIframe(state.draftTheme);
    }
  }
});

// ==================== BOOTSTRAP & WEBSOCKET ====================

async function loadBootstrap(): Promise<void> {
  state.phase = "loading";
  state.authError = null;
  state.loadError = null;
  renderRoot();

  try {
    const payload = await studioApi.bootstrap();
    applyBootstrapPayload(payload);
    state.phase = "ready";
    renderRoot();
    connectWebSocket();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      state.phase = "unauthenticated";
      state.authError = (err.details as AuthErrorDetails | null) ?? {};
      wsClient?.disconnect();
      renderRoot();
      return;
    }
    state.phase = "error";
    state.loadError = err instanceof Error ? err.message : "Failed to connect to ALOHA Studio.";
    renderRoot();
  }
}

function applyBootstrapPayload(payload: StudioBootstrapPayload): void {
  state.bootstrap = payload;
  state.errorEvents = payload.errorEvents ?? [];
  state.draftTheme = normalizeThemeTokens(payload.theme);
}

// A backgrounded phone can miss the final WebSocket event. Reconcile just
// the guard state without rebuilding editors or reconnecting terminals.
let refreshingGuard = false;
async function refreshGuard() {
  const b = state.bootstrap;
  if (!b || document.hidden || refreshingGuard) return;
  const previous = b.health;
  const lastCard = b.cards.at(-1)?.id;
  refreshingGuard = true;
  try {
    const update = await requestJson<Pick<StudioBootstrapPayload, "health" | "cards" | "errorEvents">>(
      "/api/guard/status", {cache:"no-store",signal:AbortSignal.timeout(8000)});
    if (state.bootstrap !== b || b.health !== previous || b.cards.at(-1)?.id !== lastCard) return;
    if (JSON.stringify(previous) === JSON.stringify(update.health) && lastCard === update.cards.at(-1)?.id &&
        JSON.stringify(state.errorEvents) === JSON.stringify(update.errorEvents)) return;
    b.health = update.health;
    b.cards = update.cards;
    state.errorEvents = update.errorEvents ?? [];
    renderTopbar();
    if (state.healDrawerOpen) renderSideDrawer();
  } catch {
    // A disconnected client must never infer a passing review.
  } finally {
    refreshingGuard = false;
  }
}

document.addEventListener("visibilitychange", () => { if (!document.hidden) void refreshGuard(); });
window.addEventListener("pageshow", e => { if (e.persisted) void refreshGuard(); });
window.setInterval(() => {
  if (state.bootstrap?.health.state === "reviewing") void refreshGuard();
}, 12000);

function connectionLabel(status: StudioWsConnectionState): string {
  return status === "open" ? "Studio connected" : status === "connecting" ? "Connecting…" : "Studio disconnected";
}

function connectWebSocket(): void {
  if (!wsClient) {
    wsClient = new StudioSocketClient(handleWsEvent, (connState) => {
      state.wsState = connState;
      const label = document.getElementById("studio-connection");
      if (label) label.textContent = connectionLabel(connState);
      const dot = document.getElementById("ws-status-dot");
      if (dot) {
        dot.className = `ws-dot is-${connState}`;
        dot.title = `Realtime connection: ${connState}`;
      }
      if (connState === "open") void refreshGuard();
      if (connState === "open" && state.activeTab === "design" && isStudioAdmin() && wbXterm) {
        attachWorkbenchSession(state.wbActiveSessionId);
      }
    });
  }
  wsClient.connect();
}

function isStudioAdmin(): boolean {
  const role = state.bootstrap?.user?.role;
  return !role || role === "admin";
}

function upsertById<T extends { id: string }>(arr: T[], item: T): T[] {
  const idx = arr.findIndex((x) => x.id === item.id);
  if (idx >= 0) {
    const copy = arr.slice();
    copy[idx] = item;
    return copy;
  }
  return [...arr, item];
}

function handleWsEvent(event: StudioWsEvent): void {
  const b = state.bootstrap;
  if (!b) return;

  switch (event.type) {
    case "checks_changed":
      void checks.refresh();
      break;
    case "bootstrap":
      applyBootstrapPayload(event.bootstrap);
      renderRoot();
      break;
    case "health": {
      const prevState = b.health.state;
      b.health = event.health;
      renderPreviewChrome();
      renderTopbar();
      if (state.healDrawerOpen) renderSideDrawer();
      if (
        prevState !== event.health.state &&
        (event.health.state === "healing" || event.health.state === "rolled_back" || event.health.state === "error")
      ) {
        addToast(
          event.health.state === "healing"
            ? "Self-healing triggered — click the Health pill to watch live logs."
            : event.health.state === "rolled_back"
              ? "Auto-rollback triggered to keep your live site healthy."
              : "Runtime issue detected — open Self-Healing Log for details.",
          event.health.state === "healing" ? "warning" : "danger"
        );
      }
      break;
    }
    case "budget":
      b.budget = event.budget;
      renderTopbar();
      break;
    case "config":
      b.config = event.config;
      paintChatStatus();
      renderTopbar();
      renderPreviewToolbar();
      renderPreviewChrome();
      if (state.activeTab === "settings" || state.activeTab === "history") renderMainBody();
      break;
    case "theme":
      b.theme = normalizeThemeTokens(event.theme);
      if (!state.appearanceOpen) {
        state.draftTheme = b.theme;
      }
      renderPreviewChrome();
      break;
    case "card":
      b.cards = upsertById(b.cards, event.card);
      if (state.healDrawerOpen) renderSideDrawer();
      if (state.expertOpen && state.expertTab === "logs") renderExpertBody();
      break;
    case "chat":
      b.messages = upsertById(b.messages, event.message);
      renderChatFeed();
      if (event.message.role === "assistant") {
        state.chatPending = false;
        state.activeRunId = null;
        paintChatStatus();
      }
      break;
    case "approval_updated":
      b.pendingApprovals = event.approvals;
      renderApprovalBanner();
      break;
    case "cron_run":
      if (state.activeTab === "data" && state.dataSubTab === "ops") {
        renderMainBody();
      }
      break;
    case "checkpoint": {
      if (event.checkpoint.isPublished && b.config.publishedCommitSha !== event.checkpoint.sha) {
        b.config.lastGoodCommitSha = b.config.publishedCommitSha;
        b.config.publishedCommitSha = event.checkpoint.sha;
      }
      const exists = b.checkpoints.some((c) => c.sha === event.checkpoint.sha);
      b.checkpoints = exists
        ? b.checkpoints.map((c) => (c.sha === event.checkpoint.sha ? event.checkpoint : c))
        : [event.checkpoint, ...b.checkpoints];
      renderPreviewChrome();
      if (b.checkpoints.length > 1) {
        document.getElementById("btn-setup")?.remove();
        if (!b.messages.length) renderChatFeed();
      }
      if (state.activeTab === "history") renderMainBody();
      break;
    }
    case "cli": {
      const prefix = event.stream === "stderr" ? "[stderr] " : "";
      state.cliLogs.push(`${prefix}${event.line}`);
      if (state.cliLogs.length > 500) {
        state.cliLogs = state.cliLogs.slice(-400);
      }
      if (state.expertOpen && state.expertTab === "logs") {
        const streamEl = document.getElementById("expert-cli-stream");
        if (streamEl) {
          streamEl.textContent = state.cliLogs.join("\n");
          streamEl.scrollTop = streamEl.scrollHeight;
        }
      }
      if (state.healDrawerOpen) {
        const healStream = document.getElementById("heal-cli-stream");
        if (healStream) {
          healStream.textContent = state.cliLogs.slice(-120).join("\n");
          healStream.scrollTop = healStream.scrollHeight;
        }
      }
      break;
    }
    case "run_start":
      void checks.refresh();
      state.activeRunId = event.runId || "active";
      state.chatPending = true;
      renderPreviewChrome();
      paintChatStatus();
      break;
    case "run_end":
      void checks.refresh();
      state.activeRunId = null;
      state.chatPending = false;
      renderPreviewChrome();
      paintChatStatus();
      if (state.mobilePane === "chat" && phoneLayout.matches) {
        state.mobilePreviewUnread = true;
        renderMobilePaneSwitch();
      }
      break;
    case "preview_reload":
      if (event.route) setPreviewRoute(event.route);
      if (state.mobilePane === "chat" && phoneLayout.matches) {
        state.mobilePreviewUnread = true;
        renderMobilePaneSwitch();
      }
      reloadPreviewIframe();
      break;
    case "error_event": {
      const idx = state.errorEvents.findIndex((e) => e.id === event.event.id);
      if (idx >= 0) {
        state.errorEvents[idx] = event.event;
      } else {
        state.errorEvents.unshift(event.event);
      }
      if (state.healDrawerOpen) renderSideDrawer();
      if (state.expertOpen && state.expertTab === "logs") renderExpertBody();
      break;
    }
    case "mail":
      state.mailLogs = upsertById([event.mail, ...state.mailLogs.filter((m) => m.id !== event.mail.id)], event.mail);
      if (state.activeTab === "data" && state.dataSubTab === "mail") {
        renderMainBody();
      }
      break;
    case "terminal:review":
      if (event.sessionId !== state.wbActiveSessionId) break;
      if (!event.proposal.files.length) addToast("No source changes to apply.", "info");
      else showGuestReview(event.proposal,event.blocked,closeGuest => {
        wsClient?.send({type:"terminal:apply",sessionId:event.sessionId,id:event.proposal.id,closeGuest});
      });
      break;
    case "terminal:review-error":
      addToast(event.error,"danger");
      break;
    case "terminal:applied":
      if (event.closed && event.sessionId === state.wbActiveSessionId) attachWorkbenchSession("main");
      addToast(event.count + " file(s) applied to the draft. Check the preview.", "success");
      break;
    case "terminal:attached": {
      if (event.sessionId !== state.wbActiveSessionId) break;
      wbAttaching = false;
      state.wbActiveSessionId = event.sessionId;
      state.wbAttachedUrl = event.url;
      if (event.sessions.length > 0) {
        state.wbSessions = event.sessions;
      }
      if (wbXterm) {
        wbXterm.reset();
        if (event.scrollback) {
          wbXterm.write(event.scrollback);
        }
        if (terminalOpen && !phoneLayout.matches && document.activeElement?.id !== "chat-input") wbXterm.focus();
      }
      renderWorkbenchTabs();
      renderWorkbenchUrlBanner();
      break;
    }
    case "terminal:list": {
      if (event.sessions.length > 0) {
        state.wbSessions = event.sessions;
      }
      renderWorkbenchTabs();
      break;
    }
    case "terminal:started":
      state.terminalRunning = true;
      state.terminalLabel = event.label || event.preset;
      state.terminalError = null;
      updateTerminalChromeInPlace();
      if (activeXterm) activeXterm.focus();
      break;
    case "terminal:data": {
      if (event.sessionId) {
        if (event.sessionId === state.wbActiveSessionId && wbXterm) {
          wbXterm.write(event.data);
        }
      } else if (activeXterm) {
        activeXterm.write(event.data);
      } else {
        state.terminalOutput = (state.terminalOutput + event.data).slice(-48_000);
      }
      break;
    }
    case "terminal:url":
      if (event.sessionId) {
        if (event.sessionId === state.wbActiveSessionId) {
          state.wbAttachedUrl = event.url;
          renderWorkbenchUrlBanner();
        }
      } else {
        state.terminalUrl = event.url;
        updateTerminalChromeInPlace();
      }
      break;
    case "terminal:exit":
      if (event.sessionId) {
        state.wbSessions = state.wbSessions.map((s) =>
          s.id === event.sessionId ? { ...s, running: false } : s
        );
        if (event.sessionId === state.wbActiveSessionId && wbXterm) {
          if (guestAgent(event.sessionId)) {
            state.wbAttachedUrl = null;
            renderWorkbenchUrlBanner();
            wbXterm.reset();
            wbXterm.writeln("Guest closed. Sign-in and temporary files discarded. Return to Shell to start again.");
          } else wbXterm.writeln(`\r\n\x1b[90m[Shell exited with code ${event.exitCode}. Click Restart or press Enter.]\x1b[0m`);
        }
        renderWorkbenchTabs();
      } else {
        state.terminalRunning = false;
        if (activeXterm) {
          activeXterm.writeln(`\r\n\x1b[90m[Process exited with code ${event.exitCode}]\x1b[0m`);
        }
        updateTerminalChromeInPlace();
        void refreshAgyStatus();
      }
      break;
    case "terminal:error":
      if (event.sessionId) {
        if (guestAgent(event.sessionId) && event.sessionId === state.wbActiveSessionId) {
          addToast(event.error,"danger");
          wbXterm?.reset();
          wbXterm?.writeln("Guest unavailable. Return to Shell to try again.");
          break;
        }
        if (event.sessionId === "sandbox" && state.wbActiveSessionId === "sandbox") {
          wbAttaching = true;
          wbXterm?.reset();
          wbXterm?.writeln("Offline shell unavailable. Select Back to Shell to return.");
          addToast(event.error, "danger");
          renderWorkbenchTabs();
          break;
        }
        if (event.sessionId === state.wbActiveSessionId && wbXterm) {
          wbXterm.writeln(`\r\n\x1b[31m[Error] ${event.error}\x1b[0m`);
        }
      } else {
        state.terminalRunning = false;
        state.terminalError = event.error;
        if (activeXterm) {
          activeXterm.writeln(`\r\n\x1b[31m[Error] ${event.error}\x1b[0m`);
        }
        updateTerminalChromeInPlace();
      }
      break;
  }
}

let wbAttaching = false;
let wbXterm: XTerm | null = null;
let wbFitAddon: FitAddon | null = null;
let wbResizeObserver: ResizeObserver | null = null;

function disposeWorkbenchXterm(): void {
  if (wbResizeObserver) {
    wbResizeObserver.disconnect();
    wbResizeObserver = null;
  }
  if (wbXterm) {
    wbXterm.dispose();
    wbXterm = null;
  }
  wbFitAddon = null;
}

function attachWorkbenchSession(sessionId: string, label?: string, startAgent?:GuestAgent): void {
  if (!isStudioAdmin()) return;
  const agent = guestAgent(sessionId);
  state.wbAttachedUrl = null;
  renderWorkbenchUrlBanner();
  if (agent || guestAgent(state.wbActiveSessionId) || sessionId === "sandbox" || state.wbActiveSessionId === "sandbox") {
    wbAttaching = true;
    wbXterm?.reset();
    wbXterm?.writeln(agent ? "Preparing " + guestAgents[agent].label + " in Debian… First download can take a few minutes." : sessionId === "sandbox" ? "Opening offline copy…" : "Connecting to shell…");
  }
  state.wbActiveSessionId = sessionId;
  renderWorkbenchTabs();
  const cols = wbXterm?.cols || 84;
  const rows = wbXterm?.rows || 28;
  wsClient?.send({
    type: "terminal:attach", startAgent,
    sessionId,
    ...(label ? { title: label } : {}),
    cols,
    rows
  });
}

function sendWorkbenchInput(data: string): void {
  if (!data || !isStudioAdmin() || wbAttaching) return;
  const session = state.wbSessions.find(s => s.id === state.wbActiveSessionId);
  if (session && !session.running && data === "\r") {
    attachWorkbenchSession(session.id, session.title);
    return;
  }
  wsClient?.send({
    type: "terminal:input",
    sessionId: state.wbActiveSessionId,
    data
  });
}

function mountWorkbenchTerminal(): void {
  const container = document.getElementById("workbench-xterm");
  if (!container) return;
  if (!isStudioAdmin()) {
    disposeWorkbenchXterm();
    const role = state.bootstrap?.user?.role || "viewer";
    const desc =
      role === "editor"
        ? "You are signed in as a Studio Editor. You can inspect Preview, edit code in the Code drawer, and run draft checks; interactive shell access requires Studio Admin."
        : "You are signed in as a Studio Viewer (read-only). You can inspect the Preview, Data & Mail, and History; editing, publishing, and shell access require a higher role.";
    container.innerHTML = `
      <div id="workbench-role-notice" class="workbench-role-notice">
        <span class="role-pill">${escapeHtml(role)}</span>
        <h3>Shell terminal requires Studio Admin</h3>
        <p>${escapeHtml(desc)}</p>
        <div class="ops-inline-actions">
          <button type="button" class="btn btn-sm" id="btn-role-open-code">Open Code viewer</button>
          <button type="button" class="btn btn-sm" id="btn-role-open-preview">View Preview</button>
        </div>
      </div>
    `;
    document.getElementById("btn-role-open-code")?.addEventListener("click", () => {
      void toggleExpertDrawer();
    });
    document.getElementById("btn-role-open-preview")?.addEventListener("click", () => {
      state.mobilePane = "preview";
      renderMobilePaneSwitch();
    });
    return;
  }
  if (wbXterm && container.querySelector(".xterm")) {
    try {
      wbFitAddon?.fit();
    } catch {
      // ignore transient resize error
    }
    return;
  }
  disposeWorkbenchXterm();
  container.innerHTML = "";
  const term = new XTerm({
    cursorBlink: true,
    fontSize: 12.5,
    lineHeight: 1.35,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
    scrollback: 6000,
    theme: {
      background: "#151412",
      foreground: "#ece8e0",
      cursor: "#2dd4bf",
      selectionBackground: "rgba(45, 212, 191, 0.25)",
      black: "#1c1917",
      red: "#f87171",
      green: "#34d399",
      yellow: "#fbbf24",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#2dd4bf",
      white: "#f5f2ec"
    }
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(container);
  enableTerminalTouch(term, container);
  try {
    fitAddon.fit();
  } catch {
    // ignore before layout settles
  }

  term.onData((data) => {
    sendWorkbenchInput(data);
  });

  const ro = new ResizeObserver(() => {
    if (!wbFitAddon || !wbXterm || !container.clientWidth || !container.clientHeight) return;
    try {
      wbFitAddon.fit();
      wsClient?.send({
        type: "terminal:resize",
        sessionId: state.wbActiveSessionId,
        cols: wbXterm.cols,
        rows: wbXterm.rows
      });
    } catch {
      // ignore
    }
  });
  ro.observe(container);

  wbXterm = term;
  wbFitAddon = fitAddon;
  wbResizeObserver = ro;

  if (state.wsState === "open") {
    attachWorkbenchSession(state.wbActiveSessionId);
  }
}

async function uploadAndInjectImage(file: File): Promise<void> {
  if (guestAgent(state.wbActiveSessionId) || state.wbActiveSessionId === "sandbox")
    return addToast("Image upload is available in connected shells only.", "info");
  if (!file.type.startsWith("image/")) {
    addToast("Only image files (PNG, JPEG, WebP, GIF) can be dropped here.", "warning");
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    addToast("Image exceeds 8 MB limit.", "warning");
    return;
  }
  state.wbUploadingImage = true;
  try {
    const dataUrl = await new Promise<string>((resolvePromise, rejectPromise) => {
      const reader = new FileReader();
      reader.onload = () => resolvePromise(String(reader.result || ""));
      reader.onerror = () => rejectPromise(new Error("Failed to read image file."));
      reader.readAsDataURL(file);
    });
    const base64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : dataUrl;
    const res = await studioApi.uploadWorkspaceImage({
      filename: file.name || "pasted-image.png",
      mimeType: file.type || "image/png",
      dataBase64: base64
    });
    if (guestAgent(state.wbActiveSessionId) || state.wbActiveSessionId === "sandbox") return;
    sendWorkbenchInput(`@${res.relativePath} `);
    wbXterm?.focus();
    addToast(`Uploaded & inserted @${res.relativePath}`, "success");
  } catch (err) {
    addToast(err instanceof Error ? err.message : "Image upload failed.", "danger");
  } finally {
    state.wbUploadingImage = false;
  }
}

let activeXterm: XTerm | null = null;
let activeFitAddon: FitAddon | null = null;
let activeTermResizeObserver: ResizeObserver | null = null;

function disposeXterm(): void {
  if (activeTermResizeObserver) {
    activeTermResizeObserver.disconnect();
    activeTermResizeObserver = null;
  }
  if (activeXterm) {
    activeXterm.dispose();
    activeXterm = null;
  }
  activeFitAddon = null;
}

function updateTerminalChromeInPlace(): void {
  const statusEl = document.getElementById("cli-terminal-status");
  if (statusEl) {
    statusEl.className = `pill ${state.terminalRunning ? "pill-success" : ""}`;
    statusEl.textContent = state.terminalRunning ? "Running" : "Stopped";
  }
  const urlWrap = document.getElementById("cli-terminal-url-slot");
  if (urlWrap) {
    const safeDetectedUrl = state.terminalUrl ? safeUrl(state.terminalUrl, "") : "";
    urlWrap.innerHTML = safeDetectedUrl
      ? `
        <div class="terminal-url-banner">
          <span style="font-weight:500;">Sign-in URL detected:</span>
          <a href="${escapeHtml(safeDetectedUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">
            ${icon("external-link", 12)}
            <span>Open in Browser</span>
          </a>
        </div>
      `
      : "";
  }
  document.querySelectorAll<HTMLButtonElement>("[data-term-preset]").forEach((btn) => {
    const isCurrent = btn.dataset.termPreset === state.terminalPreset;
    btn.classList.toggle("btn-primary", isCurrent);
  });
}

async function refreshAgyStatus(): Promise<void> {
  if (state.agyStatusLoading) return;
  state.agyStatusLoading = true;
  try {
    state.agyStatus = await studioApi.agyStatus();
  } catch {
    // ignore transient status probe errors
  } finally {
    state.agyStatusLoading = false;
    if (state.activeTab === "settings") renderMainBody();
    if (state.modal.kind === "agy_login") renderModal();
  }
}

function openCliTerminal(preset: TerminalPresetId = "agy-login"): void {
  state.terminalPreset = preset;
  state.terminalOutput = "";
  state.terminalUrl = null;
  state.terminalError = null;
  state.terminalRunning = false;
  state.modal = { kind: "cli_terminal", preset };
  renderModal();
  startCliTerminalPreset(preset);
}

function startCliTerminalPreset(preset: TerminalPresetId): void {
  state.terminalPreset = preset;
  state.terminalOutput = "";
  state.terminalUrl = null;
  state.terminalError = null;
  state.terminalRunning = false;
  if (state.modal.kind === "cli_terminal") {
    state.modal = { kind: "cli_terminal", preset };
  }
  if (activeXterm) {
    activeXterm.reset();
    activeXterm.writeln(`\x1b[90mStarting ${preset} in isolated aloha-agent sandbox (UID 2001)…\x1b[0m`);
    activeXterm.focus();
  }
  updateTerminalChromeInPlace();
  const cols = activeXterm?.cols || 100;
  const rows = activeXterm?.rows || 26;
  const sent = wsClient?.send({ type: "terminal:start", preset, cols, rows });
  if (!sent && activeXterm) {
    activeXterm.writeln("\x1b[33mWebSocket is still connecting. Click Restart in a moment.\x1b[0m");
  }
}

function stopCliTerminal(): void {
  wsClient?.send({ type: "terminal:stop" });
  state.terminalRunning = false;
  disposeXterm();
}

// ==================== TOP-LEVEL RENDER ORCHESTRATION ====================

function getAppRoot(): HTMLElement {
  const el = document.getElementById("app");
  if (!el) throw new Error("Missing #app mount point");
  return el;
}

function renderRoot(): void {
  const app = getAppRoot();

  if (state.phase === "loading") {
    app.innerHTML = `
      <div class="boot-screen">
        <div class="boot-card">
          <div class="brand-mark" aria-hidden="true"></div>
          <div class="boot-title">ALOHA Studio</div>
          <div class="boot-subtitle">Connecting to your workspace…</div>
        </div>
      </div>
    `;
    return;
  }

  if (state.phase === "unauthenticated") {
    renderAuthScreen(app);
    return;
  }

  if (state.phase === "error") {
    app.innerHTML = `
      <div class="auth-screen">
        <div class="auth-card">
          <div class="brand-mark" aria-hidden="true"></div>
          <div>
            <h1 class="page-title">Could not load ALOHA Studio</h1>
            <p class="page-subtitle">${escapeHtml(state.loadError || "Unexpected server error")}</p>
          </div>
          <button id="btn-retry-bootstrap" class="btn btn-primary">
            ${icon("refresh", 14)}
            Retry Connection
          </button>
        </div>
      </div>
    `;
    document.getElementById("btn-retry-bootstrap")?.addEventListener("click", () => {
      void loadBootstrap();
    });
    return;
  }

  if (!document.getElementById("studio-workspace-shell")) {
    app.innerHTML = `
      <div id="studio-workspace-shell" class="studio-shell">
        <header id="topbar-root" class="topbar"></header>
        <div id="approval-banner-root"></div>
        <main id="main-root" class="studio-main"></main>
        <div id="drawer-root"></div>
        <div id="expert-root"></div>
        <div id="modal-root"></div>
        <div id="toast-root" class="toast-stack" aria-live="polite"></div>
      </div>
    `;
  }

  renderTopbar();
  renderApprovalBanner();
  renderMainBody();
  renderSideDrawer();
  renderExpertDrawer();
  renderModal();
  renderToasts();
}

function renderApprovalBanner(): void {
  const host = document.getElementById("approval-banner-root");
  const b = state.bootstrap;
  if (!host || !b) return;
  const approvals = b.pendingApprovals ?? [];
  const role = b.user.role ?? "admin";
  host.innerHTML = renderApprovalBannerHtml(approvals, role);
  bindApprovalBanner(
    host,
    (nextApprovals) => {
      b.pendingApprovals = nextApprovals;
      renderApprovalBanner();
    },
    (msg, tone) => addToast(msg, tone === "error" ? "danger" : tone ?? "info")
  );
}

// ==================== AUTH SIGN-IN SCREEN ====================

function renderAuthScreen(container: HTMLElement): void {
  const auth = state.authError ?? {};
  const oidcUrl = safeUrl(auth.oidcLoginUrl || "/auth/login", "/auth/login");
  const showOidc = auth.oidcEnabled === true || auth.authMode === "oidc";
  const showDev = auth.devLoginEnabled !== false;
  const owner = auth.standalone === true;

  container.innerHTML = `
    <div class="auth-screen">
      <div class="auth-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="brand-mark" aria-hidden="true"></div>
            <div>
              <h1 class="page-title" style="font-size:16px;">ALOHA Studio</h1>
              <p class="page-subtitle">Sign in to manage your live site</p>
            </div>
          </div>
          <button id="auth-theme-toggle" class="btn btn-ghost btn-icon" title="Toggle Studio theme" aria-label="Toggle Studio theme">
            ${icon(state.studioTheme === "dark" ? "sun" : "moon", 16)}
          </button>
        </div>

        ${auth.message ? `<div class="pill pill-warning">${icon("alert-triangle", 13)} ${escapeHtml(auth.message)}</div>` : ""}

        ${
          showOidc
            ? `
          <a href="${escapeHtml(oidcUrl)}" class="btn btn-primary" style="width:100%;padding:9px 14px;">
            ${icon("shield", 15)}
            Sign in with Cloudron
          </a>
        `
            : ""
        }

        ${
          showOidc && showDev
            ? `<div style="text-align:center;font-size:11.5px;color:var(--ink-muted);">or local development sign-in</div>`
            : ""
        }

        ${
          showDev
            ? `
          <form id="dev-login-form" style="display:flex;flex-direction:column;gap:12px;">
            <label class="field">
              <span class="field-label">Username</span>
              <input id="dev-username" class="input" type="text" value="admin" ${owner ? "readonly" : ""} required autocomplete="username" />
            </label>
            <label class="field" ${owner ? 'style="display:none"' : ""}>
              <span class="field-label">Display Name</span>
              <input id="dev-name" class="input" type="text" value="Studio Owner" autocomplete="name" />
            </label>
            <label class="field">
              <span class="field-label">${owner ? "Owner password" : "Password / Dev Token (if configured)"}</span>
              <input id="dev-password" class="input" type="password" ${owner ? 'required placeholder="Enter the server-generated password"' : 'placeholder="Optional in local dev"'} autocomplete="current-password" />
            </label>
            <div id="dev-login-error" class="pill pill-danger" style="display:none;"></div>
            <button id="dev-login-submit" type="submit" class="btn ${showOidc ? "" : "btn-primary"}" style="width:100%;padding:9px 14px;">
              ${icon("key", 14)}
              Sign In to Studio
            </button>
          </form>
        `
            : ""
        }
      </div>
    </div>
  `;

  document.getElementById("auth-theme-toggle")?.addEventListener("click", toggleStudioTheme);
  document.getElementById("dev-login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = (document.getElementById("dev-username") as HTMLInputElement).value.trim() || "admin";
    const name = (document.getElementById("dev-name") as HTMLInputElement).value.trim() || username;
    const password = (document.getElementById("dev-password") as HTMLInputElement).value;
    const errEl = document.getElementById("dev-login-error") as HTMLElement;
    const submitBtn = document.getElementById("dev-login-submit") as HTMLButtonElement;

    errEl.style.display = "none";
    submitBtn.disabled = true;
    try {
      await studioApi.devLogin({ username, name, password: password || undefined });
      await loadBootstrap();
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : "Sign-in failed.";
      errEl.style.display = "inline-flex";
      submitBtn.disabled = false;
    }
  });
}

// ==================== TOPBAR ====================

const phoneLayout = window.matchMedia("(max-width: 767px), (max-width: 980px) and (max-height: 500px)");
phoneLayout.addEventListener("change", () => renderTopbar());

// Safari can resize only the visual viewport when the software keyboard opens.
// Leave pinch zoom alone and let ResizeObserver refit the terminal.
function syncKeyboardViewport(): void {
  const view = window.visualViewport;
  const root = document.documentElement;
  const inset = view && view.scale === 1 && window.innerHeight - view.height > 100;
  root.toggleAttribute("data-keyboard", Boolean(inset));
  if (view && inset) {
    root.style.setProperty("--keyboard-height", view.height + "px");
    root.style.setProperty("--keyboard-top", view.offsetTop + "px");
  } else {
    root.style.removeProperty("--keyboard-height");
    root.style.removeProperty("--keyboard-top");
  }
}
window.visualViewport?.addEventListener("resize", syncKeyboardViewport);
window.visualViewport?.addEventListener("scroll", syncKeyboardViewport);

function renderTopbar(): void {
  const root = document.getElementById("topbar-root");
  const b = state.bootstrap;
  if (!root || !b) return;

  const { config, health } = b;
  const rawLiveHref = safeUrl(config.liveOriginUrl || b.liveUrl, "/");
  const liveHref = rawLiveHref.includes("?") ? `${rawLiveHref}&__aloha_live=1` : `${rawLiveHref}?__aloha_live=1`;
  const liveLabel = rawLiveHref.replace(/^https?:\/\//, "").replace(/\/$/, "") || "live";
  const pendingCount = health.pendingPublishCount ?? 0;
  const isSafePublish = config.publishMode === "safe";

  const themeButton = `
      <button id="btn-studio-theme" class="btn btn-ghost btn-icon" title="Switch Studio light/dark theme" aria-label="Toggle Studio theme">
        ${icon(state.studioTheme === "dark" ? "sun" : "moon", 15)}
        ${phoneLayout.matches ? "Switch theme" : ""}
      </button>`;

  const healthDotClass = `health-dot is-${escapeHtml(health.state)}`;
  const healthShortLabel =
    health.state === "healthy"
      ? "All good"
      : health.state === "healing"
        ? "Self-healing…"
        : health.state === "reviewing"
          ? "Checking…"
          : health.state === "rolled_back"
            ? "Auto-rolled back"
            : "Issue found";

  root.innerHTML = `
    <div class="topbar-left">
      <div class="brand-mark" aria-hidden="true"></div>
      <div class="site-meta">
        <div class="site-title-row">
          <span class="site-name">${escapeHtml(config.siteName)}</span>
          <a href="${escapeHtml(liveHref)}" target="_blank" rel="noopener noreferrer" class="live-link-pill" title="Open live site in new tab">
            <span>${escapeHtml(liveLabel)}</span>
            ${icon("external-link", 11)}
          </a>
        </div>
        <div class="site-subline">
          <span id="ws-status-dot" class="ws-dot is-${escapeHtml(state.wsState)}" title="Realtime connection: ${escapeHtml(state.wsState)}"></span>
          <span id="studio-connection">${connectionLabel(state.wsState)}</span>
          ${b.user.role && b.user.role !== "admin" ? `<span class="role-pill" id="topbar-role-pill">${escapeHtml(b.user.role)}</span>` : ""}
        </div>
      </div>
    </div>

    <nav class="primary-nav" role="tablist" aria-label="Studio Sections">
      <button class="nav-tab ${state.activeTab === "design" ? "is-active" : ""}" data-nav-tab="design" role="tab" aria-selected="${state.activeTab === "design"}">
        ${icon("edit", 14)}
        <span>Workspace</span>
      </button>
      <button class="nav-tab ${state.activeTab === "data" ? "is-active" : ""}" data-nav-tab="data" role="tab" aria-selected="${state.activeTab === "data"}">
        ${icon("table", 14)}
        <span>${state.bootstrap?.standalone ? "Data" : "Data &amp; Mail"}</span>
      </button>
      <button class="nav-tab ${state.activeTab === "history" ? "is-active" : ""}" data-nav-tab="history" role="tab" aria-selected="${state.activeTab === "history"}">
        ${icon("clock", 14)}
        <span>History</span>
      </button>
      <button class="nav-tab ${state.activeTab === "settings" ? "is-active" : ""}" data-nav-tab="settings" role="tab" aria-selected="${state.activeTab === "settings"}">
        ${icon("shield", 14)}
        <span>${phoneLayout.matches ? "Settings" : "Site &amp; Access"}</span>
      </button>
    </nav>

    <div class="topbar-right">
      ${phoneLayout.matches ? "" : themeButton}

      <div class="health-wrap">
        <button id="btn-health-pill" aria-label="Site health, ${escapeHtml(healthShortLabel)}" class="health-pill" aria-expanded="${state.healthPopoverOpen}" title="${escapeHtml(health.detail)}">
          <span class="${healthDotClass}"></span>
          <span class="health-label">${escapeHtml(healthShortLabel)}</span>
        </button>
        ${state.healthPopoverOpen ? renderHealthPopoverHtml(health) : ""}
      </div>

      ${!phoneLayout.matches && state.activeTab === "design" ?
        `<button id="btn-test-draft" class="btn" data-check="test">${icon("check", 14)} Test draft</button>` : ""}
      ${
        config.liveHeld
          ? `<button id="btn-held" class="btn is-active" title="Manage live version in History">${icon("lock", 14)} Live held</button>`
          : isSafePublish ? `
        <button id="btn-publish" class="btn ${pendingCount > 0 ? "btn-primary" : ""}" ${!isStudioAdmin() ? "disabled" : ""} title="${!isStudioAdmin() ? "Publishing requires Studio Admin role" : pendingCount > 0 ? "Publish preview changes to live site" : "Live site is up to date"}">
          ${icon(pendingCount > 0 ? "rocket" : "check", 14)}
          <span>${pendingCount > 0 ? "Publish" : "Published"}</span>
          ${pendingCount > 0 ? `<span class="count-pill">${escapeHtml(pendingCount)}</span>` : ""}
        </button>
      `
          : `
        <span class="turbo-pill" title="Publish automatically after successful checks">
          ${icon("zap", 13)}
          <span class="btn-label-desktop">Instant Live</span>
        </span>
      `
      }

      ${phoneLayout.matches ? `
        <button class="btn btn-ghost btn-icon" id="btn-site-tools" popovertarget="site-tools" aria-label="Site actions">
          ${icon("more", 20)}
        </button>
        <div id="site-tools" popover="auto">
          <a class="btn" href="${escapeHtml(liveHref)}" target="_blank" rel="noopener noreferrer">${icon("external-link", 16)} Open live site</a>
          ${themeButton}
      ` : ""}
      <button id="btn-expert-toggle" class="btn ${state.expertOpen ? "is-active" : ""}" title="Code Editor, Git Diffs & Logs">
        ${icon("code", 14)}
        <span>${phoneLayout.matches ? "Code editor" : "Code"}</span>
      </button>

      <button id="btn-logout" class="btn btn-ghost btn-icon" title="Sign out (${escapeHtml(b.user.name)})" aria-label="Sign out">
        ${icon("log-out", 15)}
        ${phoneLayout.matches ? "Sign out" : ""}
      </button>
      ${phoneLayout.matches ? "</div>" : ""}
    </div>
  `;

  checks.paint();
  root.querySelectorAll<HTMLButtonElement>("[data-nav-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.navTab as PrimaryTab;
      switchPrimaryTab(target);
    });
  });

  document.getElementById("btn-studio-theme")?.addEventListener("click", toggleStudioTheme);

  document.getElementById("btn-health-pill")?.addEventListener("click", (e) => {
    e.stopPropagation();
    state.healthPopoverOpen = !state.healthPopoverOpen;
    if (state.healthPopoverOpen) void refreshGuard();
    renderTopbar();
  });

  document.getElementById("btn-health-close")?.addEventListener("click", () => {
    state.healthPopoverOpen = false;
    renderTopbar();
  });

  document.getElementById("btn-health-open-log")?.addEventListener("click", () => {
    state.healthPopoverOpen = false;
    openSideDrawer("heal");
    renderTopbar();
  });

  document.getElementById("btn-health-resolve")?.addEventListener("click", async () => {
    try {
      const res = await studioApi.resolveErrors();
      if (state.bootstrap) state.bootstrap.health = res.health;
      state.errorEvents = state.errorEvents.map((e) => ({ ...e, circuitState: "healed", attemptCount: 0 }));
      state.healthPopoverOpen = false;
      renderTopbar();
      if (state.healDrawerOpen) renderSideDrawer();
      addToast("Marked all errors as resolved.", "success");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Failed to resolve errors.", "danger");
    }
  });

  document.getElementById("btn-health-fix-chat")?.addEventListener("click", () => {
    state.healthPopoverOpen = false;
    switchPrimaryTab("design");
    const tripped = health.circuitTrippedFingerprints.join(", ");
    const prompt = tripped
      ? `Please investigate the issue that caused an automatic rollback (${tripped}) and fix it safely. `
      : "Please inspect the latest runtime error in the app and fix it safely. ";
    suggestTask(prompt);
    renderTopbar();
  });

  document.getElementById("btn-held")?.addEventListener("click", () => switchPrimaryTab("history"));
  document.getElementById("btn-publish")?.addEventListener("click", async () => {
    const btn = document.getElementById("btn-publish") as HTMLButtonElement | null;
    if (btn) btn.disabled = true;
    try {
      const res = await studioApi.publish();
      if (state.bootstrap) {
        if (res.config) state.bootstrap.config = res.config;
        if (res.health) state.bootstrap.health = res.health;
        if (res.checkpoints) state.bootstrap.checkpoints = res.checkpoints;
        if (!res.health) state.bootstrap.health.pendingPublishCount = 0;
      }
      addToast("Published latest version to visitors.", "success");
      renderTopbar();
      if (state.activeTab === "history") renderMainBody();
      if (state.activeTab === "design") renderPreviewToolbar();
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Publish failed.", "danger");
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById("btn-expert-toggle")?.addEventListener("click", () => {
    void toggleExpertDrawer();
  });

  document.getElementById("btn-logout")?.addEventListener("click", async () => {
    try {
      await studioApi.logout();
    } catch {
      // reload bootstrap to trigger clean 401 screen
    }
    wsClient?.disconnect();
    await loadBootstrap();
  });
}

function reviewClock(health: HealthStatus) {
  if (!health.phaseStartedAt) return "";
  return `<div class="tabular" style="font-size:12px;color:var(--ink-muted)">Since ${escapeHtml(new Date(health.phaseStartedAt).toLocaleTimeString())}, <span data-review-clock>${elapsedPhase(health.phaseStartedAt)}</span></div>`;
}
function elapsedPhase(start: number) {
  const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2,"0");
}
window.setInterval(() => {
  const start = state.bootstrap?.health.phaseStartedAt;
  if (start && !document.hidden) {
    for (const clock of document.querySelectorAll("[data-review-clock]")) clock.textContent = elapsedPhase(start);
  }
},1000);

function renderHealthPopoverHtml(health: HealthStatus): string {
  const tripped = health.circuitTrippedFingerprints ?? [];
  const hasOpenIssues = health.openErrorsCount > 0 || tripped.length > 0 || health.state === "rolled_back" || health.state === "error";
  const healCards = (state.bootstrap?.cards ?? [])
    .filter((c) => c.kind === "heal" || c.kind === "rollback" || c.kind === "error" || c.kind === "gate" || c.kind === "review")
    .slice(-3)
    .reverse();

  return `
    <div class="health-popover" role="dialog" aria-label="Site Health & Self-Healing">
      <div class="health-popover-head">
        <div class="health-popover-title">
          <span class="health-dot is-${escapeHtml(health.state)}"></span>
          <span>${escapeHtml(health.label)}</span>
        </div>
        <button id="btn-health-close" class="btn btn-ghost btn-icon btn-sm" aria-label="Close health details">
          ${icon("x", 14)}
        </button>
      </div>
      <div style="font-size:12px;color:var(--ink-secondary);">${escapeHtml(health.detail)}</div>${reviewClock(health)}
      <div class="health-metrics">
        <div class="health-metric">
          <div class="health-metric-label">Open errors</div>
          <div class="health-metric-val tabular">${escapeHtml(health.openErrorsCount)}</div>
        </div>
        <div class="health-metric">
          <div class="health-metric-label">Last self-heal</div>
          <div class="health-metric-val tabular">${escapeHtml(formatTimeShort(health.lastHealAt))}</div>
        </div>
      </div>
      ${
        healCards.length > 0
          ? `
        <div style="display:flex;flex-direction:column;gap:5px;">
          <div style="font-size:11px;font-weight:600;color:var(--ink-muted);text-transform:uppercase;letter-spacing:0.04em;">Recent Guard &amp; Heal Activity</div>
          ${healCards
            .map(
              (c) => `
            <div style="font-size:11.5px;padding:6px 8px;border-radius:var(--radius-sm);background:var(--bg);border:1px solid var(--border);display:flex;justify-content:space-between;gap:8px;">
              <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(c.title)}</span>
              <span class="tabular" style="color:var(--ink-muted);flex-shrink:0;">${escapeHtml(formatTimeShort(c.timestamp))}</span>
            </div>
          `
            )
            .join("")}
        </div>
      `
          : ""
      }
      ${
        tripped.length > 0
          ? `<div style="font-size:11.5px;color:var(--danger);">Circuit breaker paused auto-heal for: <code class="mono">${escapeHtml(tripped.join(", "))}</code></div>`
          : ""
      }
      <div style="display:flex;flex-wrap:wrap;gap:6px;padding-top:4px;">
        <button id="btn-health-open-log" class="btn btn-primary btn-sm" style="flex:1;">
          ${icon("heart-pulse", 13)}
          <span>Self-Healing Log</span>
        </button>
        ${
          hasOpenIssues
            ? `
          <button id="btn-health-resolve" class="btn btn-sm" title="Dismiss resolved errors and reset status to All good">
            ${icon("check", 13)}
            <span>Mark Resolved</span>
          </button>
        `
            : ""
        }
      </div>
    </div>
  `;
}

function toggleStudioTheme(): void {
  state.studioTheme = state.studioTheme === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-studio-theme", state.studioTheme);
  localStorage.setItem("aloha_studio_theme", state.studioTheme);
  if (state.phase === "ready") renderTopbar();
  else renderRoot();
}

function switchPrimaryTab(tab: PrimaryTab): void {
  if (state.activeTab === tab) return;
  if (state.activeTab === "design" && tab !== "design") {
    disposeWorkbenchXterm();
    lastPreviewIframeSrc = "";
  }
  state.activeTab = tab;
  renderTopbar();
  renderMainBody();
  if (tab === "data" && !state.dataLoading) {
    void refreshDataTab();
  }
}

// ==================== MAIN BODY DISPATCHER ====================

function renderMainBody(): void {
  const main = document.getElementById("main-root");
  if (!main || !state.bootstrap) return;

  if (state.activeTab === "design") {
    renderDesignTab(main);
  } else if (state.activeTab === "data") {
    renderDataTab(main);
  } else if (state.activeTab === "history") {
    renderTimeMachineTab(main);
  } else {
    renderShareAiTab(main);
  }
}

// ==================== TAB 1: WORKSPACE (STUDIO TERMINAL + DRAFT PREVIEW) ====================

const WORKBENCH_CLI_LAUNCHERS: { id: string; tool: CliId; label: string; title: string; cmd: string }[] = [
  { id: "agy", tool: "antigravity", label: "agy", title: "Launch Antigravity", cmd: "agy" },
  { id: "claude", tool: "claude-code", label: "claude", title: "Launch Claude Code", cmd: "claude" },
  { id: "codex", tool: "codex", label: "codex", title: "Launch Codex", cmd: "codex --sandbox workspace-write --ask-for-approval on-request" },
  { id: "gemini", tool: "gemini", label: "gemini", title: "Launch Gemini", cmd: "gemini" },
  { id: "opencode", tool: "opencode", label: "opencode", title: "Launch OpenCode", cmd: "opencode" }
];

async function launchWorkbenchCli(cli: typeof WORKBENCH_CLI_LAUNCHERS[number]) {
  const session = state.wbActiveSessionId;
  if (session === "sandbox" || guestAgent(session)) return addToast("Switch to a connected shell to use account CLIs.", "info");
  const b = state.bootstrap;
  if (!b) return;
  try {
    if (!b.cliTools.some(t => t.id === cli.tool && t.installed)) {
      addToast("Installing " + cli.label + "…", "info");
      const result = await studioApi.installCliTool(cli.tool);
      if (result.cliTools) b.cliTools = result.cliTools;
      if (state.wbActiveSessionId !== session || state.activeTab !== "design") return;
    }
    // Existing bash sessions may still have the previous executable cached.
    sendWorkbenchInput("hash -r && " + cli.cmd + "\n");
    wbXterm?.focus();
  } catch (err) {
    addToast(err instanceof Error ? err.message : "Installation failed.", "danger");
  }
}

function renderWorkbenchTabs(): void {
  const slot = document.getElementById("wb-tabs-slot");
  if (!slot) return;

  const offline = state.wbActiveSessionId === "sandbox";
  const isolated = guestAgent(state.wbActiveSessionId);
  const guest = offline || !!isolated;
  const isolate = document.getElementById("btn-wb-isolate") as HTMLButtonElement | null;
  if (isolate) {
    isolate.style.display = offline ? "none" : "";
    isolate.textContent = isolated ? "Review changes" : "Isolate";
    isolate.disabled = !!isolated && (wbAttaching || !state.wbSessions.some(s=>s.id === state.wbActiveSessionId && s.running));
  }
  const sandbox = document.getElementById("btn-wb-sandbox");
  if (sandbox) sandbox.textContent = guest ? "Back to Shell" : "Offline shell";
  document.querySelectorAll<HTMLElement>("[data-wb-launch], #btn-wb-upload-img").forEach(el => {
    el.style.display = guest ? "none" : "";
  });
  const hint = document.getElementById("wb-offline-hint");
  if (hint) {
    hint.hidden = !guest;
    hint.textContent = isolated ? "Temporary, " + guestAgents[isolated].memory + " MiB, 15 min idle" : "64 MiB, Temporary copy, Resets after 5 min idle";
  }
  const sessions =
    state.wbSessions.length > 0
      ? state.wbSessions
      : [{ id: "main", title: "Shell 1", preset: "shell", running: false, createdAt: "" }];

  slot.innerHTML = `
    <div class="workbench-tab-list">
      ${sessions
        .map(
          (s) => `
        <button type="button" class="wb-tab ${s.id === state.wbActiveSessionId ? "is-active" : ""}" data-wb-session="${escapeHtml(s.id)}">
          <span class="wb-tab-dot ${s.running ? "" : "is-stopped"}"></span>
          <span>${escapeHtml(s.title)}</span>
          ${
            sessions.length > 1 && s.id !== "main"
              ? `<span class="wb-tab-close" data-wb-close="${escapeHtml(s.id)}" title="Close shell">&times;</span>`
              : ""
          }
        </button>
      `
        )
        .join("")}
      <button id="btn-wb-new-tab" aria-label="New shell" type="button" class="wb-icon-btn" title="New background shell tab">+</button>
    </div>
    <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
      <button type="button" class="wb-icon-btn" id="btn-wb-copy" title="Read and copy terminal output">Copy</button>
      <button id="btn-wb-skills" type="button" class="wb-icon-btn ${state.skillsDrawerOpen ? "is-active" : ""}" title="Manage AGENTS.md & .agents/skills">
        ${icon("file", 12)}
        <span>Skills</span>
      </button>
      <button id="btn-wb-heal" type="button" class="wb-icon-btn ${state.healDrawerOpen ? "is-active" : ""}" title="Self-Healing & Guard Activity Log">
        ${icon("heart-pulse", 12)}
        <span>Heal Log</span>
      </button>
      <button id="btn-wb-guide" type="button" class="wb-icon-btn ${state.guideDrawerOpen ? "is-active" : ""}" title="Quick Start Guide">
        ${icon("file", 12)}
        <span>Guide</span>
      </button>
    </div>
  `;

  slot.querySelectorAll<HTMLButtonElement>("[data-wb-session]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const closeId = target.dataset.wbClose;
      if (closeId) {
        e.stopPropagation();
        wsClient?.send({ type: "terminal:kill", sessionId: closeId });
        if (state.wbActiveSessionId === closeId) {
          attachWorkbenchSession("main");
        }
        return;
      }
      const sid = btn.dataset.wbSession;
      if (sid && (sid !== state.wbActiveSessionId || !sessions.find(s => s.id === sid)?.running)) {
        attachWorkbenchSession(sid);
      }
    });
  });

  document.getElementById("btn-wb-new-tab")?.addEventListener("click", () => {
    const nextNum = sessions.length + 1;
    const newId = `shell-${Date.now().toString(36).slice(-4)}`;
    attachWorkbenchSession(newId, `Shell ${nextNum}`);
  });

  document.getElementById("btn-wb-copy")?.addEventListener("click", () => wbXterm && showTerminalText(wbXterm));
  document.getElementById("btn-wb-skills")?.addEventListener("click", () => {
    openSideDrawer(state.skillsDrawerOpen ? null : "skills");
  });

  document.getElementById("btn-wb-heal")?.addEventListener("click", () => {
    openSideDrawer(state.healDrawerOpen ? null : "heal");
  });

  document.getElementById("btn-wb-guide")?.addEventListener("click", () => {
    openSideDrawer(state.guideDrawerOpen ? null : "guide");
  });
}

function renderWorkbenchUrlBanner(): void {
  const slot = document.getElementById("wb-url-slot");
  if (!slot) return;
  const safeDetected = state.wbAttachedUrl ? safeUrl(state.wbAttachedUrl, "") : "";
  slot.innerHTML = safeDetected
    ? `
      <div class="workbench-url-banner">
        <span>Sign-in URL detected in terminal</span>
        <a href="${escapeHtml(safeDetected)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">
          ${icon("external-link", 12)}
          <span>Open in Browser</span>
        </a>
      </div>
    `
    : "";
}

function openMigration() {
  if (state.bootstrap && isStudioAdmin()) migrateSite(state.bootstrap.config, () => {
    reloadPreviewIframe();
    addToast("Migration complete. Review the draft and tests before publishing.", "success");
  });
}

let terminalOpen = false;
let draftText = "";
let trackingChat = false;
type JobProgress = {lines?:import("./run-console.js").RunLine[];stage:string; quiet?:number; written?:boolean; typical?:number; steps?:{done:number;total:number}};
let jobStage:JobProgress | undefined;
let started = 0;
function duration(seconds:number) {
  const n = Math.max(0,Math.round(seconds));
  return n < 60 ? n+"s" : Math.floor(n/60)+"m "+String(n%60).padStart(2,"0")+"s";
}
let chatError = "";
let connectFromChat = false;

function chatStorageKey() {
  return "aloha.pending." + state.bootstrap!.user.id;
}

function chatRequest() {
  return sessionStorage.getItem(chatStorageKey());
}

// Conversation history is shared, but follow-ups should not silently send older
// project threads to a newly selected provider. Persist only a message ID.
function chatThreadKey() {
  const b = state.bootstrap!;
  const ai = b.config.agentConfig;
  return "aloha.thread." + JSON.stringify([b.user.id, ai.adapter, ai.accountAdapter, ai.provider]);
}

function recentChatIds() {
  const messages = state.bootstrap!.messages;
  const first = sessionStorage.getItem(chatThreadKey());
  const start = messages.findIndex(m => m.id === first);
  return start < 0 ? [] : messages.slice(Math.max(start, messages.length - 4)).map(m => m.id);
}

function canEdit() {
  return state.bootstrap?.user.role !== "viewer";
}

function needsConnection() {
  const b = state.bootstrap!;
  const ai = b.config.agentConfig;
  return isStudioAdmin() && !ai.accountAdapter && ai.adapter === "direct-llm" &&
    ai.provider !== "ollama" && ai.provider !== "custom" &&
    !b.secrets.some(s => s.name === ai.provider.toUpperCase() + "_API_KEY" && s.valueLength > 0);
}

function startConnection() {
  connectFromChat = true;
  switchPrimaryTab("settings");
  document.getElementById("ai-account")?.focus();
}

function chatPanel(): string {
  const b = state.bootstrap!;
  const setup = isStudioAdmin() && !b.config.onboarded && b.config.starterId === "blank" &&
    b.checkpoints.length === 1 && !b.messages.length;
  return `
    <header class="conversation-head">
      <strong>Chat</strong>
      ${isStudioAdmin() ? `<button id="open-research" type="button" class="btn btn-ghost btn-sm">Research</button><button id="open-insights" type="button" class="btn btn-ghost btn-sm">Insights</button><button id="toggle-terminal" type="button" class="btn btn-ghost btn-sm" aria-expanded="${terminalOpen}" aria-controls="terminal-panel">
      ${icon("terminal",14)} Terminal ${icon("chevron-down",13)}</button>` : ""}
    </header>
    <div id="chat-feed" class="chat-feed" role="log" aria-label="Project conversation"></div>
    ${canEdit() ? `<div class="conversation-bottom">
      <div id="chat-progress" role="status"></div><div id="chat-console" hidden></div>
      <div id="chat-error" role="alert"></div>
      <div class="compose-frame">
        <div id="composer-chip-slot"></div>
        <input id="chat-picker" hidden type="file" multiple>
        <div id="chat-files"></div>
        <div id="chat-file-info" role="status"></div>
        <form id="chat-form">
          <textarea id="chat-input" rows="2" maxlength="12000" aria-label="Message to ALOHA"
            placeholder="Describe what you’d like to change…">${escapeHtml(draftText)}</textarea>
          <div class="compose-actions">
            <button id="chat-attach" type="button" aria-label="Attach files" title="Attach images, PDFs and other files">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m20 11-8.6 8.6a6 6 0 0 1-8.5-8.5L12 2a4 4 0 0 1 5.7 5.7l-9.1 9.1a2 2 0 1 1-2.8-2.8L14 5.8"/></svg>
            </button>
            ${isStudioAdmin() ? `<button id="btn-wb-migrate" type="button" class="chat-link" title="Clone from URL or import a ZIP">${icon("upload",14)} Import site</button>` : ""}
            ${setup ? `<button id="btn-setup" type="button" class="chat-link">Setup</button>` : ""}
            <button id="chat-send-btn" class="btn btn-primary" type="submit" aria-label="Send message" title="Send message">${icon("send",17)}</button>
          </div>
        </form>
      </div>
      <div id="chat-destination"></div>
    </div>` : `<p id="workbench-role-notice">Read-only access. You can try the preview and review the project history.</p>`}
  `;
}

function paintChatStatus() {
  const send = document.getElementById("chat-send-btn") as HTMLButtonElement | null;
  if (!send || !state.bootstrap) return;
  const c = state.bootstrap.config;
  const active = trackingChat || state.chatPending;
  const unknown = !!chatRequest() && !trackingChat;
  const previewRequired = state.bootstrap.user.role === "editor" && c.publishMode !== "safe" && !c.liveHeld;
  send.disabled = chatFiles.preparing || active || unknown || previewRequired || !draftText.trim();
  const progress = document.getElementById("chat-progress")!;
  const error = document.getElementById("chat-error")!;
  showRunConsole(document.getElementById("chat-console")!, active ? jobStage?.lines : undefined);
  progress.replaceChildren();
  if (active) {
    const p = jobStage;
    const headline = document.createElement("strong");
    headline.textContent = p?.stage || "Working on your request";
    const clock = document.createElement("time");
    if (started) clock.textContent = duration((Date.now()-started)/1000);
    clock.setAttribute("aria-hidden","true");
    const line = document.createElement("small");
    line.textContent = [
      p?.steps && (p.steps.done+" of "+p.steps.total+" steps done"),
      p?.written && "Preview updated, awaiting checks",
      p?.quiet && p.quiet >= 45 && ("Last activity "+duration(p.quiet)+" ago"),
      p?.typical && ("Recent runs typically took "+duration(p.typical))
    ].filter(Boolean).join(", ");
    progress.append(headline,clock,line);
  }
  error.textContent = chatError;
  if (unknown) {
    const check = document.createElement("button");
    check.className = "btn btn-sm";
    check.textContent = "Check status";
    check.onclick = () => void followChat();
    error.append(check);
  }
  document.getElementById("chat-destination")!.textContent = previewRequired ? "Ask the owner to enable Safe Preview to edit."
    : c.liveHeld ? "Live version held. Changes stay in preview."
    : c.publishMode === "safe" ? "Preview first. Publish when ready." : "Instant Live publishes after checks pass.";
}

function setTerminal(open: boolean) {
  if (!isStudioAdmin()) return;
  terminalOpen = open;
  const panel = document.getElementById("terminal-panel");
  if (!panel) return;
  panel.hidden = !open;
  panel.parentElement!.classList.toggle("with-terminal",open);
  document.getElementById("toggle-terminal")!.setAttribute("aria-expanded", String(open));
  if (open) {
    if (!wbXterm) mountWorkbenchTerminal();
    else wbFitAddon?.fit();
  }
}

function suggestTask(text: string) {
  if (!canEdit()) return;
  state.mobilePane = "chat";
  renderMobilePaneSwitch();
  if (phoneLayout.matches) setTerminal(false);
  const field = document.getElementById("chat-input") as HTMLTextAreaElement | null;
  if (!field) return;
  draftText = field.value = [field.value, text].filter(Boolean).join("\n");
  paintChatStatus();
  field.focus();
}

function bindChat() {
  chatFiles.bind(paintChatStatus);
  document.getElementById("toggle-terminal")?.addEventListener("click", () => setTerminal(!terminalOpen));
  document.getElementById("btn-setup")?.addEventListener("click", () => {
    state.obIdea = "";
    state.modal = {kind:"onboarding",step:1};
    renderModal();
  });
  document.getElementById("chat-feed")!.onclick = e => {
    const action = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (action?.id === "chat-connect") startConnection();
    if (action?.id === "chat-template") {
      const cfg = state.bootstrap!.config;
      state.obAdapter = cfg.agentConfig.accountAdapter ?? cfg.agentConfig.adapter;
      onboardingAccount = !!cfg.agentConfig.accountAdapter;
      state.obProvider = cfg.agentConfig.provider;
      state.obApiKey = "";
      state.obAccessMode = cfg.accessMode;
      state.obMailEnabled = cfg.mailEnabled;
      state.obIdea = "";
      state.modal = {kind:"onboarding",step:2};
      renderModal();
    }
    if (action?.dataset.example) suggestTask(action.dataset.example);
  };
  const field = document.getElementById("chat-input") as HTMLTextAreaElement | null;
  if (!field) return;
  field.oninput = () => { draftText = field.value; paintChatStatus(); };
  field.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing && !e.shiftKey && (!phoneLayout.matches || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submitChatForm();
    }
  };
  document.getElementById("chat-form")!.onsubmit = e => { e.preventDefault(); void submitChatForm(); };
  renderComposerSelectionChip();
  if (chatRequest() && !trackingChat && !chatError) void followChat();
}

function chatWelcome() {
  const b = state.bootstrap!;
  const fresh = !b.config.onboarded && b.config.starterId === "blank" && b.checkpoints.length === 1;
  const example = fresh ? "Build a shift planner for our club. Show open shifts and let volunteers sign up." :
    "Make this page easier to use on a phone. Keep the current colors and content.";
  return `<div class="chat-welcome">
    <h2>${canEdit() ? (fresh ? "What would you like to build?" : "What would you like to change?") : "Project conversation"}</h2>
    ${canEdit() ? `<p>${fresh ? "Tell me who it’s for and what they need to do first." : "Use Edit text for quick corrections. For larger changes, describe what you want here."}</p>
      ${fresh ? `<button type="button" class="chat-example" data-example="${escapeHtml(example)}">${escapeHtml(example)} ${icon("chevron-right",15)}</button>` : ""}
      ${fresh && isStudioAdmin() ? '<button type="button" class="chat-link" id="chat-template">Browse templates</button>' : ""}
      ${needsConnection() ? '<button type="button" class="chat-link" id="chat-connect">Connect an AI account</button>' : ""}` : ""}
  </div>`;
}

function renderDesignTab(main: HTMLElement): void {
  if (!document.getElementById("design-split-root")) {
    main.innerHTML = `
      <div id="design-split-root" class="design-split" data-mobile-pane="${escapeHtml(state.mobilePane)}">
        <section id="workbench-pane" class="chat-pane" aria-label="Chat and tools">
          ${chatPanel()}
          <section id="terminal-panel" class="workbench-pane" aria-label="Studio terminal" hidden>
          <div id="wb-tabs-slot" class="workbench-tabs"></div>
          <div class="workbench-actions">
            <button type="button" class="wb-chip" id="btn-wb-sandbox" title="Open a temporary Linux copy of the draft with LuaJIT and SQLite. No network or saved edits.">Offline shell</button>
            <button type="button" class="wb-chip" id="btn-wb-isolate" title="Choose an agent in a separate Linux guest or review its changes">Isolate</button>
            <small id="wb-offline-hint" hidden>64 MiB, Temporary copy, Resets after 5 min idle</small>
            ${WORKBENCH_CLI_LAUNCHERS.map(
              (cli) => `
              <button type="button" class="wb-chip" data-wb-launch="${escapeHtml(cli.id)}" title="${escapeHtml(cli.title)} in the connected shell with direct draft access">
                ${icon("terminal", 11)}
                <span>${escapeHtml(cli.label)}</span>
              </button>
            `
            ).join("")}
            <button id="btn-wb-upload-img" aria-label="Attach image" type="button" class="wb-chip" title="Attach or drag-and-drop an image into your workspace">
              ${icon("upload", 11)}
              <span>Image</span>
            </button>
            <input id="wb-image-file-input" type="file" accept="image/*" style="display:none;" />
          </div>
          <div id="wb-url-slot"></div>
          <div id="workbench-xterm" class="workbench-xterm-wrap"></div>
          <div class="workbench-drop-overlay" aria-hidden="true">
            ${icon("upload", 24)}
            <div style="font-weight:600;font-size:14px;">Drop image to attach</div>
            <div style="font-size:12px;color:#a8a29e;">Saves to <code class="mono">.aloha-context/uploads/</code> and inserts <code class="mono">@path</code> into the terminal</div>
          </div>
          <div class="workbench-keys-bar">
            <div class="workbench-keys-group">
              <button type="button" class="wb-key-btn" data-wb-key="up" title="Arrow Up">&uarr;</button>
              <button type="button" class="wb-key-btn" data-wb-key="down" title="Arrow Down">&darr;</button>
              <button type="button" class="wb-key-btn" data-wb-key="left" title="Arrow Left">&larr;</button>
              <button type="button" class="wb-key-btn" data-wb-key="right" title="Arrow Right">&rarr;</button>
              <button type="button" class="wb-key-btn" data-wb-key="tab" title="Tab">Tab</button>
              <button type="button" class="wb-key-btn" data-wb-key="enter" title="Enter">Enter</button>
              <button type="button" class="wb-key-btn" data-wb-key="esc" title="Escape">Esc</button>
              <button type="button" class="wb-key-btn" data-wb-key="ctrlc" title="Interrupt (Ctrl+C)">Ctrl+C</button>
            </div>
            <button id="btn-wb-restart" type="button" class="wb-key-btn" title="Restart active shell">Restart</button>
          </div>
          </section>
        </section>

        <section class="preview-pane" aria-label="Draft preview">
          <div id="preview-toolbar-root" class="preview-toolbar"></div>
          <div id="preview-status" role="status" hidden></div>
          <div id="picker-banner-root"></div>
          <div class="preview-stage">
            <div id="preview-device-frame" class="preview-device vp-${escapeHtml(state.viewport)}">
              <div id="preview-chrome-root" class="preview-chrome"></div>
              <iframe id="preview-iframe" class="preview-iframe" title="Draft preview" sandbox="allow-scripts allow-forms allow-same-origin allow-popups"></iframe>
            </div>
          </div>
        </section>
        ${testsPane}
      </div>
      <div id="tests-bar" role="status"></div>
      <div id="mobile-pane-switch" class="mobile-pane-switch" role="group" aria-label="Workspace"></div>
    `;
    bindChat();
    document.getElementById("close-tests")!.onclick = () => {
      state.mobilePane = "preview";
      state.mobilePreviewUnread = false;
      renderMobilePaneSwitch();
    };
    void checks.refresh();
    document.getElementById("btn-wb-isolate")?.addEventListener("click", () => {
      const id = state.wbActiveSessionId;
      if (guestAgent(id)) {
        wsClient?.send({type:"terminal:review",sessionId:id});
        return;
      }
      const running = state.wbSessions.find(s=>s.running && (guestAgent(s.id) || s.id === "sandbox"));
      if (running) {
        addToast("Close the current guest tab before starting another.", "info");
        attachWorkbenchSession(running.id);
        return;
      }
      chooseGuest(agent => attachWorkbenchSession("guest-"+agent,undefined,agent));
    });
    document.getElementById("open-research")?.addEventListener("click",()=>showEditorial(draftText,beginEditorial));
    document.getElementById("open-insights")?.addEventListener("click",()=>showEditorial(draftText,beginEditorial,"insights"));
    document.getElementById("btn-wb-migrate")?.addEventListener("click", openMigration);
    document.getElementById("btn-wb-sandbox")?.addEventListener("click", () => {
      const destination = state.wbActiveSessionId === "sandbox" || guestAgent(state.wbActiveSessionId) ? "main" : "sandbox";
      attachWorkbenchSession(destination);
    });
    main.querySelectorAll<HTMLButtonElement>("[data-wb-launch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cli = WORKBENCH_CLI_LAUNCHERS.find((c) => c.id === btn.dataset.wbLaunch);
        if (!cli) return;
        void launchWorkbenchCli(cli);
      });
    });

    const imgInput = document.getElementById("wb-image-file-input") as HTMLInputElement | null;
    document.getElementById("btn-wb-upload-img")?.addEventListener("click", () => {
      imgInput?.click();
    });
    imgInput?.addEventListener("change", () => {
      const file = imgInput.files?.[0];
      if (file) {
        void uploadAndInjectImage(file);
        imgInput.value = "";
      }
    });

    const wbPane = document.getElementById("terminal-panel");
    if (wbPane) {
      let dragDepth = 0;
      wbPane.addEventListener("dragenter", (e) => {
        if (e.dataTransfer?.types.includes("Files")) {
          e.preventDefault();
          dragDepth += 1;
          wbPane.classList.add("is-dragging");
        }
      });
      wbPane.addEventListener("dragover", (e) => {
        if (e.dataTransfer?.types.includes("Files")) {
          e.preventDefault();
        }
      });
      wbPane.addEventListener("dragleave", () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) wbPane.classList.remove("is-dragging");
      });
      wbPane.addEventListener("drop", (e) => {
        e.preventDefault();
        dragDepth = 0;
        wbPane.classList.remove("is-dragging");
        const file = e.dataTransfer?.files?.[0];
        if (file) {
          void uploadAndInjectImage(file);
        }
      });
      wbPane.addEventListener("paste", (e) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const item of Array.from(items)) {
          if (item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) {
              e.preventDefault();
              void uploadAndInjectImage(file);
              return;
            }
          }
        }
      });
    }

    const keyMap: Record<string, string> = {
      up: "\x1b[A",
      down: "\x1b[B",
      right: "\x1b[C",
      left: "\x1b[D",
      tab: "\t",
      enter: "\r",
      esc: "\x1b",
      ctrlc: "\x03"
    };
    main.querySelectorAll<HTMLButtonElement>("[data-wb-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const seq = keyMap[btn.dataset.wbKey || ""];
        if (seq) {
          sendWorkbenchInput(seq);
          wbXterm?.focus();
        }
      });
    });

    document.getElementById("btn-wb-restart")?.addEventListener("click", () => {
      const sid = state.wbActiveSessionId;
      const current = state.wbSessions.find((s) => s.id === sid);
      wsClient?.send({ type: "terminal:kill", sessionId: sid });
      window.setTimeout(() => {
        attachWorkbenchSession(sid, current?.title || "Shell 1", guestAgent(sid));
      }, 150);
    });

    document.getElementById("preview-iframe")?.addEventListener("load", () => {
      void showPreviewStatus();
      if (state.pickerEnabled || textMode) {
        sendPickerStateToIframe();
      }
      if (state.appearanceOpen) {
        sendLiveThemeToIframe(state.draftTheme);
      }
    });
  }

  renderMobilePaneSwitch();
  renderWorkbenchTabs();
  renderWorkbenchUrlBanner();
  renderChatFeed();
  paintChatStatus();
  if (terminalOpen) setTerminal(true);
  renderPreviewToolbar();
  renderPreviewChrome();
  syncPreviewIframeSrc(false);
}

const checks = new WorkspaceChecks(escapeHtml, () => {
  state.mobilePane = "tests";
  renderMobilePaneSwitch();
});

function renderMobilePaneSwitch(): void {
  const switchEl = document.getElementById("mobile-pane-switch");
  const splitEl = document.getElementById("design-split-root");
  if (!switchEl || !splitEl) return;

  splitEl.setAttribute("data-mobile-pane", state.mobilePane);
  switchEl.innerHTML = `
    <button id="mob-btn-chat" type="button" aria-pressed="${state.mobilePane === "chat"}" class="mobile-pane-btn ${state.mobilePane === "chat" ? "is-active" : ""}">
      ${icon("edit", 14)}
      <span>Chat</span>
    </button>
    <button id="mob-btn-preview" type="button" aria-pressed="${state.mobilePane === "preview"}" class="mobile-pane-btn ${state.mobilePane === "preview" ? "is-active" : ""}">
      ${icon("eye", 14)}
      <span>Preview</span>
      ${state.mobilePreviewUnread ? '<span class="unread-dot" aria-label="Updated"></span>' : ""}
    </button>
    <button id="mob-btn-tests" type="button" aria-pressed="${state.mobilePane === "tests"}" class="mobile-pane-btn ${state.mobilePane === "tests" ? "is-active" : ""}">Tests</button>
  `;
  document.getElementById("mob-btn-tests")!.onclick = () => {
    state.mobilePane = "tests";
    renderMobilePaneSwitch();
  };
  checks.paint();
  document.getElementById("mob-btn-chat")?.addEventListener("click", () => {
    if (terminalOpen) setTerminal(false);
    state.mobilePane = "chat";
    renderMobilePaneSwitch();

  });
  document.getElementById("mob-btn-preview")?.addEventListener("click", () => {
    state.mobilePane = "preview";
    state.mobilePreviewUnread = false;
    renderMobilePaneSwitch();
  });
}

function activityIconForKind(kind: ActivityCard["kind"]): IconName {
  switch (kind) {
    case "file":
      return "file";
    case "gate":
    case "review":
      return "shield";
    case "heal":
      return "heart-pulse";
    case "rollback":
    case "error":
      return "alert-triangle";
    case "checkpoint":
      return "clock";
    default:
      return "file";
  }
}

function renderActivityGroupHtml(cards: ActivityCard[]): string {
  if (cards.length === 0) return "";
  return `
    <div class="activity-group">
      ${cards
        .map(
          (card) => `
        <div class="activity-item">
          <div class="activity-main">
            <span class="activity-icon is-${escapeHtml(card.kind)}">${icon(activityIconForKind(card.kind), 13)}</span>
            <div style="min-width:0;">
              <div class="activity-title">${escapeHtml(card.title)}</div>
              ${card.detail ? `<div class="activity-detail">${escapeHtml(card.detail)}</div>` : ""}
            </div>
          </div>
          <span class="activity-time tabular">${escapeHtml(formatTimeShort(card.timestamp))}</span>
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

function renderChatFeed(): void {
  const feed = document.getElementById("chat-feed");
  const b = state.bootstrap;
  if (!feed || !b) return;

  const wasNearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 70;
  const messages = b.messages ?? [];
  const cards = b.cards ?? [];

  const cardsByRun = new Map<string, ActivityCard[]>();
  paintChatStatus();
  for (const card of cards) {
    if (!card.runId) continue;
    const list = cardsByRun.get(card.runId) ?? [];
    list.push(card);
    cardsByRun.set(card.runId, list);
  }
  if (!messages.length) {
    feed.innerHTML = chatWelcome();
    return;
  }
  document.getElementById("btn-setup")?.remove();
  const parts: string[] = [];

  for (const msg of messages) {
    if (msg.role === "user") {
      parts.push(`
        <div class="msg-user">
          ${
            msg.selectedElement
              ? `<div class="msg-user-ctx">${icon("mouse-pointer", 11)} <span>${escapeHtml(msg.selectedElement.label)}</span></div>`
              : ""
          }
          <div>${formatSafeRichText(msg.content)}</div>
        </div>
      `);
      continue;
    }

    if (msg.role === "system") {
      parts.push(`<div class="msg-system">${formatSafeRichText(msg.content)}</div>`);
      continue;
    }

    const runCards = msg.runId ? cardsByRun.get(msg.runId) ?? [] : [];


    const article=msg.commitSha && msg.content.match(/\n(\/static\/journal\/[a-z0-9-]+\.html)$/)?.[1];
    parts.push(`
      <article class="msg-assistant">
        <div class="msg-meta">
          <span class="msg-author">ALOHA</span>
          <span class="msg-meta-right">
            ${msg.costUsd !== undefined && msg.costUsd > 0 ? `<span class="cost-badge">~${escapeHtml(formatUsd(msg.costUsd))}</span>` : ""}
            <span class="timestamp">${escapeHtml(formatTimeShort(msg.createdAt))}</span>
          </span>
        </div>
        <div class="msg-body">${formatSafeRichText(article?msg.content.slice(0,-article.length):msg.content,true)}</div>
        ${article?`<button class="btn" data-open-article="${article}">Preview article</button>`:""}
        ${runCards.length ? `<details><summary>Show steps</summary>${renderActivityGroupHtml(runCards)}</details>` : ""}
        ${
          msg.commitSha
            ? `<div class="msg-footer">
                <button type="button" class="btn btn-sm" data-inspect-sha="${escapeHtml(msg.commitSha)}">
                  ${icon("code", 12)}
                  <span class="sha-badge">${escapeHtml(msg.commitSha.slice(0, 7))}</span>
                  <span>Inspect change</span>
                </button>
              </div>`
            : ""
        }
      </article>
    `);
  }

  feed.innerHTML = parts.join("");

  feed.querySelectorAll<HTMLButtonElement>("[data-open-article]").forEach(button=>button.onclick=()=>{
    setPreviewRoute(button.dataset.openArticle!);
    if(phoneLayout.matches){state.mobilePane="preview";renderMobilePaneSwitch();}
    syncPreviewIframeSrc(true);renderPreviewChrome();
  });
  feed.querySelectorAll<HTMLButtonElement>("[data-inspect-sha]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sha = btn.dataset.inspectSha ?? "";
      if (sha) void openDiffInExpert(sha);
    });
  });

  if (wasNearBottom || trackingChat) {
    feed.scrollTop = feed.scrollHeight;
  }
}

function renderComposerSelectionChip(): void {
  const slot = document.getElementById("composer-chip-slot");
  if (!slot) return;
  const sel = state.selectedElement;
  if (!sel) {
    slot.innerHTML = "";
    return;
  }
  slot.innerHTML = `
    <div class="selected-element-chip">
      ${icon("mouse-pointer", 13)}
      <span class="selected-element-text">${escapeHtml(sel.label)}, <span class="mono">${escapeHtml(sel.route)}</span></span>
      <button id="btn-clear-selected-el" type="button" class="chip-clear-btn" aria-label="Remove selected element">
        ${icon("x", 13)}
      </button>
    </div>
  `;
  document.getElementById("btn-clear-selected-el")?.addEventListener("click", () => {
    state.selectedElement = null;
    renderComposerSelectionChip();
  });
}

// Keep a draft until the POST or the status endpoint confirms acceptance.
// A status retry must never erase text written while a previous request was running.
let submittedChat: { files: ReturnType<typeof chatFiles.snapshot>; id: string; text: string; element: SelectedElementContext | null } | null = null;
function acceptChat(id: string) {
  if (submittedChat?.id !== id) return;
  if (draftText === submittedChat.text) {
    draftText = "";
    const field = document.getElementById("chat-input") as HTMLTextAreaElement | null;
    if (field) field.value = "";
  }
  if (state.selectedElement === submittedChat.element) state.selectedElement = null;
  chatFiles.accepted(submittedChat.files);
  submittedChat = null;
  renderComposerSelectionChip();
}

async function followChat() {
  const id = chatRequest();
  if (!id || trackingChat) return;
  trackingChat = true;
  chatError = "";
  paintChatStatus();
  try {
    for (let first=true; ; first=false) {
      if (!first) await new Promise(resolve => window.setTimeout(resolve, 2500));
      const job = await requestJson<{status:string; error?:string; startedAt?:string; progress?:JobProgress}>("/api/chat/" + encodeURIComponent(id), {
        cache:"no-store", signal:AbortSignal.timeout(10000)
      });
      acceptChat(id);
      if (["running","queued","awaiting_approval"].includes(job.status)) {
        started = Date.parse(job.startedAt || "") || started || Date.now();
        jobStage = job.progress || {stage:job.status==="queued" ? "Waiting for workspace" :
          job.status==="awaiting_approval" ? "Waiting for approval" : "Agent working"};
        paintChatStatus();
        if (first) renderPreviewChrome();
        continue;
      }
      if (!["completed","failed","interrupted"].includes(job.status)) break;
      const updated = await studioApi.bootstrap();
      const b = state.bootstrap!;
      b.messages = updated.messages;
      b.cards = updated.cards;
      b.checkpoints = updated.checkpoints;
      b.config = updated.config;
      b.health = updated.health;
      sessionStorage.removeItem(chatStorageKey());
      if (job.status !== "completed") chatError = job.error || "The task stopped. Check History before trying again.";
      renderTopbar();
      if (job.status === "completed") reloadPreviewIframe();
      return;
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      chatError = "No matching job found. Check History before sending again.";
      sessionStorage.removeItem(chatStorageKey());
      return;
    }
  } finally {
    trackingChat = false;
    state.chatPending = false;
    jobStage = undefined;
    started = 0;
    renderPreviewChrome();
    if (chatRequest()) chatError = "Could not confirm completion. Check the original task before sending again.";
    renderChatFeed();
    paintChatStatus();
  }
}

function beginEditorial(text:string,task:Task){
  if(chatFiles.preparing||chatFiles.snapshot().length||trackingChat||state.chatPending||chatRequest()){
    return "Finish the previous task and remove chat attachments first.";
  }
  if(task.insights&&draftText.trim())return "Save or clear the current message first.";
  const field=document.querySelector<HTMLTextAreaElement>("#chat-input");
  if(!field)return "Return to Chat before starting.";
  if(task.research && task.research.mode!=="audit" && !task.research.query && !task.research.urls.length)return "Add a public topic or source link.";
  draftText=field.value=text;
  void submitChatForm(task);
}
async function submitChatForm(task?:Task): Promise<void> {
  const b = state.bootstrap;
  const text = draftText.trim();
  if (!b || !canEdit() || !text || chatFiles.preparing || trackingChat || state.chatPending || chatRequest()) return;
  if(!task && isStudioAdmin() && !chatFiles.snapshot().length && inferResearch(text)){
    showEditorial(text,beginEditorial);return;
  }
  if (needsConnection() && task?.research?.mode!=="audit") {
    startConnection();
    addToast("Connect an AI account first. Your message is still in Chat.", "info");
    return;
  }
  const id = crypto.randomUUID();
  const selectedElement = state.selectedElement;
  const thread = chatThreadKey();
  const contextIds = recentChatIds();
  const attachments = chatFiles.snapshot();
  submittedChat = { files:attachments, id, text: draftText, element: selectedElement };
  started = Date.now();
  jobStage = {stage:attachments.length ? "Sending files" : "Sending request"};
  // Record the server's deterministic message ID before the POST. A reload may
  // interrupt response parsing after the server has already accepted the message.
  sessionStorage.setItem(thread, contextIds[0] ?? "chat:" + id);
  sessionStorage.setItem(chatStorageKey(), id);
  trackingChat = true;
  chatError = "";
  paintChatStatus();
  const field = document.getElementById("chat-input") as HTMLTextAreaElement;
  field.readOnly = true;
  try {
    const result = await requestJson<{userMessage?:ChatMessageRecord}>("/api/chat", {
      method:"POST", headers:{ Prefer:"respond-async" }, signal:AbortSignal.timeout(attachments.length ? 60000 : 15000),
      body:JSON.stringify({ message:text, attachments, selectedElement, requestId:id, contextIds,...task })
    });
    if (result.userMessage) {
      b.messages = upsertById(b.messages, result.userMessage);
      sessionStorage.setItem(thread, contextIds[0] ?? result.userMessage.id);
    }
    acceptChat(id);
  } catch (err) {
    if (err instanceof ApiError && err.status < 500) {
      chatError = err.message;
      submittedChat = null;
      jobStage = undefined;
      started = 0;
      sessionStorage.removeItem(chatStorageKey());
      return;
    }
    // The server may already be working. Only query this exact request.
  } finally {
    field.readOnly = false;
    trackingChat = false;
    renderChatFeed();
    paintChatStatus();
  }
  await followChat();
}

function renderPreviewToolbar(): void {
  const toolbar = document.getElementById("preview-toolbar-root");
  const banner = document.getElementById("picker-banner-root");
  const device = document.getElementById("preview-device-frame");
  const b = state.bootstrap;
  if (!toolbar || !banner || !device || !b) return;

  device.className = `preview-device vp-${escapeHtml(state.viewport)}`;

  toolbar.innerHTML = `
    <div class="preview-toolbar-group">
      <button id="btn-edit-text" type="button" class="btn ${textMode?"btn-primary":""}" aria-label="Edit text" aria-pressed="${textMode}" ${canEdit()?"":"disabled"} title="Edit text directly in the preview">
        ${icon("edit",14)}<span class="btn-label-desktop">Edit text</span>
      </button>
      <button id="btn-click-to-edit" ${canEdit() ? "" : "disabled"} type="button" class="btn ${state.pickerEnabled ? "btn-primary" : ""}" title="Select an element to attach it to your message">
        ${icon("mouse-pointer", 14)}
        <span>${state.pickerEnabled ? "Picking…" : 'Pick<span class="btn-label-desktop"> Element</span>'}</span>
      </button>

      <form id="preview-route-form" class="route-bar">
        <span class="route-prefix">route</span>
        <input id="preview-route-input" class="route-input" type="text" value="${escapeHtml(state.previewRoute)}" aria-label="Preview route" />
      </form>

      <button id="btn-reload-preview" type="button" class="btn btn-icon" title="Reload preview" aria-label="Reload preview">
        ${icon("refresh", 14)}
      </button>
    </div>

    <div class="preview-toolbar-group">
      <div class="segmented" role="group" aria-label="Preview viewport">
        <button type="button" class="seg-btn ${state.viewport === "desktop" ? "is-active" : ""}" data-vp="desktop" title="Desktop viewport">
          ${icon("monitor", 14)}
        </button>
        <button type="button" class="seg-btn ${state.viewport === "tablet" ? "is-active" : ""}" data-vp="tablet" title="Tablet viewport">
          ${icon("tablet", 14)}
        </button>
        <button type="button" class="seg-btn ${state.viewport === "mobile" ? "is-active" : ""}" data-vp="mobile" title="Mobile viewport">
          ${icon("smartphone", 14)}
        </button>
      </div>

      <button id="btn-open-appearance" aria-label="Appearance" type="button" class="btn ${state.appearanceOpen ? "is-active" : ""}">
        ${icon("sliders", 14)}
        <span>Appearance</span>
      </button>
    </div>
  `;

  banner.innerHTML = state.pickerEnabled || textMode
    ? `
      <div class="picker-banner">
        <span>${icon("mouse-pointer", 13)} ${textMode?"Choose a heading or a line of text to edit.":"Select an element, then describe the change in Chat."}</span>
        <button id="btn-cancel-picker" type="button" class="btn btn-sm">Cancel</button>
      </div>
    `
    : "";

  document.getElementById("btn-click-to-edit")?.addEventListener("click", () => {
    textMode=false;
    state.pickerEnabled = !state.pickerEnabled;
    sendPickerStateToIframe();
    renderPreviewToolbar();
  });

  document.getElementById("btn-edit-text")?.addEventListener("click",()=>{
    state.pickerEnabled=false;
    textMode=!textMode;
    sendPickerStateToIframe();
    renderPreviewToolbar();
  });
  document.getElementById("btn-cancel-picker")?.addEventListener("click", () => {
    textMode=false;
    state.pickerEnabled = false;
    sendPickerStateToIframe();
    renderPreviewToolbar();
  });

  document.getElementById("preview-route-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = (document.getElementById("preview-route-input") as HTMLInputElement).value.trim() || "/";
    state.previewRoute = val.startsWith("/") ? val : `/${val}`;
    syncPreviewIframeSrc(true);
    renderPreviewChrome();
  });

  document.getElementById("btn-reload-preview")?.addEventListener("click", () => {
    reloadPreviewIframe();
  });

  toolbar.querySelectorAll<HTMLButtonElement>("[data-vp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.viewport = btn.dataset.vp as ViewportMode;
      renderPreviewToolbar();
    });
  });

  document.getElementById("btn-open-appearance")?.addEventListener("click", () => {
    state.draftTheme = normalizeThemeTokens(b.theme);
    openSideDrawer(state.appearanceOpen ? null : "appearance");
  });
}

function renderPreviewChrome(): void {
  const chrome = document.getElementById("preview-chrome-root");
  const b = state.bootstrap;
  if (!chrome || !b) return;

  const isTurbo = b.config.publishMode === "turbo";
  const pending = b.health.pendingPublishCount ?? 0;
  const statusPill = trackingChat || state.chatPending
    ? '<span class="pill pill-accent">Draft in progress</span>'
    : chatRequest() ? '<span class="pill pill-warning">Check task status</span>'
    : b.config.liveHeld
    ? `<span class="pill pill-accent">Live version held</span>`
    : pending > 0
      ? `<span class="pill pill-warning">${escapeHtml(pending)} unpublished</span>`
      : isTurbo ? `<span class="pill pill-accent">Instant Live</span>`
      : `<span class="pill pill-success">In sync with live</span>`;

  chrome.innerHTML = `
    <div class="preview-chrome-left">
      ${statusPill}
    </div>
    <div class="preview-chrome-right">
      <button id="preview-details" type="button" class="btn btn-sm btn-ghost" title="Review search and sharing metadata">SEO</button>
      <select id="preview-persona-select" class="preview-persona-select" aria-label="Preview persona" title="Preview as role">
        <option value="guest" ${state.previewPersona === "guest" ? "selected" : ""}>As: Guest</option>
        <option value="member" ${state.previewPersona === "member" ? "selected" : ""}>As: Member</option>
        <option value="admin" ${state.previewPersona === "admin" ? "selected" : ""}>As: Admin</option>
      </select>
    </div>
  `;

  chrome.querySelector("#preview-details")?.addEventListener("click",()=>{
    const frame=getPreviewIframe(), origin=getExpectedLiveOrigin();
    if(frame && origin)showPageDetails(frame,origin,b.config.accessMode==="public");
  });
  chrome.querySelector<HTMLSelectElement>("#preview-persona-select")?.addEventListener("change", async (ev) => {
    const persona = (ev.target as HTMLSelectElement).value as PreviewPersona;
    try {
      const res = await studioApi.setPreviewPersona(persona);
      state.previewPersona = res.persona;
      b.previewUrl = res.previewUrl;
      b.previewToken = res.previewToken;
      syncPreviewIframeSrc(true);
      addToast(`Preview switched to ${persona}.`, "info");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Could not switch preview persona.", "danger");
      renderPreviewChrome();
    }
  });
}

// ==================== SIDE DRAWER DISPATCHER (APPEARANCE / SKILLS / HEAL LOG / GUIDE) ====================

type SideDrawerKind = "appearance" | "skills" | "heal" | "guide" | null;

let drawerTriggerId = "";
function openSideDrawer(kind: SideDrawerKind): void {
  if (kind) drawerTriggerId = document.activeElement?.id || "";
  state.appearanceOpen = kind === "appearance";
  state.skillsDrawerOpen = kind === "skills";
  state.healDrawerOpen = kind === "heal";
  if (state.healDrawerOpen) void refreshGuard();
  state.guideDrawerOpen = kind === "guide";
  renderPreviewToolbar();
  renderWorkbenchTabs();
  renderSideDrawer();
  if (!kind) document.getElementById(drawerTriggerId)?.focus();
  else document.getElementById("btn-close-side-drawer")?.focus();
  if (kind === "skills") {
    void loadSkillsDrawerData();
  }
}

function renderSideDrawer(): void {
  const root = document.getElementById("drawer-root");
  if (!root) return;
  if (state.appearanceOpen) {
    renderAppearanceDrawer();
  } else if (state.skillsDrawerOpen) {
    renderSkillsDrawer(root);
  } else if (state.healDrawerOpen) {
    renderHealDrawer(root);
  } else if (state.guideDrawerOpen) {
    renderGuideDrawer(root);
  } else {
    root.innerHTML = "";
  }
}

const STARTER_SKILL_TEMPLATES: Array<{ slug: string; title: string; content: string }> = [
  {
    slug: "aloha-zero-500-guard",
    title: "Zero-500 Verification Guard",
    content: `---
name: aloha-zero-500-guard
description: Verify a grouped change in the isolated ALOHA preview.
---

# Check the affected feature

Preview copy and color changes directly. For layout, run \`aloha-ui --quick /\` with the affected page path. For behavior, run \`aloha-ui --flow 1\` to check the first saved journey. Use synthetic data. Preserve existing tests, error handling and CSRF protections.

Studio runs syntax, safety, six-width UI and configured Kernbox checks on the completed draft. Read the report and fix failures. Avoid repeating full checks after individual writes.
`
  },
  {
    slug: "aloha-ui-designer",
    title: "ALOHA UI Designer",
    content: `---
name: aloha-ui-designer
description: Design calm, fast, zero-build HTMX + CSS pages following ALOHA principles.
---

# ALOHA UI Designer

- Keep markup semantic HTML5 with progressive HTMX enhancements (\`hx-get\`, \`hx-post\`, \`hx-swap\`).
- Reuse CSS custom properties from \`static/aloha-theme.css\` so Appearance presets work seamlessly.
- Prefer clean typography, generous spacing, and accessible focus states over heavy JS frameworks.
`
  },
  {
    slug: "lapis-auth-rbac",
    title: "Lapis Auth & RBAC",
    content: `---
name: lapis-auth-rbac
description: Build secure member login, registration, sessions, and role-based access in Lapis/Lua.
---

# Lapis Auth & RBAC

- Always use \`aloha_auth.hash_password\` / \`aloha_auth.verify_password\` (scrypt) via the Studio bridge.
- Protect mutating POST routes with CSRF tokens and check \`self.current_user.role\` before admin actions.
- Never log plaintext passwords or session secrets.
`
  },
  {
    slug: "sqlite-schema-helper",
    title: "SQLite Schema Helper",
    content: `---
name: sqlite-schema-helper
description: Safely evolve SQLite tables with idempotent migrations and parameterized queries.
---

# SQLite Schema Helper

- Use \`CREATE TABLE IF NOT EXISTS\` and \`ALTER TABLE\` checks so restarts are idempotent.
- Always use parameterized SQL queries (\`?\`) — never concatenate user input into SQL strings.
- Keep tables clean so they are immediately editable in ALOHA Studio's Data & Mail tab.
`
  }
];

async function loadSkillsDrawerData(): Promise<void> {
  state.skillsLoading = true;
  renderSideDrawer();
  try {
    const list = await studioApi.listSkills();
    state.skillsList = list.skills;
    state.skillsHasAgentsMd = list.hasAgentsMd;
    const slugToLoad = state.activeSkillSlug || "__agents__";
    const res = await studioApi.getSkillContent(slugToLoad);
    state.activeSkillSlug = slugToLoad;
    state.activeSkillContent = res.content;
  } catch (err) {
    addToast(err instanceof Error ? err.message : "Failed to load skills.", "danger");
  } finally {
    state.skillsLoading = false;
    if (state.skillsDrawerOpen) renderSideDrawer();
  }
}

async function selectSkillSlug(slug: string): Promise<void> {
  state.activeSkillSlug = slug;
  state.skillsLoading = true;
  renderSideDrawer();
  try {
    const res = await studioApi.getSkillContent(slug);
    state.activeSkillContent = res.content;
  } catch (err) {
    state.activeSkillContent = "";
    addToast(err instanceof Error ? err.message : "Failed to load skill.", "danger");
  } finally {
    state.skillsLoading = false;
    if (state.skillsDrawerOpen) renderSideDrawer();
  }
}

function renderSkillsDrawer(root: HTMLElement): void {
  const isAgents = state.activeSkillSlug === "__agents__";
  root.innerHTML = `
    <div id="side-drawer-backdrop" class="drawer-backdrop">
      <aside class="drawer-panel" role="dialog" aria-label="Skills & AGENTS.md Manager" style="width:min(540px,100vw);">
        <div class="drawer-head">
          <div>
            <h2 class="card-title">Skills &amp; AGENTS.md</h2>
            <p class="card-desc">New agy, Gemini, Claude Code, Codex and OpenCode sessions get the Studio guide. Keep app-specific rules here. Use <code class="mono">aloha-context</code> to see the project notes and tools.</p>
          </div>
          <button id="btn-close-side-drawer" type="button" class="btn btn-ghost btn-icon" aria-label="Close Skills drawer">
            ${icon("x", 16)}
          </button>
        </div>

        <div class="drawer-body" style="gap:14px;">
          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            <button type="button" class="table-pill ${isAgents ? "is-active" : ""}" data-skill-select="__agents__">
              ${icon("file", 12)}
              <span>AGENTS.md</span>
            </button>
            ${state.skillsList
              .map(
                (sk) => `
              <button type="button" class="table-pill ${state.activeSkillSlug === sk.slug ? "is-active" : ""}" data-skill-select="${escapeHtml(sk.slug)}">
                ${icon("file", 12)}
                <span>${escapeHtml(sk.slug)}</span>
              </button>
            `
              )
              .join("")}
          </div>

          <form id="skill-create-form" style="display:flex;gap:8px;">
            <input id="skill-new-slug" class="input mono" type="text" placeholder="new-skill-slug (e.g. newsletter-helper)" style="flex:1;" />
            <button type="submit" class="btn btn-sm">
              ${icon("plus", 12)}
              <span>New Skill</span>
            </button>
          </form>

          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            <span style="font-size:11.5px;color:var(--ink-muted);">1-click starters:</span>
            ${STARTER_SKILL_TEMPLATES.map(
              (tpl) => `
              <button type="button" class="quick-chip" data-skill-template="${escapeHtml(tpl.slug)}">${escapeHtml(tpl.title)}</button>
            `
            ).join("")}
          </div>

          <label class="field" style="flex:1;">
            <span class="field-label mono">${isAgents ? "AGENTS.md" : `.agents/skills/${escapeHtml(state.activeSkillSlug)}/SKILL.md`}</span>
            <textarea id="skill-editor-textarea" class="input mono" rows="16" style="font-size:12px;line-height:1.5;resize:vertical;" ${state.skillsLoading ? "disabled" : ""}>${escapeHtml(state.activeSkillContent)}</textarea>
          </label>
        </div>

        <div class="drawer-foot">
          ${
            !isAgents
              ? `<button id="btn-skill-delete" type="button" class="btn btn-danger btn-sm">${icon("trash", 13)} Delete</button>`
              : `<span style="font-size:11.5px;color:var(--ink-muted);">Workspace-wide agent rules</span>`
          }
          <button id="btn-skill-save" type="button" class="btn btn-primary" ${state.skillsSaving ? "disabled" : ""}>
            ${icon("check", 14)}
            <span>${state.skillsSaving ? "Saving…" : "Save"}</span>
          </button>
        </div>
      </aside>
    </div>
  `;

  document.getElementById("side-drawer-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) openSideDrawer(null);
  });
  document.getElementById("btn-close-side-drawer")?.addEventListener("click", () => openSideDrawer(null));

  root.querySelectorAll<HTMLButtonElement>("[data-skill-select]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slug = btn.dataset.skillSelect || "__agents__";
      void selectSkillSlug(slug);
    });
  });

  document.getElementById("skill-create-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = (document.getElementById("skill-new-slug") as HTMLInputElement).value.trim().toLowerCase();
    const slug = raw.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    if (!slug) {
      addToast("Please enter a valid skill slug (letters, numbers, hyphens).", "warning");
      return;
    }
    const starter = `---\nname: ${slug}\ndescription: Custom ALOHA workspace skill.\n---\n\n# ${slug}\n\nDescribe the conventions, patterns, or checklist the AI CLI should follow.\n`;
    try {
      await studioApi.saveSkill(slug, starter);
      const list = await studioApi.listSkills();
      state.skillsList = list.skills;
      state.activeSkillSlug = slug;
      state.activeSkillContent = starter;
      addToast(`Created skill "${slug}".`, "success");
      renderSideDrawer();
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Failed to create skill.", "danger");
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-skill-template]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tpl = STARTER_SKILL_TEMPLATES.find((t) => t.slug === btn.dataset.skillTemplate);
      if (!tpl) return;
      try {
        await studioApi.saveSkill(tpl.slug, tpl.content);
        const list = await studioApi.listSkills();
        state.skillsList = list.skills;
        state.activeSkillSlug = tpl.slug;
        state.activeSkillContent = tpl.content;
        addToast(`Added starter skill "${tpl.title}".`, "success");
        renderSideDrawer();
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to add template skill.", "danger");
      }
    });
  });

  document.getElementById("btn-skill-save")?.addEventListener("click", async () => {
    const content = (document.getElementById("skill-editor-textarea") as HTMLTextAreaElement).value;
    state.skillsSaving = true;
    renderSideDrawer();
    try {
      await studioApi.saveSkill(state.activeSkillSlug, content);
      const list = await studioApi.listSkills();
      state.skillsList = list.skills;
      state.activeSkillContent = content;
      addToast(`Saved ${state.activeSkillSlug === "__agents__" ? "AGENTS.md" : state.activeSkillSlug}.`, "success");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Failed to save.", "danger");
    } finally {
      state.skillsSaving = false;
      if (state.skillsDrawerOpen) renderSideDrawer();
    }
  });

  document.getElementById("btn-skill-delete")?.addEventListener("click", async () => {
    if (isAgents) return;
    try {
      await studioApi.deleteSkill(state.activeSkillSlug);
      const list = await studioApi.listSkills();
      state.skillsList = list.skills;
      state.activeSkillSlug = "__agents__";
      addToast("Skill deleted.", "info");
      await selectSkillSlug("__agents__");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Failed to delete skill.", "danger");
    }
  });
}

function guardCardDetail(card: ActivityCard) {
  if (!card.detail) return "";
  const detail = `<div style="font-size:12px;color:var(--ink-secondary);white-space:pre-wrap;overflow-wrap:anywhere;">${escapeHtml(card.detail)}</div>`;
  if (card.kind !== "gate" || card.title !== "Release checks passed" || card.detail.length <= 240) return detail;
  return `<details><summary style="cursor:pointer;font-size:12px">Show checks and recommendations</summary>${detail}</details>`;
}

function renderHealDrawer(root: HTMLElement): void {
  const b = state.bootstrap;
  if (!b) return;
  const { health } = b;
  const tripped = health.circuitTrippedFingerprints ?? [];
  const healCards = (b.cards ?? [])
    .filter((c) => c.kind === "heal" || c.kind === "rollback" || c.kind === "error" || c.kind === "gate" || c.kind === "review")
    .slice(-25)
    .reverse();
  const errors = state.errorEvents.filter((e) => e.circuitState !== "healed" && e.circuitState !== "acknowledged").slice(0, 20);
  const hasOpenIssues = health.openErrorsCount > 0 || tripped.length > 0 || health.state === "rolled_back" || health.state === "error";
  const recentLogs = state.cliLogs.slice(-120).join("\n");

  root.innerHTML = `
    <div id="side-drawer-backdrop" class="drawer-backdrop">
      <aside class="drawer-panel" role="dialog" aria-label="Self-Healing & Guard Activity Log" style="width:min(540px,100vw);">
        <div class="drawer-head">
          <div>
            <h2 class="card-title">Self-Healing &amp; Guard Log</h2>
            <p class="card-desc">Live transparency into syntax gates, runtime errors, auto-rollbacks, and self-healing runs.</p>
          </div>
          <button id="btn-close-side-drawer" type="button" class="btn btn-ghost btn-icon" aria-label="Close Self-Healing Log">
            ${icon("x", 16)}
          </button>
        </div>

        <div class="drawer-body" style="gap:14px;">
          <div class="guide-step-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <div style="display:flex;align-items:center;gap:8px;font-weight:600;font-size:13px;">
                <span class="health-dot is-${escapeHtml(health.state)}"></span>
                <span>${escapeHtml(health.label)}</span>
              </div>
              <span class="pill tabular">Open errors: ${escapeHtml(health.openErrorsCount)}</span>
            </div>
            <div style="font-size:12px;color:var(--ink-secondary);">${escapeHtml(health.detail)}</div>${reviewClock(health)}
            <div style="font-size:11.5px;color:var(--ink-muted);">
              Last self-heal: <strong>${escapeHtml(formatDateTime(health.lastHealAt))}</strong>
              ${health.lastReviewSummary && health.lastReviewSummary !== health.detail ? `, Security check: ${escapeHtml(health.lastReviewSummary)}` : ""}
            </div>
            ${
              tripped.length > 0
                ? `<div class="pill pill-danger">Circuit breaker active: <code class="mono">${escapeHtml(tripped.join(", "))}</code></div>`
                : ""
            }
            ${
              hasOpenIssues
                ? `
              <div style="padding-top:4px;">
                <button id="btn-heal-resolve-all" type="button" class="btn btn-primary btn-sm">
                  ${icon("check", 13)}
                  <span>Mark All Resolved</span>
                </button>
              </div>
            `
                : ""
            }
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:11.5px;font-weight:600;color:var(--ink-muted);text-transform:uppercase;letter-spacing:0.04em;">Self-Healing &amp; Guard Timeline</div>
            ${
              healCards.length === 0
                ? `<div style="font-size:12px;color:var(--ink-muted);padding:12px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--bg);">No guard or repair activity recorded yet.</div>`
                : healCards
                    .map(
                      (c) => `
                  <div class="guide-step-card" style="gap:4px;padding:10px 12px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                      <span style="font-weight:600;font-size:12.5px;display:inline-flex;align-items:center;gap:6px;">
                        ${icon(activityIconForKind(c.kind), 13)}
                        <span>${escapeHtml(c.title)}</span>
                      </span>
                      <span class="tabular" style="font-size:11px;color:var(--ink-muted);">${escapeHtml(formatTimeShort(c.timestamp))}</span>
                    </div>
                    ${guardCardDetail(c)}
                  </div>
                `
                    )
                    .join("")
            }
          </div>

          ${
            errors.length > 0
              ? `
            <div style="display:flex;flex-direction:column;gap:8px;">
              <div style="font-size:11.5px;font-weight:600;color:var(--ink-muted);text-transform:uppercase;letter-spacing:0.04em;">Open Runtime Errors (${escapeHtml(errors.length)})</div>
              ${errors
                .map(
                  (err) => `
                <div class="guide-step-card" style="gap:6px;padding:10px 12px;">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <span class="mono" style="font-size:11.5px;font-weight:600;overflow-wrap:anywhere;">${escapeHtml(err.route || "/")}, ${escapeHtml(err.statusCode)}</span>
                    <button type="button" class="btn btn-sm" data-heal-send-err="${escapeHtml(err.fingerprint)}">
                      ${icon("terminal", 11)}
                      <span>Fix in Shell</span>
                    </button>
                  </div>
                  <small>Last seen ${escapeHtml(new Date(err.lastSeenAt).toLocaleString())}, ${escapeHtml(err.circuitState)}</small>
                  <div class="mono" style="font-size:11.5px;color:var(--danger);white-space:pre-wrap;word-break:break-word;">${escapeHtml(err.message)}</div>
                </div>
              `
                )
                .join("")}
            </div>
          `
              : ""
          }

          <div style="display:flex;flex-direction:column;gap:6px;">
            <div style="font-size:11.5px;font-weight:600;color:var(--ink-muted);text-transform:uppercase;letter-spacing:0.04em;">Live Runner Output</div>
            <pre id="heal-cli-stream" class="mono" style="margin:0;padding:10px 12px;border-radius:var(--radius-sm);background:#151412;color:#e7e5e4;font-size:11.5px;max-height:220px;overflow:auto;white-space:pre-wrap;word-break:break-word;">${escapeHtml(recentLogs || "Waiting for self-healing or guard output…")}</pre>
          </div>
        </div>

        <div class="drawer-foot">
          <button id="btn-heal-send-prompt" type="button" class="btn btn-sm">
            ${icon("terminal", 13)}
            <span>Ask AI in Shell to Check Logs</span>
          </button>
          <button id="btn-heal-close-bottom" type="button" class="btn btn-primary btn-sm">Done</button>
        </div>
      </aside>
    </div>
  `;

  document.getElementById("side-drawer-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) openSideDrawer(null);
  });
  document.getElementById("btn-close-side-drawer")?.addEventListener("click", () => openSideDrawer(null));
  document.getElementById("btn-heal-close-bottom")?.addEventListener("click", () => openSideDrawer(null));

  document.getElementById("btn-heal-resolve-all")?.addEventListener("click", async () => {
    try {
      const res = await studioApi.resolveErrors();
      if (state.bootstrap) state.bootstrap.health = res.health;
      state.errorEvents = state.errorEvents.map((e) => ({ ...e, circuitState: "healed", attemptCount: 0 }));
      renderTopbar();
      renderSideDrawer();
      addToast("Marked all errors as resolved.", "success");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Failed to resolve errors.", "danger");
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-heal-send-err]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const fingerprint = btn.dataset.healSendErr || "";
      if (!/^[a-f0-9]{16}$/.test(fingerprint)) return;
      openSideDrawer(null);
      switchPrimaryTab("design");
      suggestTask(`Use aloha-agent status to inspect error ${fingerprint}. Fix it safely. Verify in the affected environment before using aloha-agent ack with the exact timestamp and evidence. `);
    });
  });

  document.getElementById("btn-heal-send-prompt")?.addEventListener("click", () => {
    openSideDrawer(null);
    switchPrimaryTab("design");
    suggestTask("Use aloha-agent status to review open issues and recent checks. Fix the causes and verify affected routes. Acknowledge each verified fix with evidence in the affected environment. ");
  });
}

function renderGuideDrawer(root: HTMLElement): void {
  root.innerHTML = `
    <div id="side-drawer-backdrop" class="drawer-backdrop">
      <aside class="drawer-panel" role="dialog" aria-label="Quick Start Guide">
        <div class="drawer-head">
          <div>
            <h2 class="card-title">ALOHA Quick Start</h2>
            <p class="card-desc">Your live website at <code class="mono">/</code>, your editor at <code class="mono">/_studio</code>.</p>
          </div>
          <button id="btn-close-side-drawer" type="button" class="btn btn-ghost btn-icon" aria-label="Close Quick Start Guide">
            ${icon("x", 16)}
          </button>
        </div>

        <div class="drawer-body" style="gap:12px;">
          <div class="guide-step-card">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="guide-step-num">1</span>
              <strong style="font-size:13px;">Start with a message</strong>
            </div>
            <p style="font-size:12px;color:var(--ink-secondary);margin:0;">
              Describe your idea in <strong>Chat</strong>. Connect an AI account in <strong>Site &amp; Access</strong>, then send your message. Try the result in Preview and describe the next change.
            </p>
          </div>

          <div class="guide-step-card">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="guide-step-num">2</span>
              <strong style="font-size:13px;">Optional developer tools</strong>
            </div>
            <p style="font-size:12px;color:var(--ink-secondary);margin:0;">
              Open <strong>Terminal</strong> for interactive commands. The regular agent buttons give direct access to your draft. Choose <strong>Isolate</strong> for a temporary copy with its own sign-in and review step.
            </p>
            <div>
              <button id="btn-guide-launch-agy" type="button" class="btn btn-primary btn-sm">
                ${icon("terminal", 12)}
                <span>Open agy in Terminal</span>
              </button>
            </div>
          </div>

          <div class="guide-step-card">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="guide-step-num">3</span>
              <strong style="font-size:13px;">Point at elements &amp; drop screenshots</strong>
            </div>
            <p style="font-size:12px;color:var(--ink-secondary);margin:0;">
              Click <strong>Pick Element</strong> on the Live Preview to attach a reference to your next chat message — or drag &amp; drop / paste screenshots directly onto the terminal.
            </p>
          </div>

          <div class="guide-step-card">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="guide-step-num">4</span>
              <strong style="font-size:13px;">Safe Publishing, Time Machine &amp; Self-Healing</strong>
            </div>
            <p style="font-size:12px;color:var(--ink-secondary);margin:0;">
              Read the line below Chat before sending. Safe Preview waits for you to publish. Instant Live publishes changes after checks pass. Use <strong>History</strong> to roll back anytime, <strong>Heal Log</strong> to inspect automatic recovery, and <strong>Site &amp; Access</strong> to control who can visit <code class="mono">/</code>.
            </p>
          </div>
        </div>

        <div class="drawer-foot">
          <button id="btn-guide-done" type="button" class="btn btn-primary btn-sm">Got it</button>
        </div>
      </aside>
    </div>
  `;

  document.getElementById("side-drawer-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) openSideDrawer(null);
  });
  document.getElementById("btn-close-side-drawer")?.addEventListener("click", () => openSideDrawer(null));
  document.getElementById("btn-guide-done")?.addEventListener("click", () => openSideDrawer(null));
  document.getElementById("btn-guide-launch-agy")?.addEventListener("click", () => {
    openSideDrawer(null);
    switchPrimaryTab("design");
    setTerminal(true);
    const agy = WORKBENCH_CLI_LAUNCHERS[0];
    if (agy) void launchWorkbenchCli(agy);
    wbXterm?.focus();
  });
}

// ==================== APPEARANCE ("AUSSEHEN") SLIDE-OVER DRAWER ====================

const PRESET_META: Record<ThemePresetId, { label: string; desc: string }> = {
  clean: { label: "Clean", desc: "Crisp neutral workspace" },
  "warm-paper": { label: "Warm Paper", desc: "Editorial & newsletters" },
  verein: { label: "Verein", desc: "Clubs & community events" },
  "dark-studio": { label: "Dark Studio", desc: "Focused night interface" },
  kompakt: { label: "Kompakt", desc: "Dense tables & portals" }
};

const ACCENT_SWATCHES = ["#0f766e", "#1d4ed8", "#b45309", "#0369a1", "#15803d", "#be123c"];

const FONT_OPTIONS = [
  { label: "System UI", value: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' },
  { label: "Editorial Serif", value: 'Georgia, "Iowan Old Style", "Palatino Linotype", serif' },
  { label: "Humanist Sans", value: '"Inter", "Segoe UI", system-ui, sans-serif' },
  { label: "Monospace Technical", value: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" }
];

function renderAppearanceDrawer(): void {
  const root = document.getElementById("drawer-root");
  const b = state.bootstrap;
  if (!root || !b) return;

  if (!state.appearanceOpen) {
    root.innerHTML = "";
    return;
  }

  const t = state.draftTheme;

  root.innerHTML = `
    <div id="appearance-backdrop" class="drawer-backdrop">
      <aside class="drawer-panel" role="dialog" aria-label="Appearance Settings">
        <div class="drawer-head">
          <div>
            <h2 class="card-title">Appearance (Aussehen)</h2>
            <div class="card-desc">Updates CSS tokens directly — <strong class="tabular">€0.00</strong> AI cost</div>
          </div>
          <button id="btn-close-appearance" type="button" class="btn btn-ghost btn-icon" aria-label="Close appearance drawer">
            ${icon("x", 16)}
          </button>
        </div>

        <div class="drawer-body">
          <div id="theme-mini-preview" class="theme-mini-preview" style="background:${escapeHtml(safeHex(t.background, "#f8fafc"))};border-color:${escapeHtml(safeHex(t.border, "#e2e8f0"))};border-radius:${escapeHtml(t.radiusPx)}px;font-family:${escapeHtml(t.fontSans)};">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span style="font-weight:600;color:${escapeHtml(safeHex(t.text, "#0f172a"))};">Live Style Preview</span>
              <span style="padding:3px 9px;border-radius:${escapeHtml(t.radiusPx)}px;background:${escapeHtml(safeHex(t.accent, "#0f766e"))};color:${escapeHtml(safeHex(t.accentContrast, "#ffffff"))};font-size:11.5px;font-weight:600;">Primary Button</span>
            </div>
            <div style="padding:10px;background:${escapeHtml(safeHex(t.surface, "#ffffff"))};border:1px solid ${escapeHtml(safeHex(t.border, "#e2e8f0"))};border-radius:${escapeHtml(t.radiusPx)}px;color:${escapeHtml(safeHex(t.textMuted, "#475569"))};font-size:12px;">
              Cards, spacing, and typography preview immediately before saving.
            </div>
          </div>

          <div class="field">
            <span class="field-label">Presets</span>
            <div class="preset-grid">
              ${(Object.keys(THEME_PRESETS) as ThemePresetId[])
                .map((id) => {
                  const p = THEME_PRESETS[id];
                  const meta = PRESET_META[id];
                  return `
                  <button type="button" class="preset-card ${t.preset === id ? "is-active" : ""}" data-theme-preset="${escapeHtml(id)}">
                    <div class="preset-dots">
                      <span class="swatch-dot" style="background:${escapeHtml(p.background)};"></span>
                      <span class="swatch-dot" style="background:${escapeHtml(p.surface)};"></span>
                      <span class="swatch-dot" style="background:${escapeHtml(p.accent)};"></span>
                    </div>
                    <div class="preset-name">${escapeHtml(meta.label)}</div>
                    <div class="preset-meta">${escapeHtml(meta.desc)}</div>
                  </button>
                `;
                })
                .join("")}
            </div>
          </div>

          <div class="field">
            <span class="field-label">Color Mode</span>
            <div class="segmented" style="width:fit-content;">
              <button type="button" class="seg-btn ${t.colorMode === "light" ? "is-active" : ""}" data-theme-mode="light">
                ${icon("sun", 13)} Light
              </button>
              <button type="button" class="seg-btn ${t.colorMode === "dark" ? "is-active" : ""}" data-theme-mode="dark">
                ${icon("moon", 13)} Dark
              </button>
            </div>
          </div>

          <div class="field">
            <span class="field-label">Accent Color</span>
            <div class="color-input-row">
              <input id="theme-accent-picker" class="color-picker" type="color" value="${escapeHtml(safeHex(t.accent, "#0f766e"))}" aria-label="Accent color picker" />
              <input id="theme-accent-hex" class="input mono" type="text" value="${escapeHtml(t.accent)}" maxlength="7" aria-label="Accent hex code" />
            </div>
            <div style="display:flex;align-items:center;gap:6px;padding-top:4px;">
              ${ACCENT_SWATCHES.map(
                (hex) => `
                <button type="button" class="swatch-dot" data-accent-swatch="${escapeHtml(hex)}" style="width:20px;height:20px;background:${escapeHtml(hex)};cursor:pointer;" title="${escapeHtml(hex)}" aria-label="Use accent ${escapeHtml(hex)}"></button>
              `
              ).join("")}
            </div>
          </div>

          <div class="color-grid">
            <label class="field">
              <span class="field-label">Background</span>
              <div class="color-input-row">
                <input class="color-picker" type="color" data-token-color="background" value="${escapeHtml(safeHex(t.background, "#f8fafc"))}" />
                <span class="mono" style="font-size:11.5px;color:var(--ink-muted);">${escapeHtml(t.background)}</span>
              </div>
            </label>
            <label class="field">
              <span class="field-label">Surface</span>
              <div class="color-input-row">
                <input class="color-picker" type="color" data-token-color="surface" value="${escapeHtml(safeHex(t.surface, "#ffffff"))}" />
                <span class="mono" style="font-size:11.5px;color:var(--ink-muted);">${escapeHtml(t.surface)}</span>
              </div>
            </label>
            <label class="field">
              <span class="field-label">Text</span>
              <div class="color-input-row">
                <input class="color-picker" type="color" data-token-color="text" value="${escapeHtml(safeHex(t.text, "#0f172a"))}" />
                <span class="mono" style="font-size:11.5px;color:var(--ink-muted);">${escapeHtml(t.text)}</span>
              </div>
            </label>
            <label class="field">
              <span class="field-label">Border</span>
              <div class="color-input-row">
                <input class="color-picker" type="color" data-token-color="border" value="${escapeHtml(safeHex(t.border, "#e2e8f0"))}" />
                <span class="mono" style="font-size:11.5px;color:var(--ink-muted);">${escapeHtml(t.border)}</span>
              </div>
            </label>
          </div>

          <div class="range-field">
            <div class="range-head">
              <span class="field-label">Corner Radius</span>
              <span id="theme-radius-val" class="mono tabular" style="font-size:12px;">${escapeHtml(t.radiusPx)}px</span>
            </div>
            <input id="theme-radius-range" class="range-input" type="range" min="0" max="20" step="1" value="${escapeHtml(t.radiusPx)}" />
          </div>

          <div class="range-field">
            <div class="range-head">
              <span class="field-label">Spacing Density</span>
              <span id="theme-density-val" class="mono tabular" style="font-size:12px;">${escapeHtml(t.density.toFixed(2))}x</span>
            </div>
            <input id="theme-density-range" class="range-input" type="range" min="0.75" max="1.3" step="0.05" value="${escapeHtml(t.density)}" />
          </div>

          <label class="field">
            <span class="field-label">Typography</span>
            <select id="theme-font-select" class="select">
              ${FONT_OPTIONS.map(
                (f) =>
                  `<option value="${escapeHtml(f.value)}" ${t.fontSans === f.value ? "selected" : ""}>${escapeHtml(f.label)}</option>`
              ).join("")}
            </select>
          </label>
        </div>

        <div class="drawer-foot">
          <button id="btn-reset-appearance" type="button" class="btn">Reset</button>
          <button id="btn-save-appearance" type="button" class="btn btn-primary" ${state.appearanceSaving ? "disabled" : ""}>
            ${icon("check", 14)}
            <span>${state.appearanceSaving ? "Saving…" : "Save Appearance"}</span>
          </button>
        </div>
      </aside>
    </div>
  `;

  document.getElementById("appearance-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      closeAppearanceDrawer();
    }
  });
  document.getElementById("btn-close-appearance")?.addEventListener("click", closeAppearanceDrawer);

  root.querySelectorAll<HTMLButtonElement>("[data-theme-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.themePreset as ThemePresetId;
      updateDraftTheme(THEME_PRESETS[id], true);
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-theme-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.themeMode as "light" | "dark";
      const base = mode === "dark" ? THEME_PRESETS["dark-studio"] : THEME_PRESETS.clean;
      updateDraftTheme(
        {
          ...state.draftTheme,
          colorMode: mode,
          background: base.background,
          surface: base.surface,
          text: base.text,
          textMuted: base.textMuted,
          border: base.border
        },
        true
      );
    });
  });

  document.getElementById("theme-accent-picker")?.addEventListener("input", (e) => {
    const val = (e.target as HTMLInputElement).value;
    updateDraftTheme({ ...state.draftTheme, accent: val }, false);
    const hexEl = document.getElementById("theme-accent-hex") as HTMLInputElement | null;
    if (hexEl) hexEl.value = val;
  });

  document.getElementById("theme-accent-hex")?.addEventListener("input", (e) => {
    const val = (e.target as HTMLInputElement).value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(val)) {
      updateDraftTheme({ ...state.draftTheme, accent: val }, false);
      const picker = document.getElementById("theme-accent-picker") as HTMLInputElement | null;
      if (picker) picker.value = val;
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-accent-swatch]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const hex = btn.dataset.accentSwatch ?? "#0f766e";
      updateDraftTheme({ ...state.draftTheme, accent: hex }, true);
    });
  });

  root.querySelectorAll<HTMLInputElement>("[data-token-color]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const key = inp.dataset.tokenColor as "background" | "surface" | "text" | "border";
      updateDraftTheme({ ...state.draftTheme, [key]: inp.value }, false);
    });
  });

  document.getElementById("theme-radius-range")?.addEventListener("input", (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    updateDraftTheme({ ...state.draftTheme, radiusPx: val }, false);
    const label = document.getElementById("theme-radius-val");
    if (label) label.textContent = `${state.draftTheme.radiusPx}px`;
  });

  document.getElementById("theme-density-range")?.addEventListener("input", (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    updateDraftTheme({ ...state.draftTheme, density: val }, false);
    const label = document.getElementById("theme-density-val");
    if (label) label.textContent = `${state.draftTheme.density.toFixed(2)}x`;
  });

  document.getElementById("theme-font-select")?.addEventListener("change", (e) => {
    const val = (e.target as HTMLSelectElement).value;
    updateDraftTheme({ ...state.draftTheme, fontSans: val }, false);
  });

  document.getElementById("btn-reset-appearance")?.addEventListener("click", () => {
    updateDraftTheme(b.theme, true);
  });

  document.getElementById("btn-save-appearance")?.addEventListener("click", async () => {
    state.appearanceSaving = true;
    renderAppearanceDrawer();
    try {
      const res = await studioApi.saveAppearance(state.draftTheme);
      b.theme = normalizeThemeTokens(res.theme);
      state.draftTheme = b.theme;
      if (res.config) b.config = res.config;
      if (res.checkpoint) {
        b.checkpoints = [res.checkpoint, ...b.checkpoints.filter((c) => c.sha !== res.checkpoint!.sha)];
      }
      state.appearanceSaving = false;
      state.appearanceOpen = false;
      renderTopbar();
      renderPreviewToolbar();
      renderPreviewChrome();
      renderAppearanceDrawer();
      reloadPreviewIframe();
      addToast("Appearance saved (€0.00) and recorded in Time Machine.", "success");
    } catch (err) {
      state.appearanceSaving = false;
      renderAppearanceDrawer();
      addToast(err instanceof Error ? err.message : "Failed to save appearance.", "danger");
    }
  });
}

function updateDraftTheme(next: Partial<ThemeTokens>, rerenderDrawer: boolean): void {
  state.draftTheme = normalizeThemeTokens(next);
  sendLiveThemeToIframe(state.draftTheme);
  if (rerenderDrawer) {
    renderAppearanceDrawer();
    return;
  }
  const preview = document.getElementById("theme-mini-preview");
  if (preview) {
    const t = state.draftTheme;
    preview.style.background = safeHex(t.background, "#f8fafc");
    preview.style.borderColor = safeHex(t.border, "#e2e8f0");
    preview.style.borderRadius = `${t.radiusPx}px`;
    preview.style.fontFamily = t.fontSans;
    const inner = preview.querySelector("div:nth-child(2)") as HTMLElement | null;
    if (inner) {
      inner.style.background = safeHex(t.surface, "#ffffff");
      inner.style.borderColor = safeHex(t.border, "#e2e8f0");
      inner.style.borderRadius = `${t.radiusPx}px`;
      inner.style.color = safeHex(t.textMuted, "#475569");
    }
    const btn = preview.querySelector("span:nth-child(2)") as HTMLElement | null;
    if (btn) {
      btn.style.background = safeHex(t.accent, "#0f766e");
      btn.style.color = safeHex(t.accentContrast, "#ffffff");
      btn.style.borderRadius = `${t.radiusPx}px`;
    }
  }
}

function closeAppearanceDrawer(): void {
  state.appearanceOpen = false;
  if (state.bootstrap) {
    state.draftTheme = normalizeThemeTokens(state.bootstrap.theme);
    sendLiveThemeToIframe(state.draftTheme);
  }
  renderPreviewToolbar();
  renderAppearanceDrawer();
}

// ==================== TAB 2: DATA, USERS & MAIL ====================

type TableReview = {name:string; rows:number; candidate:boolean; brokenLinks:number; references:string[]};
let reviewedTables: TableReview[] | null = null;

async function refreshDataTab(): Promise<void> {
  state.dataLoading = true;
  renderMainBody();
  try {
    const [tables, users, mail, review] = await Promise.all([
      studioApi.listTables(),
      studioApi.listUsers(),
      studioApi.getMailFeed(),
      requestJson<TableReview[]>("/api/data/review").catch(()=>null)
    ]);
    reviewedTables = review;
    state.tables = tables;
    state.users = users;
    state.mailLogs = mail.logs;
    if (state.bootstrap && mail.mailEnabled !== undefined) {
      state.bootstrap.config.mailEnabled = mail.mailEnabled;
      if (mail.mailFrom) state.bootstrap.config.mailFrom = mail.mailFrom;
      if (mail.mailTo) state.bootstrap.config.mailTo = mail.mailTo;
    }
    if (!state.selectedTable && tables.length > 0) {
      const preferred = tables.find((t) => !t.name.startsWith("_aloha_")) ?? tables[0];
      state.selectedTable = preferred.name;
    }
    if (state.selectedTable) {
      await loadSelectedTableRows();
    }
    state.dataLoaded = true;
  } catch (err) {
    addToast(err instanceof Error ? err.message : "Failed to load Data, Users & Mail.", "danger");
  } finally {
    state.dataLoading = false;
    if (state.activeTab === "data") renderMainBody();
  }
}

async function loadSelectedTableRows(): Promise<void> {
  if (!state.selectedTable) return;
  const res = await studioApi.getTableRows(state.selectedTable, {
    search: state.tableSearch || undefined,
    limit: 150
  });
  state.tableRows = res.rows;
  state.tableTotal = res.total;
  state.editingRowPk = null;
  state.editingRowDraft = {};
}

function renderDataTab(main: HTMLElement): void {
  const b = state.bootstrap;
  if (!b) return;

  main.innerHTML = `
    <div class="scroll-page">
      <div class="page-container">
        <div class="page-header">
          <div>
            <h1 class="page-title">${state.bootstrap?.standalone ? "Data &amp; Users" : "Data, Users &amp; Cloudron Mail"}</h1>
            <p class="page-subtitle">Manage registered app users and inspect or edit tables.</p>
          </div>
          <div class="data-controls" style="display:flex;align-items:center;gap:8px;">
            <div class="subtabs" role="tablist" aria-label="Data subsections">
              <button type="button" class="subtab ${state.dataSubTab === "users" ? "is-active" : ""}" data-data-sub="users">
                ${icon("users", 14)}
                <span><span class="btn-label-desktop">Site </span>Users</span>
                <span class="pill count-pill" style="background:var(--surface-subtle);">${escapeHtml(state.users.length)}</span>
              </button>
              <button type="button" class="subtab ${state.dataSubTab === "tables" ? "is-active" : ""}" data-data-sub="tables">
                ${icon("table", 14)}
                <span>Tables</span>
                <span class="pill count-pill" style="background:var(--surface-subtle);">${escapeHtml(state.tables.length)}</span>
              </button>
              <button type="button" class="subtab ${state.dataSubTab === "mail" ? "is-active" : ""}" data-data-sub="mail" ${state.bootstrap?.standalone ? 'style="display:none"' : ""}>
                ${icon("mail", 14)}
                <span><span class="btn-label-desktop">Cloudron </span>Mail</span>
                <span class="pill count-pill" style="background:var(--surface-subtle);">${escapeHtml(state.mailLogs.length)}</span>
              </button>
              <button type="button" class="subtab ${state.dataSubTab === "ops" ? "is-active" : ""}" data-data-sub="ops">
                ${icon("clock", 14)}
                <span>Ops</span>
              </button>
            </div>
            <button id="btn-refresh-data" type="button" class="btn" title="Refresh data" ${state.dataLoading ? "disabled" : ""}>
              ${icon("refresh", 14)}
            </button>
          </div>
        </div>

        ${
          state.dataSubTab === "users"
            ? renderUsersSubtabHtml()
            : state.dataSubTab === "tables"
              ? renderTablesSubtabHtml()
              : state.dataSubTab === "mail"
                ? renderMailSubtabHtml(b.config)
                : `<div id="ops-subtab-host"></div>`
        }
      </div>
    </div>
  `;

  main.querySelectorAll<HTMLButtonElement>("[data-data-sub]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.dataSubTab = btn.dataset.dataSub as DataSubTab;
      renderMainBody();
    });
  });

  document.getElementById("btn-refresh-data")?.addEventListener("click", () => {
    if (state.dataSubTab === "ops") {
      renderMainBody();
      return;
    }
    void refreshDataTab();
  });

  if (state.dataSubTab === "users") bindUsersEvents(main);
  else if (state.dataSubTab === "tables") bindTablesEvents(main);
  else if (state.dataSubTab === "mail") bindMailEvents();
  else {
    const opsHost = main.querySelector<HTMLElement>("#ops-subtab-host");
    if (opsHost) {
      void mountOpsSubtab(opsHost, b.user.role ?? "admin", {
        notify: (msg, tone) => addToast(msg, tone === "error" ? "danger" : tone ?? "info"),
        onPreviewReload: () => reloadPreviewIframe()
      });
    }
  }
}

function renderUsersSubtabHtml(): string {
  const q = state.userSearch.trim().toLowerCase();
  const filtered = q
    ? state.users.filter(
        (u) =>
          u.email.toLowerCase().includes(q) ||
          u.display_name.toLowerCase().includes(q) ||
          u.role.toLowerCase().includes(q)
      )
    : state.users;

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Registered Site Users (<span class="mono">_aloha_users</span>)</h2>
          <p class="card-desc">Users who can sign in to your published web application.</p>
        </div>
        <div class="toolbar-actions">
          <div class="search-box">
            ${icon("search", 14)}
            <input id="users-search-input" class="input" type="search" value="${escapeHtml(state.userSearch)}" placeholder="Search name, email, role…" />
          </div>
          <button id="btn-open-create-user" type="button" class="btn btn-primary">
            ${icon("plus", 14)}
            <span>Create User</span>
          </button>
        </div>
      </div>

      ${
        filtered.length === 0
          ? `<div class="empty-state">No users found${q ? ` matching "${escapeHtml(q)}"` : ""}.</div>`
          : `
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Status</th>
                <th>Last Login</th>
                <th>Created</th>
                <th style="text-align:right;">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map(
                  (u) => `
                <tr>
                  <td>
                    <div style="font-weight:600;">${escapeHtml(u.display_name || "Unnamed")}</div>
                    <div style="font-size:11.5px;color:var(--ink-muted);">${escapeHtml(u.email)}</div>
                  </td>
                  <td>
                    <button type="button" class="btn btn-sm ${u.role === "admin" ? "is-active" : ""}" data-toggle-user-role="${escapeHtml(u.id)}" title="Click to switch between Admin and Member">
                      ${icon("shield", 12)}
                      <span>${escapeHtml(u.role)}</span>
                    </button>
                  </td>
                  <td>
                    <button type="button" class="btn btn-sm ${u.disabled ? "btn-danger" : ""}" data-toggle-user-disabled="${escapeHtml(u.id)}" title="Toggle enabled/disabled">
                      <span>${u.disabled ? "Disabled" : "Active"}</span>
                    </button>
                  </td>
                  <td class="timestamp">${escapeHtml(formatDateTime(u.last_login_at))}</td>
                  <td class="timestamp">${escapeHtml(formatDateTime(u.created_at))}</td>
                  <td style="text-align:right;">
                    <div style="display:inline-flex;gap:6px;">
                      <button type="button" class="btn btn-sm" data-reset-user-pw="${escapeHtml(u.id)}">
                        ${icon("key", 12)}
                        <span>Reset Password</span>
                      </button>
                      <button type="button" class="btn btn-sm btn-danger" data-delete-user="${escapeHtml(u.id)}" aria-label="Delete user ${escapeHtml(u.email)}">
                        ${icon("trash", 12)}
                      </button>
                    </div>
                  </td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `
      }
    </div>
  `;
}

function bindUsersEvents(main: HTMLElement): void {
  document.getElementById("users-search-input")?.addEventListener("input", (e) => {
    state.userSearch = (e.target as HTMLInputElement).value;
    const caret = (e.target as HTMLInputElement).selectionStart ?? state.userSearch.length;
    renderMainBody();
    const inp = document.getElementById("users-search-input") as HTMLInputElement | null;
    if (inp) {
      inp.focus();
      inp.setSelectionRange(caret, caret);
    }
  });

  document.getElementById("btn-open-create-user")?.addEventListener("click", () => {
    state.modal = { kind: "create_user" };
    renderModal();
  });

  main.querySelectorAll<HTMLButtonElement>("[data-toggle-user-role]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = Number(btn.dataset.toggleUserRole);
      const user = state.users.find((u) => u.id === id);
      if (!user) return;
      const nextRole = user.role === "admin" ? "member" : "admin";
      btn.disabled = true;
      try {
        const res = await studioApi.updateUser({ id, role: nextRole });
        if (res.users) state.users = res.users;
        else user.role = nextRole;
        addToast(`Updated ${user.email} to ${nextRole}.`, "success");
        renderMainBody();
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to update role.", "danger");
        btn.disabled = false;
      }
    });
  });

  main.querySelectorAll<HTMLButtonElement>("[data-toggle-user-disabled]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = Number(btn.dataset.toggleUserDisabled);
      const user = state.users.find((u) => u.id === id);
      if (!user) return;
      const nextDisabled = user.disabled ? 0 : 1;
      btn.disabled = true;
      try {
        const res = await studioApi.updateUser({ id, disabled: nextDisabled });
        if (res.users) state.users = res.users;
        else user.disabled = nextDisabled;
        addToast(`${user.email} is now ${nextDisabled ? "disabled" : "active"}.`, "success");
        renderMainBody();
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to update user status.", "danger");
        btn.disabled = false;
      }
    });
  });

  main.querySelectorAll<HTMLButtonElement>("[data-reset-user-pw]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.resetUserPw);
      const user = state.users.find((u) => u.id === id);
      if (user) {
        state.modal = { kind: "reset_password", user };
        renderModal();
      }
    });
  });

  main.querySelectorAll<HTMLButtonElement>("[data-delete-user]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.deleteUser);
      const user = state.users.find((u) => u.id === id);
      if (user) {
        state.modal = { kind: "delete_user", user };
        renderModal();
      }
    });
  });
}

function getSelectedTableSchema(): TableSchemaInfo | undefined {
  return state.tables.find((t) => t.name === state.selectedTable);
}

function getRowPk(schema: TableSchemaInfo | undefined, row: Record<string, unknown>, idx: number): { pkCol: string; pkVal: unknown } {
  const explicitPk = schema?.columns.find((c) => c.pk)?.name;
  const pkCol =
    explicitPk ??
    (Object.prototype.hasOwnProperty.call(row, "_aloha_rowid")
      ? "_aloha_rowid"
      : Object.prototype.hasOwnProperty.call(row, "id")
        ? "id"
        : "rowid");
  const pkVal = Object.prototype.hasOwnProperty.call(row, pkCol) ? row[pkCol] : row._aloha_rowid ?? row.id ?? idx;
  return { pkCol, pkVal };
}

function renderTablesSubtabHtml(): string {
  const schema = getSelectedTableSchema();
  const rawCols =
    schema?.columns.length
      ? schema.columns
      : state.tableRows[0]
        ? Object.keys(state.tableRows[0]).map((name) => ({ name, type: "TEXT", pk: name === "id", notnull: false }))
        : [];
  const cols = rawCols.filter((c) => c.name !== "_aloha_rowid");
  const flagged = reviewedTables?.filter(t => t.candidate || t.brokenLinks);
  const selected = flagged?.find(t=>t.name===schema?.name);

  return `
    <div style="display:flex;flex-direction:column;gap:14px;">
      ${isStudioAdmin() && state.bootstrap?.config.accessMode==="only_me" ? previewTransfer : ""}
      ${!flagged ? '<p class="card-desc">Data review unavailable.</p>' : flagged.length ? `
        <section class="card card-pad data-review">
          <strong>Review live data</strong>
          <p class="card-desc">These tables have broken links or no direct references in the live app and draft. Check dynamic queries, integrations and backups before removing anything.</p>
          ${flagged.map(t=>`<button class="btn btn-sm" data-select-table="${escapeHtml(t.name)}">${escapeHtml(t.name)}, ${t.rows} ${t.rows===1 ? "row" : "rows"}, ${t.brokenLinks ? t.brokenLinks+" broken links" : "No reference found"}</button>`).join("")}
        </section>` : ""}
      <div class="table-pills">
        ${
          state.tables.length === 0
            ? `<span class="pill">No tables found yet</span>`
            : state.tables
                .map(
                  (t) => `
              <button type="button" class="table-pill ${t.name === state.selectedTable ? "is-active" : ""}" data-select-table="${escapeHtml(t.name)}">
                <span>${escapeHtml(t.name)}</span>
                <span class="tabular" style="opacity:0.75;">${escapeHtml(t.rowCount)}</span>
              </button>
            `
                )
                .join("")
        }
      </div>

      ${
        schema
          ? `
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">${escapeHtml(schema.name)}</h2>
              ${selected?.candidate && selected.rows <= 2000 ? '<button id="review-cleanup" class="btn btn-sm" type="button">Review table removal</button>' : ""}
              <p class="card-desc tabular">${escapeHtml(state.tableTotal)} ${state.tableTotal===1?"row":"rows"}, ${escapeHtml(cols.length)} ${cols.length===1?"column":"columns"}</p>
            </div>
            <div class="toolbar-actions">
              <form id="table-search-form" class="search-box">
                ${icon("search", 14)}
                <input id="table-search-input" class="input" type="search" value="${escapeHtml(state.tableSearch)}" placeholder="Filter rows…" />
              </form>
              <button id="btn-add-table-row" type="button" class="btn btn-primary">
                ${icon("plus", 14)}
                <span>Add Row</span>
              </button>
              <button id="btn-import-csv" type="button" class="btn">
                ${icon("upload", 14)}
                <span>Import CSV</span>
              </button>
              <button id="btn-export-csv" type="button" class="btn">
                ${icon("download", 14)}
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          ${
            state.tableRows.length === 0
              ? `<div class="empty-state">No rows in <strong>${escapeHtml(schema.name)}</strong>${state.tableSearch ? ` matching "${escapeHtml(state.tableSearch)}"` : ""}.</div>`
              : `
            <div class="data-table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    ${cols
                      .map(
                        (c) => `
                      <th>
                        <span>${escapeHtml(c.name)}</span>
                        ${c.pk ? '<span class="pk-tag">PK</span>' : ""}
                      </th>
                    `
                      )
                      .join("")}
                    <th style="text-align:right;">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${state.tableRows
                    .map((row, idx) => {
                      const { pkCol, pkVal } = getRowPk(schema, row, idx);
                      const rowKey = `${pkCol}:${String(pkVal)}`;
                      const isEditing = state.editingRowPk === rowKey;
                      return `
                      <tr>
                        ${cols
                          .map((c) => {
                            const rawVal = row[c.name];
                            const strVal = rawVal === null || rawVal === undefined ? "" : String(rawVal);
                            if (isEditing && !c.pk) {
                              const draftVal = state.editingRowDraft[c.name] ?? strVal;
                              return `<td><input class="inline-cell-input" data-edit-col="${escapeHtml(c.name)}" value="${escapeHtml(draftVal)}" /></td>`;
                            }
                            return `<td title="${escapeHtml(strVal)}">${rawVal === null || rawVal === undefined ? '<span style="color:var(--ink-faint);">NULL</span>' : escapeHtml(strVal)}</td>`;
                          })
                          .join("")}
                        <td style="text-align:right;">
                          ${
                            isEditing
                              ? `
                            <div style="display:inline-flex;gap:5px;">
                              <button type="button" class="btn btn-sm btn-primary" data-save-row="${escapeHtml(rowKey)}">${icon("check", 12)} Save</button>
                              <button type="button" class="btn btn-sm" data-cancel-row-edit="1">Cancel</button>
                            </div>
                          `
                              : `
                            <div style="display:inline-flex;gap:5px;">
                              <button type="button" class="btn btn-sm" data-start-row-edit="${escapeHtml(idx)}" title="Edit row">${icon("edit", 12)}</button>
                              <button type="button" class="btn btn-sm btn-danger" data-delete-row="${escapeHtml(idx)}" title="Delete row">${icon("trash", 12)}</button>
                            </div>
                          `
                          }
                        </td>
                      </tr>
                    `;
                    })
                    .join("")}
                </tbody>
              </table>
            </div>
          `
          }
        </div>
      `
          : `<div class="card card-pad empty-state">Select a table above to inspect and edit its records.</div>`
      }
    </div>
  `;
}

function bindTablesEvents(main: HTMLElement): void {
  bindTransfer(main);
  main.querySelector<HTMLButtonElement>("#review-cleanup")?.addEventListener("click",async () => {
    const name = state.selectedTable;
    if (!name) return;
    const post = (params:object) => ({method:"POST",body:JSON.stringify(params)});
    try {
      const url = "/api/data/cleanup";
      const plan = await requestJson<TableReview & {revision:string}>(url,post({name}));
      const confirm = window.prompt(`Remove the live table “${name}” and ALL ${plan.rows} rows, including hidden or filtered rows? Studio will take a database snapshot first. Type the exact table name to confirm.`);
      if (confirm !== name) return;
      const result = await requestJson<{snapshot:string}>(url,post({name,revision:plan.revision,confirm}));
      state.selectedTable = "";
      state.tableRows = [];
      await refreshDataTab();
      addToast("Removed table. Backup saved as " + result.snapshot,"success");
    } catch(err) { addToast(err instanceof Error ? err.message : "Cleanup failed.","danger"); }
  });
  main.querySelectorAll<HTMLButtonElement>("[data-select-table]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.selectedTable = btn.dataset.selectTable ?? "";
      state.tableSearch = "";
      try {
        await loadSelectedTableRows();
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to load table rows.", "danger");
      }
      renderMainBody();
    });
  });

  document.getElementById("table-search-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    state.tableSearch = (document.getElementById("table-search-input") as HTMLInputElement).value.trim();
    try {
      await loadSelectedTableRows();
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Filter failed.", "danger");
    }
    renderMainBody();
  });

  document.getElementById("btn-add-table-row")?.addEventListener("click", () => {
    const schema = getSelectedTableSchema();
    if (schema) {
      state.modal = { kind: "add_row", table: schema };
      renderModal();
    }
  });

  document.getElementById("btn-import-csv")?.addEventListener("click", () => {
    if (state.selectedTable) {
      state.modal = { kind: "import_csv", table: state.selectedTable };
      renderModal();
    }
  });

  document.getElementById("btn-export-csv")?.addEventListener("click", async () => {
    if (!state.selectedTable) return;
    try {
      const { blob, filename } = await studioApi.exportTableCsv(state.selectedTable);
      triggerBlobDownload(blob, filename);
      addToast(`Exported ${filename}.`, "success");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "CSV export failed.", "danger");
    }
  });

  main.querySelectorAll<HTMLButtonElement>("[data-start-row-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.startRowEdit);
      const schema = getSelectedTableSchema();
      const row = state.tableRows[idx];
      if (!row) return;
      const { pkCol, pkVal } = getRowPk(schema, row, idx);
      state.editingRowPk = `${pkCol}:${String(pkVal)}`;
      const draft: Record<string, string> = {};
      for (const [k, v] of Object.entries(row)) {
        draft[k] = v === null || v === undefined ? "" : String(v);
      }
      state.editingRowDraft = draft;
      renderMainBody();
    });
  });

  main.querySelectorAll<HTMLInputElement>("[data-edit-col]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const col = inp.dataset.editCol;
      if (col) state.editingRowDraft[col] = inp.value;
    });
  });

  main.querySelectorAll<HTMLButtonElement>("[data-cancel-row-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.editingRowPk = null;
      state.editingRowDraft = {};
      renderMainBody();
    });
  });

  main.querySelectorAll<HTMLButtonElement>("[data-save-row]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const schema = getSelectedTableSchema();
      if (!schema || !state.editingRowPk) return;
      const idx = state.tableRows.findIndex((r, i) => {
        const { pkCol, pkVal } = getRowPk(schema, r, i);
        return `${pkCol}:${String(pkVal)}` === state.editingRowPk;
      });
      if (idx < 0) return;
      const row = state.tableRows[idx];
      const { pkCol, pkVal } = getRowPk(schema, row, idx);
      const updates: Record<string, unknown> = {};
      for (const col of schema.columns) {
        if (!col.pk && Object.prototype.hasOwnProperty.call(state.editingRowDraft, col.name)) {
          updates[col.name] = state.editingRowDraft[col.name];
        }
      }
      btn.disabled = true;
      try {
        await studioApi.updateTableRow(schema.name, pkCol, pkVal, updates);
        await loadSelectedTableRows();
        addToast("Row updated.", "success");
        renderMainBody();
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to update row.", "danger");
        btn.disabled = false;
      }
    });
  });

  main.querySelectorAll<HTMLButtonElement>("[data-delete-row]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.deleteRow);
      const schema = getSelectedTableSchema();
      const row = state.tableRows[idx];
      if (!schema || !row) return;
      const { pkCol, pkVal } = getRowPk(schema, row, idx);
      if (!window.confirm(`Delete the live row ${pkCol} = ${pkVal} from ${schema.name}?`)) return;
      btn.disabled = true;
      try {
        await studioApi.deleteTableRow(schema.name, pkCol, pkVal);
        await loadSelectedTableRows();
        state.tables = await studioApi.listTables();
        addToast("Row deleted.", "success");
        renderMainBody();
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to delete row.", "danger");
        btn.disabled = false;
      }
    });
  });
}

function renderMailSubtabHtml(config: SiteConfig): string {
  return `
    <div style="display:flex;flex-direction:column;gap:14px;">
      <div class="card card-pad" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;">
        <div style="display:flex;flex-direction:column;gap:4px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="card-title">Cloudron Mail Bridge</span>
            <span class="pill ${config.mailEnabled ? "pill-success" : ""}">${config.mailEnabled ? "Active" : "Local Log Only"}</span>
          </div>
          <div style="font-size:12px;color:var(--ink-muted);">
            From: <code class="mono">${escapeHtml(config.mailFrom || "not configured")}</code>,
            Inbox webhook: <code class="mono">/_hooks/mail</code> (${escapeHtml(config.mailTo || config.mailFrom || "site inbox")})
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button id="btn-open-test-mail" type="button" class="btn">
            ${icon("send", 14)}
            <span>Send Test Email</span>
          </button>
          <button id="btn-open-sim-inbound" type="button" class="btn btn-primary">
            ${icon("mail", 14)}
            <span>Simulate Incoming Mail</span>
          </button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Mail Activity Log</h2>
            <p class="card-desc">Outbound messages sent via <code class="mono">aloha.mail</code> and inbound messages routed to <code class="mono">/_hooks/mail</code>.</p>
          </div>
        </div>
        ${
          state.mailLogs.length === 0
            ? `<div class="empty-state">No email activity recorded yet. Send a test email or simulate an incoming email above.</div>`
            : `
          <div class="mail-list">
            ${state.mailLogs
              .map((m) => {
                const statusClass =
                  m.status === "failed"
                    ? "pill-danger"
                    : m.status === "sent" || m.status === "hook_dispatched"
                      ? "pill-success"
                      : "pill-accent";
                return `
                <div class="mail-row">
                  <div class="mail-row-main">
                    <div style="display:flex;flex-wrap:wrap;align-items:center;gap:7px;">
                      <span class="pill">${m.direction === "outbound" ? icon("send", 11) : icon("mail", 11)} ${escapeHtml(m.direction)}</span>
                      <span class="pill ${statusClass}">${escapeHtml(m.status)}</span>
                      <span class="mail-subject">${escapeHtml(m.subject)}</span>
                    </div>
                    <div class="mail-addrs">${escapeHtml(m.fromAddress)} &rarr; ${escapeHtml(m.toAddress)}</div>
                    <div class="mail-preview">${escapeHtml(m.bodyPreview)}</div>
                    ${m.errorMessage ? `<div class="mail-error">${escapeHtml(m.errorMessage)}</div>` : ""}
                  </div>
                  <span class="timestamp" style="font-size:11.5px;color:var(--ink-muted);">${escapeHtml(formatDateTime(m.createdAt))}</span>
                </div>
              `;
              })
              .join("")}
          </div>
        `
        }
      </div>
    </div>
  `;
}

function bindMailEvents(): void {
  document.getElementById("btn-open-test-mail")?.addEventListener("click", () => {
    state.modal = { kind: "test_mail" };
    renderModal();
  });
  document.getElementById("btn-open-sim-inbound")?.addEventListener("click", () => {
    state.modal = { kind: "simulate_inbound_mail" };
    renderModal();
  });
}

// ==================== TAB 3: TIME MACHINE ====================

function getCheckpointOriginMeta(trigger: string): { label: string; ic: IconName; pillClass: string } {
  const t = trigger.toLowerCase();
  if (t === "terminal") return {label:"Terminal",ic:"terminal",pillClass:""};
  if (t.includes("manual")) return {label:"Editor",ic:"code",pillClass:""};
  if (t.includes("review")) return { label: "Security check", ic: "shield", pillClass: "pill-success" };
  if (t.includes("heal")) return { label: "Self-healing", ic: "heart-pulse", pillClass: "pill-warning" };
  if (t.includes("appear")) return { label: "Appearance", ic: "sliders", pillClass: "pill-accent" };
  if (t.includes("restore") || t.includes("rollback")) return { label: "Restore", ic: "undo", pillClass: "" };
  if (t.includes("init") || t.includes("onboard")) return { label: "Site Created", ic: "rocket", pillClass: "pill-accent" };
  return { label: "Your request", ic: "edit", pillClass: "" };
}

function renderTimeMachineTab(main: HTMLElement): void {
  const b = state.bootstrap;
  if (!b) return;
  const live = b.config.publishedCommitSha;
  const held = Boolean(b.config.liveHeld);
  const checkpoints = b.checkpoints.map(cp => ({
    ...cp, isPublished: cp.sha === live, isLastGood: cp.sha === b.config.lastGoodCommitSha
  }));

  const groups: Record<"Today" | "Yesterday" | "Older", CheckpointSummary[]> = {
    Today: [],
    Yesterday: [],
    Older: []
  };
  for (const cp of checkpoints) {
    groups[getDateBucket(cp.createdAt)].push(cp);
  }

  main.innerHTML = `
    <div class="scroll-page">
      <div class="page-container is-narrow">
        <div class="page-header">
          <div>
            <h1 class="page-title">Time Machine</h1>
            <p class="page-subtitle">Choose what visitors see while you keep editing your draft.</p>
          </div>
          <span class="pill pill-success">
            ${icon("shield", 13)}
            <span>${state.bootstrap?.standalone ? "Back up the Studio data directory separately" : "Cloudron full backup runs daily"}</span>
          </span>
        </div>

        <section class="card card-pad live-control" aria-label="Live version">
          <div>
            <h2 class="card-title">${icon(held ? "lock" : "globe", 15)} ${held ? "Live version held" : "Live for visitors"} <code class="sha-badge">${escapeHtml(live?.slice(0, 7) ?? "—")}</code></h2>
            <p class="card-desc">${held
              ? "Edits stay in preview. Releasing the hold leaves this version live until the next publication."
              : "Hold the live version to pause automatic publishing and rollbacks. Your draft stays editable."}</p>
            <p class="card-desc">Publish &amp; hold switches the live code after checks. It keeps your draft and current database. Restore replaces your draft.</p>
          </div>
          ${live ? `<button type="button" id="btn-hold" class="btn">${held ? "Release hold" : "Hold live version"}</button>` : ""}
        </section>
        ${
          checkpoints.length === 0
            ? `<div class="card card-pad empty-state">No saved versions yet. Make an edit in Design or Appearance to create your first checkpoint.</div>`
            : (["Today", "Yesterday", "Older"] as const)
                .filter((bucket) => groups[bucket].length > 0)
                .map(
                  (bucket) => `
              <section class="timeline-group">
                <div class="timeline-group-label">${escapeHtml(bucket)}</div>
                <div class="checkpoint-list">
                  ${groups[bucket]
                    .map((cp) => {
                      const origin = getCheckpointOriginMeta(cp.trigger);
                      const snapSize = formatBytes(cp.snapshotBytes);
                      return `
                      <article class="checkpoint-card ${cp.isPublished ? "is-live" : ""}">
                        <div class="checkpoint-main">
                          <div class="checkpoint-top">
                            <span class="pill ${origin.pillClass}">${icon(origin.ic, 12)} ${escapeHtml(origin.label)}</span>
                            <span class="timestamp" style="font-size:12px;color:var(--ink-muted);"><time datetime="${escapeHtml(cp.createdAt)}">${escapeHtml(new Date(cp.createdAt).toLocaleString([], { dateStyle:"medium", timeStyle:"medium" }))}</time></span>
                            ${cp.isPublished ? `<span class="pill pill-success">${icon("rocket", 11)} Live for visitors</span>` : ""}
                            ${cp.isLastGood ? `<span class="pill pill-accent">${icon("check", 11)} Last good</span>` : ""}
                          </div>
                          <div class="checkpoint-subject">${escapeHtml(cp.subject)}</div>
                          ${cp.reason ? `<p class="checkpoint-reason"><strong>Why</strong> ${escapeHtml(cp.reason)}</p>` : ""}
                          ${cp.fileCount === 1 && cp.files?.length ? `<div class="checkpoint-files">1 file, ${escapeHtml(cp.files[0])}</div>` : cp.files?.length ? `<details class="checkpoint-files">
                            <summary>${escapeHtml(cp.fileCount ?? cp.files.length)} ${cp.fileCount === 1 ? "file" : "files"}, ${escapeHtml(cp.files.slice(0,2).join(", "))}${(cp.fileCount ?? 0)>2 ? " …" : ""}</summary>
                            ${cp.files.map(path=>`<code>${escapeHtml(path)}</code>`).join("")}
                            ${(cp.fileCount ?? 0)>cp.files.length ? "Open Diff to see all changes." : ""}
                          </details>` : ""}
                          <div class="checkpoint-meta">
                            <span class="sha-badge">${escapeHtml(cp.shortSha || cp.sha.slice(0, 7))}</span>
                            <span>${escapeHtml([cp.agent, cp.model].filter(v => v && !["unknown","terminal","default"].includes(v)).join(", "))}</span>
                            ${cp.costUsd > 0 ? `<span class="cost-badge">${escapeHtml(formatUsd(cp.costUsd))}</span>` : ""}
                            ${cp.snapshotDb ? `<span class="tabular">DB snapshot${snapSize ? ` (${escapeHtml(snapSize)})` : ""}</span>` : `<span>Code only</span>`}
                          </div>
                        </div>
                        <div class="version-actions">
                          ${cp.isPublished ? "" : `<button type="button" class="btn btn-sm btn-primary" data-live-sha="${escapeHtml(cp.sha)}">${icon("rocket", 13)} Publish &amp; hold</button>`}
                          <button type="button" class="btn btn-sm" data-diff-sha="${escapeHtml(cp.sha)}">
                            ${icon("code", 13)}
                            <span>Diff</span>
                          </button>
                          <button type="button" class="btn btn-sm" data-restore-sha="${escapeHtml(cp.sha)}">
                            ${icon("undo", 13)}
                            <span>Restore</span>
                          </button>
                        </div>
                      </article>
                    `;
                    })
                    .join("")}
                </div>
              </section>
            `
                )
                .join("")
        }
      </div>
    </div>
  `;

  const chooseLive = async (button: HTMLButtonElement) => {
    const sha = button.dataset.liveSha || live;
    if (!sha || !live) return;
    const switching = sha !== live;
    if (switching && !window.confirm(
      `Publish and hold ${sha.slice(0, 7)} for visitors? This tests the saved code against fresh data. Check compatibility with your current database. Your draft and database will not be restored.`
    )) return;
    if (!switching && held && b.config.publishMode === "turbo" &&
        !window.confirm("Resume Instant Live? The next successful edit can replace the live version.")) return;
    const hold = switching || !held;
    main.querySelectorAll<HTMLButtonElement>("[data-live-sha], #btn-hold, [data-restore-sha]").forEach(el => el.disabled = true);
    button.textContent = switching ? "Testing version…" : "Saving…";
    try {
      const res = await studioApi.publish(sha, hold, live);
      if (res.config) b.config = res.config;
      if (res.health) b.health = res.health;
      if (res.checkpoints) b.checkpoints = res.checkpoints;
      addToast(hold ? `Live version ${sha.slice(0, 7)} held.` : "Hold released. Live code unchanged.", "success");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Could not switch live version.", "danger");
    } finally {
      renderTopbar();
      if (state.activeTab === "history") renderMainBody();
    }
  };
  main.querySelectorAll<HTMLButtonElement>("[data-live-sha], #btn-hold").forEach(btn => {
    btn.addEventListener("click", () => void chooseLive(btn));
  });

  main.querySelectorAll<HTMLButtonElement>("[data-diff-sha]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sha = btn.dataset.diffSha ?? "";
      if (sha) void openDiffInExpert(sha);
    });
  });

  main.querySelectorAll<HTMLButtonElement>("[data-restore-sha]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sha = btn.dataset.restoreSha ?? "";
      const cp = b.checkpoints.find((c) => c.sha === sha);
      if (cp) {
        state.modal = { kind: "restore", checkpoint: cp };
        renderModal();
      }
    });
  });
}

// ==================== TAB 4: SHARE & AI ====================

let pendingAccount: AiAccount | null | undefined;
let onboardingAccount = true;
let returnToSetup = false;

function accountControls(id: AiAccount, installed: boolean): string {
  return `
    <div class="field" data-account-panel>
      <p class="card-desc">Use ${AI_ACCOUNTS[id].label} and its default model for edits, reviews and repairs. Test screenshots are sent to this account for visual review. The provider’s plan limits apply. The API budget does not cover account usage. Everyone with Studio access can use this connection.</p>
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px">
        <button type="button" class="btn" data-account-login>${installed ? "Sign in" : "Install &amp; sign in"}</button>
        <button type="button" class="btn" data-account-logout hidden>Sign out</button>
        <output aria-live="polite" data-account-status>${installed ? "Checking sign-in…" : "CLI installation required"}</output>
      </div>
    </div>`;
}

function bindAccountControls(root: HTMLElement, id: AiAccount, setup: boolean): void {
  const button = root.querySelector<HTMLButtonElement>("[data-account-login]")!;
  const status = root.querySelector<HTMLElement>("[data-account-status]")!;
  const signOut = root.querySelector<HTMLButtonElement>("[data-account-logout]")!;
  signOut.style.display = "none";
  signOut.addEventListener("click", async () => {
    signOut.disabled = true;
    try {
      await studioApi.signOutAccount(id);
      proceed.disabled = true;
      status.textContent = "Signed out. Account runs are paused until you sign in again.";
      button.textContent = "Sign in";
      signOut.style.display = "none";
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : "Sign-out failed";
    } finally {
      signOut.disabled = false;
    }
  });
  const proceed = root.querySelector<HTMLButtonElement>(setup ? "#ob-next-btn" : "#save-ai-account")!;
  proceed.disabled = true;
  const installed = () => state.bootstrap?.cliTools.some(tool => tool.id === id && tool.installed);
  if (installed()) {
    void studioApi.accountStatus(id).then(result => {
      status.textContent = result.authenticated ? "Signed in" : "Sign-in required";
      signOut.hidden = !result.authenticated;
      signOut.style.display = result.authenticated ? "" : "none";
      button.textContent = result.authenticated ? "Switch account" : "Sign in";
      proceed.disabled = !result.authenticated;
    }).catch(() => { status.textContent = "Could not check sign-in"; });
  }
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      if (!installed()) {
        status.textContent = "Installing CLI…";
        const res = await studioApi.installCliTool(id);
        if (state.bootstrap && res.cliTools) state.bootstrap.cliTools = res.cliTools;
        if (!installed()) throw Error("Installation failed. Check the server logs.");
      }
      if (!button.isConnected) return;
      returnToSetup = setup;
      openCliTerminal(AI_ACCOUNTS[id].preset);
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : "Sign-in failed";
    } finally {
      button.disabled = false;
    }
  });
}

function finishLoginTerminal(): void {
  stopCliTerminal();
  state.terminalUrl = null;
  state.terminalOutput = "";
  state.modal = returnToSetup ? { kind: "onboarding", step: 1 } : { kind: "none" };
  returnToSetup = false;
  renderModal();
  if (state.activeTab === "settings") renderMainBody();
}

function renderShareAiTab(main: HTMLElement): void {
  const b = state.bootstrap;
  if (!b) return;
  const { config, secrets } = b;

  const current = config.agentConfig.accountAdapter;
  const selected = pendingAccount !== undefined ? pendingAccount : isAiAccount(current) ? current : null;

  const accessCards: Array<{ id: AccessMode; title: string; desc: string; ic: IconName }> = [
    { id: "only_me", title: "Only Me", desc: "Protected by your Studio owner login", ic: "lock" },
    { id: "cloudron_team", title: "Cloudron Team", desc: "Signed-in users on your Cloudron server", ic: "users" },
    { id: "password", title: "Password", desc: "Shared link plus a site passphrase", ic: "key" },
    { id: "invite", title: "Invite Links", desc: "Time-limited, revocable visitor invite links", ic: "external-link" },
    { id: "public", title: "Public", desc: "Open to everyone at /", ic: "globe" }
  ];

  main.innerHTML = `
    <div class="scroll-page">
      <div class="page-container is-narrow">
        <div class="page-header">
          <div>
            <h1 class="page-title">Site &amp; Access</h1>
            <p class="page-subtitle">Your live website is served at <code class="mono">/</code> and this console at <code class="mono">/_studio</code> with ${state.bootstrap?.standalone ? "local sign-in" : "Cloudron OIDC"}.</p>
          </div>
        </div>

        <section class="card card-pad" style="display:grid;gap:12px;">
          <h2 class="card-title">AI account</h2>
          <p class="card-desc">Use your existing subscription without entering a model API key. Currently using ${isAiAccount(current) ? AI_ACCOUNTS[current].label : escapeHtml(config.agentConfig.adapter)}.</p>
          <label class="field">
            <span class="field-label">Connection for automatic tasks</span>
            <select class="select" id="ai-account">
              <option value="">Configured adapter, ${escapeHtml(config.agentConfig.adapter)}</option>
              ${Object.entries(AI_ACCOUNTS).map(([id, item]) => `<option value="${id}" ${selected === id ? "selected" : ""}>${item.label}</option>`).join("")}
            </select>
          </label>
          ${selected ? accountControls(selected, b.cliTools.some(tool => tool.id === selected && tool.installed)) : ""}
          <div><button class="btn btn-primary" id="save-ai-account" type="button" ${!selected && !current ? "disabled" : ""}>${selected ? "Use account" : "Use configured adapter"}</button></div>
        </section>

        <details class="card card-pad cli-manager" id="cli-manager">
          <summary class="card-title">CLI Manager</summary>
          <p class="card-desc">Studio checks installed tools daily. Auto-update is optional for each tool. A pin pauses updates. Switching or rolling back to a specific version pins it. Finish active commands before updating.</p>
          <output role="status"></output>
          <div data-tools></div>
        </details>
        ${panels}
        <!-- 1. Site Access & Publishing -->
        <section class="card card-pad" style="display:flex;flex-direction:column;gap:16px;">
          <div>
            <h2 class="card-title">1. Who can open this site?</h2>
            <p class="card-desc">Controls visitor access to <code class="mono">/</code>. The console at <code class="mono">/_studio</code> requires a Studio login.</p>
          </div>

          <div class="access-grid">
            ${accessCards
              .filter(c => !state.bootstrap?.standalone || c.id !== "cloudron_team")
              .map(
                (c) => `
              <button type="button" class="access-card ${config.accessMode === c.id ? "is-active" : ""}" data-access-mode="${escapeHtml(c.id)}">
                <div class="access-title">${icon(c.ic, 14)} <span>${escapeHtml(c.title)}</span></div>
                <div class="access-desc">${escapeHtml(c.desc)}</div>
              </button>
            `
              )
              .join("")}
          </div>

          ${
            config.accessMode === "password"
              ? `
            <form id="site-password-form" class="toolbar-row" style="padding:12px;border-radius:var(--radius-sm);background:var(--bg);border:1px solid var(--border);">
              <label class="field" style="flex:1;min-width:220px;">
                <span class="field-label">Visitor Passphrase</span>
                <input id="site-password-input" class="input" type="password" value="${escapeHtml(state.draftSitePassword)}" placeholder="Enter new site passphrase…" />
              </label>
              <button type="submit" class="btn btn-primary" style="align-self:flex-end;">Save Passphrase</button>
            </form>
          `
              : ""
          }

          <div class="divider"></div>

          <div class="toolbar-row">
            <div>
              <div style="font-weight:600;font-size:13px;">Publishing Mode</div>
              <div style="font-size:12px;color:var(--ink-muted);">Safe mode waits for you to publish. Instant Live publishes automatically after checks pass.</div>
            </div>
            <div class="segmented">
              <button type="button" class="seg-btn ${config.publishMode === "safe" ? "is-active" : ""}" data-publish-mode="safe">
                ${icon("shield", 13)}
                <span>Safe Preview &rarr; Publish</span>
              </button>
              <button type="button" class="seg-btn ${config.publishMode === "turbo" ? "is-active" : ""}" data-publish-mode="turbo">
                ${icon("zap", 13)}
                <span>Instant Live</span>
              </button>
            </div>
          </div>

          <section class="field">
            <strong>Automatic draft checks</strong>
            <p>The preview refreshes as you edit. Studio groups terminal changes after a pause and checks managed AI edits at the end of each turn. Open Tests for the results.</p>
            <p>Firefox checks every draft at 320, 375, 390, 430, 768 and 1366 px using fresh SQLite data. Add ui-checks.json for specific user journeys. ${b.kernboxEnabled ? "Kernbox also checks Lua and SQLite." : "Optional tests/kernbox.lua and tests/kernbox.sql run offline in Unkernel."}</p>
            <p>${config.agentConfig.accountAdapter ? "Your signed-in AI reviews test screenshots. Account limits apply." : "Connect an AI account for screenshot review. AI repairs can incur costs."}
            ${config.liveHeld || config.publishMode === "safe" ? "Repairs stay in preview." : "Instant Live publishes successful repairs automatically."}</p>
            <label><input type="checkbox" id="terminal-auto-repair" form="site-meta-form" ${config.agentConfig.terminalAutoRepair ? "checked" : ""}>
              Automatically repair failed terminal edits using the selected AI account</label>
            <p>Optional. Uses your account quota and the repair limit in Project memory. Leave off to choose Fix with AI yourself.</p>
          </section>

          <form id="site-meta-form" class="form-grid-2">
            <label class="field">
              <span class="field-label">Site Name</span>
              <input id="settings-site-name" class="input" type="text" value="${escapeHtml(config.siteName)}" required />
            </label>
            <label class="field">
              <span class="field-label">Allowed Internal Hosts (Optional)</span>
              <input id="settings-allowed-hosts" class="input mono" type="text" value="${escapeHtml((config.allowedInternalHosts ?? []).join(", "))}" placeholder="ollama.internal, api.local" />
            </label>
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:14px;">
              <label class="check-row">
                <input id="settings-safe-mode" type="checkbox" ${config.safeMode ? "checked" : ""} />
                <span>Lua Sandbox Safe Mode (blocks <code class="mono">ffi</code> / <code class="mono">os.execute</code>)</span>
              </label>
              <label class="check-row">
                <input id="settings-agent-review" type="checkbox" ${config.agentConfig.agentReviewEnabled ? "checked" : ""} />
                <span>Let the AI review and fix saved code. Sends code to your agent and may incur costs. Turbo publishes fixes automatically.</span>
              </label>
              <label class="check-row" ${state.bootstrap?.standalone ? 'style="display:none"' : ""}>
                <input id="settings-mail-enabled" type="checkbox" ${config.mailEnabled ? "checked" : ""} />
                <span>Enable Cloudron Mail</span>
              </label>
            </div>
            <div style="display:flex;justify-content:flex-end;align-items:center;">
              <button type="submit" class="btn btn-primary">Save Site Settings</button>
            </div>
          </form>
        </section>

        <!-- 2. App Secrets Vault -->
        <section class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">2. App Secrets Vault (AES-256-GCM)</h2>
              <p class="card-desc">Store encrypted app secrets (e.g. webhook tokens or third-party API keys). Values are write-only and never readable by visitors.</p>
            </div>
          </div>

          <div class="card-pad" style="display:flex;flex-direction:column;gap:14px;">
            <form id="secret-add-form" class="toolbar-row" style="align-items:flex-end;">
              <label class="field" style="flex:1;min-width:190px;">
                <span class="field-label">Secret Name</span>
                <input id="secret-name-input" class="input mono" type="text" value="${escapeHtml(state.draftSecretName)}" placeholder="STRIPE_WEBHOOK_SECRET" required />
              </label>
              <label class="field" style="flex:2;min-width:220px;">
                <span class="field-label">Secret Value</span>
                <input id="secret-value-input" class="input mono" type="password" value="${escapeHtml(state.draftSecretValue)}" placeholder="whsec_…" required autocomplete="off" />
              </label>
              <button type="submit" class="btn btn-primary">
                ${icon("key", 14)}
                <span>Save Secret</span>
              </button>
            </form>
          </div>

          ${
            secrets.length === 0
              ? `<div class="empty-state" style="border-top:1px solid var(--border);">No secrets stored in vault yet.</div>`
              : `
            <div class="data-table-wrap" style="border-top:1px solid var(--border);">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Secret Name</th>
                    <th>Stored Value</th>
                    <th>Last Updated</th>
                    <th style="text-align:right;">Remove</th>
                  </tr>
                </thead>
                <tbody>
                  ${secrets
                    .map(
                      (s) => `
                    <tr>
                      <td class="mono" style="font-weight:600;">${escapeHtml(s.name)}</td>
                      <td class="mono tabular" style="color:var(--ink-muted);">•••••••• (${escapeHtml(s.valueLength)} chars)</td>
                      <td class="timestamp">${escapeHtml(formatDateTime(s.updatedAt))}</td>
                      <td style="text-align:right;">
                        <button type="button" class="btn btn-sm btn-danger" data-delete-secret="${escapeHtml(s.name)}" aria-label="Delete ${escapeHtml(s.name)}">
                          ${icon("trash", 12)}
                        </button>
                      </td>
                    </tr>
                  `
                    )
                    .join("")}
                </tbody>
              </table>
            </div>
          `
          }
        </section>

        <!-- 2b. Invites, Studio Roles, Host-Scoped App Secrets, Owner Alerts & Git Sync -->
        <div id="site-ops-panels"></div>

        <!-- 3. Zero Lock-in Export -->
        <section class="card card-pad toolbar-row">
          <div>
            <h2 class="card-title">3. Standalone App Export (.tar.gz)</h2>
            <p class="card-desc">Download your complete OpenResty/Lapis app, SQLite database, and Dockerfile anytime — zero lock-in.</p>
          </div>
          <button id="btn-download-tar" type="button" class="btn">
            ${icon("download", 14)}
            <span>App + database</span>
          </button>
          <button id="btn-download-check" type="button" class="btn" title="Saved Lua and EtLua source with a compile check, without the database">
            ${icon("download", 14)}
            <span>Kernbox check, code only</span>
          </button>
        </section>
      </div>
    </div>
  `;

  mountQuality(main, escapeHtml);
  mountCliManager(main.querySelector<HTMLDetailsElement>("#cli-manager")!, tools => { b.cliTools = tools; });
  const opsPanelsHost = main.querySelector<HTMLElement>("#site-ops-panels");
  if (opsPanelsHost) {
    mountSiteOperationsCards(
      opsPanelsHost,
      {
        config: b.config,
        role: b.user.role ?? "admin",
        appSecrets: b.appSecrets ?? [],
        originIsolation: b.originIsolation
      },
      {
        notify: (msg, tone) => addToast(msg, tone === "error" ? "danger" : tone ?? "info"),
        onConfigUpdated: (nextCfg) => {
          b.config = nextCfg;
          renderTopbar();
        },
        onPreviewReload: () => reloadPreviewIframe()
      }
    );
  }
  main.querySelector("#ai-account")?.addEventListener("change", event => {
    const id = (event.target as HTMLSelectElement).value;
    pendingAccount = isAiAccount(id) ? id : null;
    renderShareAiTab(main);
  });
  if (selected) bindAccountControls(main, selected, false);
  main.querySelector("#save-ai-account")?.addEventListener("click", async () => {
    try {
      const res = await studioApi.saveSettings({ agentConfig: { accountAdapter: selected } });
      pendingAccount = undefined;
      b.config = res.config;
      if (connectFromChat) {
        connectFromChat = false;
        switchPrimaryTab("design");
        document.getElementById("chat-input")?.focus();
      } else renderMainBody();
      addToast("AI connection saved.", "success");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Could not save AI connection.", "danger");
    }
  });

  main.querySelectorAll<HTMLButtonElement>("[data-access-mode]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const mode = btn.dataset.accessMode as AccessMode;

      try {
        const res = await studioApi.saveSettings({
          accessMode: mode
        });
        b.config = res.config;
        if (res.health) b.health = res.health;
        renderTopbar();
        renderMainBody();
        addToast(`Access updated to "${mode.replace("_", " ")}".`, "success");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to update access mode.", "danger");
      }
    });
  });

  document.getElementById("site-password-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = (document.getElementById("site-password-input") as HTMLInputElement).value;
    if (!val.trim()) {
      addToast("Please enter a passphrase first.", "warning");
      return;
    }
    try {
      const res = await studioApi.saveSettings({ accessMode: "password", sitePassword: val });
      b.config = res.config;
      state.draftSitePassword = "";
      addToast("Site passphrase updated.", "success");
      renderMainBody();
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Failed to save passphrase.", "danger");
    }
  });

  main.querySelectorAll<HTMLButtonElement>("[data-publish-mode]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const publishMode = btn.dataset.publishMode as PublishMode;
      try {
        const res = await studioApi.saveSettings({ publishMode });
        b.config = res.config;
        renderTopbar();
        renderMainBody();
        addToast(
          res.config.liveHeld ? "Live version held. This mode applies after release." : publishMode === "safe"
            ? "Safe Mode enabled: review changes in Preview before publishing."
            : "Instant Live enabled: validated changes go live automatically.",
          "success"
        );
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to switch publishing mode.", "danger");
      }
    });
  });

  document.getElementById("site-meta-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const siteName = (document.getElementById("settings-site-name") as HTMLInputElement).value.trim() || config.siteName;
    const hostsRaw = (document.getElementById("settings-allowed-hosts") as HTMLInputElement).value;
    const allowedInternalHosts = hostsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const safeMode = (document.getElementById("settings-safe-mode") as HTMLInputElement).checked;
    const mailEnabled = (document.getElementById("settings-mail-enabled") as HTMLInputElement).checked;

    try {
      const agentReviewEnabled = (document.getElementById("settings-agent-review") as HTMLInputElement).checked;
      const res = await studioApi.saveSettings({
        siteName, allowedInternalHosts, safeMode, mailEnabled,
        agentConfig: { agentReviewEnabled, terminalAutoRepair: (document.getElementById("terminal-auto-repair") as HTMLInputElement).checked, ...(agentReviewEnabled ? { autoReviewEnabled: true } : {}) }
      });
      b.config = res.config;
      renderTopbar();
      renderMainBody();
      addToast("Site settings saved.", "success");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Failed to save site settings.", "danger");
    }
  });

  document.getElementById("secret-add-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = (document.getElementById("secret-name-input") as HTMLInputElement).value.trim();
    const value = (document.getElementById("secret-value-input") as HTMLInputElement).value;
    if (!name || !value) return;
    try {
      const res = await studioApi.saveSecret({ name, value });
      b.secrets = res.secrets;
      state.draftSecretValue = "";
      addToast(`Secret ${name} encrypted and saved.`, "success");
      renderMainBody();
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Failed to save secret.", "danger");
    }
  });

  main.querySelectorAll<HTMLButtonElement>("[data-delete-secret]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const name = btn.dataset.deleteSecret ?? "";
      if (!name) return;
      btn.disabled = true;
      try {
        const res = await studioApi.deleteSecret(name);
        b.secrets = res.secrets;
        addToast(`Removed secret ${name}.`, "info");
        renderMainBody();
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to delete secret.", "danger");
        btn.disabled = false;
      }
    });
  });

  async function downloadArchive(mode: "full" | "check") {
    try {
      const { blob, filename } = await studioApi.downloadStandaloneArchive(mode);
      triggerBlobDownload(blob, filename);
      addToast(`Downloading ${filename}…`, "success");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Export archive failed.", "danger");
    }
  }
  document.getElementById("btn-download-tar")?.addEventListener("click", () => downloadArchive("full"));
  document.getElementById("btn-download-check")?.addEventListener("click", () => downloadArchive("check"));
}

// ==================== EXPERT MODE DRAWER (</>) ====================

async function toggleExpertDrawer(): Promise<void> {
  state.expertOpen = !state.expertOpen;
  renderTopbar();
  renderExpertDrawer();
  if (state.expertOpen && !state.filesLoaded) {
    await loadExpertFiles();
  }
}

async function openDiffInExpert(sha: string): Promise<void> {
  state.expertOpen = true;
  state.expertTab = "diff";
  state.diffSha = sha;
  state.diffLoading = true;
  state.diffText = "";
  renderTopbar();
  renderExpertDrawer();
  try {
    const res = await studioApi.getCheckpointDiff(sha);
    state.diffText = res.diff;
  } catch (err) {
    state.diffText = err instanceof Error ? `Error loading diff: ${err.message}` : "Failed to load diff.";
  } finally {
    state.diffLoading = false;
    if (state.expertOpen && state.expertTab === "diff") renderExpertBody();
  }
}

async function loadExpertFiles(): Promise<void> {
  try {
    state.files = await studioApi.listFiles();
    state.filesLoaded = true;
    if (!state.activeFilePath && state.files.length > 0) {
      const preferred =
        state.files.find((f) => f.path === "app.lua") ??
        state.files.find((f) => f.path === "AGENTS.md") ??
        state.files[0];
      await openExpertFile(preferred.path);
    } else if (state.expertOpen) {
      renderExpertBody();
    }
  } catch (err) {
    addToast(err instanceof Error ? err.message : "Failed to load file tree.", "danger");
  }
}

async function openExpertFile(path: string): Promise<void> {
  state.activeFilePath = path;
  state.gateResult = null;
  try {
    const res = await studioApi.getFileContent(path);
    state.activeFileContent = res.content;
    state.activeFileDirty = false;
  } catch (err) {
    state.activeFileContent = "";
    addToast(err instanceof Error ? err.message : `Failed to load ${path}.`, "danger");
  }
  if (state.expertOpen && state.expertTab === "files") {
    renderExpertBody();
  }
}

function renderExpertDrawer(): void {
  const root = document.getElementById("expert-root");
  if (!root) return;

  if (!state.expertOpen) {
    root.innerHTML = "";
    return;
  }

  root.innerHTML = `
    <div id="expert-backdrop" class="drawer-backdrop">
      <aside class="drawer-panel is-wide" role="dialog" aria-label="Expert Mode">
        <div class="drawer-head">
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;">
            <span class="expert-title">
              ${icon("code", 15)} Expert Mode
            </span>
            <div class="subtabs">
              <button type="button" class="subtab ${state.expertTab === "files" ? "is-active" : ""}" data-expert-tab="files">
                ${icon("file", 13)} <span>Code<span class="btn-label-desktop"> &amp; Lua Gate</span></span>
              </button>
              <button type="button" class="subtab ${state.expertTab === "diff" ? "is-active" : ""}" data-expert-tab="diff">
                ${icon("clock", 13)} <span><span class="btn-label-desktop">Commit </span>Diff</span>
              </button>
              <button type="button" class="subtab ${state.expertTab === "logs" ? "is-active" : ""}" data-expert-tab="logs">
                ${icon("terminal", 13)} <span>Logs<span class="btn-label-desktop"> &amp; Self-Heal</span></span>
              </button>
            </div>
          </div>
          <button id="btn-close-expert" type="button" class="btn btn-ghost btn-icon" aria-label="Close Expert Mode">
            ${icon("x", 16)}
          </button>
        </div>

        <div id="expert-body" style="flex:1;min-height:0;display:flex;flex-direction:column;"></div>
      </aside>
    </div>
  `;

  document.getElementById("expert-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      state.expertOpen = false;
      renderTopbar();
      renderExpertDrawer();
    }
  });
  document.getElementById("btn-close-expert")?.addEventListener("click", () => {
    state.expertOpen = false;
    renderTopbar();
    renderExpertDrawer();
  });

  root.querySelectorAll<HTMLButtonElement>("[data-expert-tab]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.expertTab = btn.dataset.expertTab as ExpertSubTab;
      renderExpertDrawer();
      if (state.expertTab === "files" && !state.filesLoaded) {
        await loadExpertFiles();
      } else if (state.expertTab === "diff" && !state.diffSha && state.bootstrap?.checkpoints[0]) {
        await openDiffInExpert(state.bootstrap.checkpoints[0].sha);
      }
    });
  });

  renderExpertBody();
}

function renderExpertBody(): void {
  const body = document.getElementById("expert-body");
  const b = state.bootstrap;
  if (!body || !b) return;

  if (state.expertTab === "files") {
    body.innerHTML = `
      <div class="expert-split">
        <div class="expert-file-list" aria-label="Application Files">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 6px 6px;font-size:11px;font-weight:600;color:var(--ink-muted);text-transform:uppercase;">
            <span class="btn-label-desktop">App Files</span>
            <select id="expert-file-picker" class="select mono" aria-label="Application file" ${state.files.length ? "" : "disabled"}>
              ${state.files.map(({ path }) =>
                `<option value="${escapeHtml(path)}" ${path === state.activeFilePath ? "selected" : ""}>${escapeHtml(path)}</option>`
              ).join("")}
            </select>
            <button id="btn-refresh-files" type="button" class="btn btn-ghost btn-icon btn-sm" title="Refresh files">${icon("refresh", 12)}</button>
          </div>
          ${
            state.files.length === 0
              ? `<div style="padding:10px;font-size:12px;color:var(--ink-muted);">No files listed.</div>`
              : state.files
                  .map(
                    (f) => `
                <button type="button" class="expert-file-btn ${f.path === state.activeFilePath ? "is-active" : ""}" data-open-file="${escapeHtml(f.path)}" title="${escapeHtml(f.path)}">
                  ${icon("file", 12)}
                  <span>${escapeHtml(f.path)}</span>
                </button>
              `
                  )
                  .join("")
          }
        </div>

        <div class="expert-editor-pane">
          <div class="expert-editor-bar">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;">
              <span class="mono" style="font-size:12.5px;font-weight:600;">${escapeHtml(state.activeFilePath || "No file selected")}</span>
              ${state.activeFileDirty ? `<span class="pill pill-warning">Unsaved</span>` : ""}
            </div>
            <button id="btn-save-file" type="button" class="btn btn-sm btn-primary" ${!state.activeFilePath || state.fileSaving ? "disabled" : ""}>
              ${icon("check", 13)}
              <span>${state.fileSaving ? "Validating…" : "Save & Validate"}</span>
            </button>
          </div>

          <textarea id="expert-code-editor" class="code-editor" spellcheck="false" ${!state.activeFilePath ? "disabled" : ""}>${escapeHtml(state.activeFileContent)}</textarea>

          ${state.gateResult ? renderLuaGateHtml(state.gateResult) : ""}
        </div>
      </div>
    `;

    document.getElementById("btn-refresh-files")?.addEventListener("click", () => {
      void loadExpertFiles();
    });

    document.getElementById("expert-file-picker")?.addEventListener("change", (e) => {
      void openExpertFile((e.target as HTMLSelectElement).value);
    });

    body.querySelectorAll<HTMLButtonElement>("[data-open-file]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const path = btn.dataset.openFile ?? "";
        if (path) void openExpertFile(path);
      });
    });

    document.getElementById("expert-code-editor")?.addEventListener("input", (e) => {
      state.activeFileContent = (e.target as HTMLTextAreaElement).value;
      state.activeFileDirty = true;
    });

    document.getElementById("btn-save-file")?.addEventListener("click", async () => {
      if (!state.activeFilePath) return;
      state.fileSaving = true;
      renderExpertBody();
      try {
        const res = await studioApi.saveFileContent(state.activeFilePath, state.activeFileContent);
        state.gateResult = res.gate ?? null;
        if (res.ok) {
          state.activeFileDirty = false;
          if (res.checkpoint) {
            b.checkpoints = [res.checkpoint, ...b.checkpoints.filter((c) => c.sha !== res.checkpoint!.sha)];
          }
          addToast(`Saved ${state.activeFilePath}.`, "success");
          reloadPreviewIframe();
        } else {
          addToast(res.error || "Lua Gate blocked saving this file.", "danger");
        }
      } catch (err) {
        if (err instanceof ApiError && err.details && typeof err.details.gate === "object" && err.details.gate !== null) {
          state.gateResult = err.details.gate as LuaGateResult;
        }
        addToast(err instanceof Error ? err.message : "Failed to save file.", "danger");
      } finally {
        state.fileSaving = false;
        renderExpertBody();
      }
    });
    return;
  }

  if (state.expertTab === "diff") {
    const checkpoints = b.checkpoints ?? [];
    body.innerHTML = `
      <div class="expert-editor-bar">
        <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:0;">
          <span class="field-label">Checkpoint:</span>
          <select id="diff-sha-select" class="select mono" style="max-width:440px;">
            ${
              checkpoints.length === 0
                ? `<option value="">No checkpoints available</option>`
                : checkpoints
                    .map(
                      (cp) =>
                        `<option value="${escapeHtml(cp.sha)}" ${cp.sha === state.diffSha ? "selected" : ""}>${escapeHtml(cp.shortSha || cp.sha.slice(0, 7))} — ${escapeHtml(cp.subject)}</option>`
                    )
                    .join("")
            }
          </select>
        </div>
      </div>
      <pre class="diff-view">${state.diffLoading ? "Loading commit diff…" : formatDiffHtml(state.diffText)}</pre>
    `;

    document.getElementById("diff-sha-select")?.addEventListener("change", (e) => {
      const sha = (e.target as HTMLSelectElement).value;
      if (sha) void openDiffInExpert(sha);
    });
    return;
  }

  body.innerHTML = `
    <div class="expert-editor-bar">
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="card-title" style="font-size:12.5px;">Live CLI Output &amp; Self-Heal Diagnostics</span>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <button id="btn-clear-cli-logs" type="button" class="btn btn-sm">Clear Logs</button>
        <button id="btn-trigger-drill" type="button" class="btn btn-sm btn-primary" ${state.drillRunning ? "disabled" : ""}>
          ${icon("heart-pulse", 13)}
          <span>${state.drillRunning ? "Running Drill…" : "Test Self-Heal & Circuit Breaker"}</span>
        </button>
      </div>
    </div>

    ${
      state.errorEvents.length > 0
        ? `
      <div style="padding:10px 14px;border-bottom:1px solid var(--border);background:var(--surface);display:flex;flex-direction:column;gap:6px;max-height:170px;overflow-y:auto;">
        <div class="field-label">Recent Error Events &amp; Circuit Breaker State</div>
        ${state.errorEvents
          .map(
            (ev) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
            <span class="mono">${escapeHtml(ev.source)}, ${escapeHtml(ev.route)}, ${escapeHtml(ev.errorClass)}: ${escapeHtml(ev.message)}</span>
            <span class="pill ${ev.circuitState === "tripped" ? "pill-danger" : ev.circuitState === "healed" ? "pill-success" : "pill-warning"} tabular">
              ${escapeHtml(ev.circuitState)} (${escapeHtml(ev.attemptCount)}/3)
            </span>
          </div>
        `
          )
          .join("")}
      </div>
    `
        : ""
    }

    <pre id="expert-cli-stream" class="cli-stream">${escapeHtml(
      state.cliLogs.length > 0
        ? state.cliLogs.join("\n")
        : "Waiting for CLI stream events… Run a prompt in Design or trigger a self-heal drill above."
    )}</pre>
  `;

  document.getElementById("btn-clear-cli-logs")?.addEventListener("click", () => {
    state.cliLogs = [];
    renderExpertBody();
  });

  document.getElementById("btn-trigger-drill")?.addEventListener("click", async () => {
    state.drillRunning = true;
    renderExpertBody();
    try {
      const res = await studioApi.triggerSelfHealDrill();
      if (res.health) b.health = res.health;
      if (res.events) state.errorEvents = res.events;
      if (res.cards) {
        for (const c of res.cards) b.cards = upsertById(b.cards, c);
      }
      renderTopbar();
      if (state.activeTab === "design") renderChatFeed();
      addToast(res.message || "Self-heal & circuit breaker drill started.", "warning");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Drill failed.", "danger");
    } finally {
      state.drillRunning = false;
      renderExpertBody();
    }
  });
}

function renderLuaGateHtml(gate: LuaGateResult): string {
  return `
    <div class="gate-banner ${gate.passed ? "is-pass" : "is-block"}">
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <strong>${gate.passed ? "Pre-Serve Lua Gate Passed" : "Pre-Serve Lua Gate Blocked Save"}</strong>
        <span class="mono tabular">${escapeHtml(gate.durationMs)} ms</span>
      </div>
      ${gate.blocks
        .map(
          (issue) =>
            `<div style="color:var(--danger);">[BLOCK ${escapeHtml(issue.code)}] ${escapeHtml(issue.file)}${issue.line ? `:${escapeHtml(issue.line)}` : ""} — ${escapeHtml(issue.message)}</div>`
        )
        .join("")}
      ${gate.warnings
        .map(
          (issue) =>
            `<div style="color:var(--warning);">[WARN ${escapeHtml(issue.code)}] ${escapeHtml(issue.file)}${issue.line ? `:${escapeHtml(issue.line)}` : ""} — ${escapeHtml(issue.message)}</div>`
        )
        .join("")}
    </div>
  `;
}

function formatDiffHtml(diff: string): string {
  if (!diff.trim()) return `<span style="color:var(--ink-muted);">No changes in this commit diff.</span>`;
  return diff
    .split("\n")
    .map((line) => {
      const esc = escapeHtml(line);
      if (line.startsWith("+") && !line.startsWith("+++")) return `<span class="diff-line diff-add">${esc}</span>`;
      if (line.startsWith("-") && !line.startsWith("---")) return `<span class="diff-line diff-del">${esc}</span>`;
      if (line.startsWith("@@")) return `<span class="diff-line diff-hunk">${esc}</span>`;
      return `<span class="diff-line">${esc}</span>`;
    })
    .join("");
}

// ==================== MODALS (ONBOARDING, 2-WAY RESTORE, DATA/MAIL/PROFILE) ====================

function renderModal(): void {
  const root = document.getElementById("modal-root");
  if (!root) return;

  const m = state.modal;
  if (m.kind === "none") {
    root.innerHTML = "";
    return;
  }

  if (m.kind === "onboarding") {
    renderOnboardingModal(root, m.step);
    return;
  }

  if (m.kind === "agy_login") {
    renderAgyLoginModal(root);
    return;
  }

  if (m.kind === "cli_terminal") {
    renderCliTerminalModal(root, m.preset);
    return;
  }

  if (m.kind === "restore") {
    const cp = m.checkpoint;
    const scope = cp.snapshotUploads ? "code, database and uploads" : "code and database";
    const hasDb = Boolean(cp.snapshotDb) && !state.bootstrap?.config.liveHeld;
    root.innerHTML = `
      <div id="modal-backdrop" class="modal-backdrop">
        <div class="modal-dialog" role="dialog" aria-label="Restore Version">
          <div class="modal-head">
            <div>
              <h2 class="modal-title">Restore Saved Version</h2>
              <div class="card-desc">${escapeHtml(formatDateTime(cp.createdAt))}, <span class="sha-badge">${escapeHtml(cp.shortSha || cp.sha.slice(0, 7))}</span></div>
            </div>
            <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
          </div>
          <div class="modal-body">
            <div style="font-size:13px;"><strong>${escapeHtml(cp.subject)}</strong></div>

            <button id="btn-restore-code-only" type="button" class="restore-choice is-recommended">
              <div class="restore-choice-title">${icon("edit", 14)} Design &amp; Features Only (Recommended)</div>
              <div class="restore-choice-desc">Restores your pages, styles, and Lua code while keeping all submitted user records and database entries intact.</div>
            </button>

            <button id="btn-restore-full" type="button" class="restore-choice" ${hasDb ? "" : "disabled"}>
              <div class="restore-choice-title">${icon("undo", 14)} Restore ${scope}</div>
              <div class="restore-choice-desc">
                ${
                  hasDb
                    ? `Replaces the current ${scope} with this saved version. Later changes will be lost.`
                    : state.bootstrap?.config.liveHeld ? "Release the live hold before restoring production data." : "No database snapshot was captured for this checkpoint."
                }
              </div>
            </button>
          </div>
          <div class="modal-foot">
            <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
          </div>
        </div>
      </div>
    `;
    bindModalClose();

    const runRestore = async (mode: RestoreMode) => {
      if (restoring) return;
      if (mode === "code_and_data" && !window.confirm(
        `Replace the current ${scope} with the version from ${formatDateTime(cp.createdAt)}? Later changes will be lost.`
      )) return;
      restoring = true;
      root.querySelectorAll("button").forEach(btn => btn.disabled = true);
      root.querySelector(".modal-title")!.textContent = "Restoring saved version…";
      try {
        const res = await studioApi.restore({ sha: cp.sha, mode });
        if (state.bootstrap) {
          if (res.config) state.bootstrap.config = res.config;
          if (res.health) state.bootstrap.health = res.health;
          if (res.theme) {
            state.bootstrap.theme = normalizeThemeTokens(res.theme);
            state.draftTheme = state.bootstrap.theme;
          }
          if (res.checkpoints) state.bootstrap.checkpoints = res.checkpoints;
        }
        state.modal = { kind: "none" };
        renderTopbar();
        renderMainBody();
        renderModal();
        reloadPreviewIframe();
        addToast(
          mode === "code_only"
            ? "Restored design & features — database records stayed intact."
            : `Restored ${scope}.`,
          "success"
        );
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Restore failed.", "danger");
        renderModal();
      } finally {
        restoring = false;
      }
    };

    document.getElementById("btn-restore-code-only")?.addEventListener("click", () => void runRestore("code_only"));
    document.getElementById("btn-restore-full")?.addEventListener("click", () => void runRestore("code_and_data"));
    return;
  }

  if (m.kind === "create_user") {
    root.innerHTML = `
      <div id="modal-backdrop" class="modal-backdrop">
        <form id="create-user-form" class="modal-dialog" role="dialog" aria-label="Create Site User">
          <div class="modal-head">
            <h2 class="modal-title">Create Site User</h2>
            <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
          </div>
          <div class="modal-body">
            <label class="field">
              <span class="field-label">Display Name</span>
              <input id="cu-name" class="input" type="text" required placeholder="Anna Schmidt" />
            </label>
            <label class="field">
              <span class="field-label">Email</span>
              <input id="cu-email" class="input" type="email" required placeholder="anna@example.com" />
            </label>
            <label class="field">
              <span class="field-label">Role</span>
              <select id="cu-role" class="select">
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">Initial Password</span>
              <input id="cu-password" class="input" type="password" required minlength="8" placeholder="Minimum 8 characters" />
            </label>
          </div>
          <div class="modal-foot">
            <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
            <button type="submit" class="btn btn-primary">Create User</button>
          </div>
        </form>
      </div>
    `;
    bindModalClose();
    document.getElementById("create-user-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const display_name = (document.getElementById("cu-name") as HTMLInputElement).value.trim();
      const email = (document.getElementById("cu-email") as HTMLInputElement).value.trim();
      const role = (document.getElementById("cu-role") as HTMLSelectElement).value as "admin" | "member";
      const password = (document.getElementById("cu-password") as HTMLInputElement).value;
      try {
        const res = await studioApi.createUser({ email, display_name, role, password });
        if (res.users) state.users = res.users;
        else state.users = await studioApi.listUsers();
        state.modal = { kind: "none" };
        renderModal();
        renderMainBody();
        addToast(`Created user ${email}.`, "success");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to create user.", "danger");
      }
    });
    return;
  }

  if (m.kind === "reset_password") {
    root.innerHTML = `
      <div id="modal-backdrop" class="modal-backdrop">
        <form id="reset-pw-form" class="modal-dialog" role="dialog" aria-label="Reset Password">
          <div class="modal-head">
            <h2 class="modal-title">Reset Password</h2>
            <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
          </div>
          <div class="modal-body">
            <div style="font-size:12.5px;color:var(--ink-secondary);">Set a new password for <strong>${escapeHtml(m.user.email)}</strong>.</div>
            <label class="field">
              <span class="field-label">New Password</span>
              <input id="rp-password" class="input" type="password" required minlength="8" placeholder="Minimum 8 characters" />
            </label>
          </div>
          <div class="modal-foot">
            <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
            <button type="submit" class="btn btn-primary">Save Password</button>
          </div>
        </form>
      </div>
    `;
    bindModalClose();
    document.getElementById("reset-pw-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const password = (document.getElementById("rp-password") as HTMLInputElement).value;
      try {
        await studioApi.updateUser({ id: m.user.id, password });
        state.modal = { kind: "none" };
        renderModal();
        addToast(`Password reset for ${m.user.email}.`, "success");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to reset password.", "danger");
      }
    });
    return;
  }

  if (m.kind === "delete_user") {
    root.innerHTML = `
      <div id="modal-backdrop" class="modal-backdrop">
        <div class="modal-dialog" role="dialog" aria-label="Delete User">
          <div class="modal-head">
            <h2 class="modal-title">Delete Site User?</h2>
            <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
          </div>
          <div class="modal-body">
            <div>Remove <strong>${escapeHtml(m.user.display_name)}</strong> (<span class="mono">${escapeHtml(m.user.email)}</span>) from <code class="mono">_aloha_users</code>?</div>
          </div>
          <div class="modal-foot">
            <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
            <button id="btn-confirm-del-user" type="button" class="btn btn-danger">Delete User</button>
          </div>
        </div>
      </div>
    `;
    bindModalClose();
    document.getElementById("btn-confirm-del-user")?.addEventListener("click", async () => {
      try {
        const res = await studioApi.deleteUser(m.user.id);
        if (res.users) state.users = res.users;
        else state.users = state.users.filter((u) => u.id !== m.user.id);
        state.modal = { kind: "none" };
        renderModal();
        renderMainBody();
        addToast(`Deleted user ${m.user.email}.`, "info");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to delete user.", "danger");
      }
    });
    return;
  }

  if (m.kind === "add_row") {
    const editableCols = m.table.columns.filter((c) => !(c.pk && c.type.toUpperCase().includes("INT")));
    const colsToShow = editableCols.length > 0 ? editableCols : m.table.columns;
    root.innerHTML = `
      <div id="modal-backdrop" class="modal-backdrop">
        <form id="add-row-form" class="modal-dialog" role="dialog" aria-label="Add Row">
          <div class="modal-head">
            <h2 class="modal-title">Add Row to ${escapeHtml(m.table.name)}</h2>
            <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
          </div>
          <div class="modal-body">
            ${colsToShow
              .map(
                (col) => `
              <label class="field">
                <span class="field-label">${escapeHtml(col.name)} <span style="color:var(--ink-faint);">(${escapeHtml(col.type || "TEXT")}${col.notnull ? ", required" : ""})</span></span>
                <input class="input" type="text" data-add-col="${escapeHtml(col.name)}" ${col.notnull ? "required" : ""} />
              </label>
            `
              )
              .join("")}
          </div>
          <div class="modal-foot">
            <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
            <button type="submit" class="btn btn-primary">Add Row</button>
          </div>
        </form>
      </div>
    `;
    bindModalClose();
    document.getElementById("add-row-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const values: Record<string, unknown> = {};
      root.querySelectorAll<HTMLInputElement>("[data-add-col]").forEach((inp) => {
        const col = inp.dataset.addCol;
        if (col && inp.value !== "") values[col] = inp.value;
      });
      try {
        await studioApi.createTableRow(m.table.name, values);
        state.modal = { kind: "none" };
        renderModal();
        await loadSelectedTableRows();
        state.tables = await studioApi.listTables();
        renderMainBody();
        addToast(`Added row to ${m.table.name}.`, "success");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to add row.", "danger");
      }
    });
    return;
  }

  if (m.kind === "import_csv") {
    root.innerHTML = `
      <div id="modal-backdrop" class="modal-backdrop">
        <form id="import-csv-form" class="modal-dialog is-lg" role="dialog" aria-label="Import CSV">
          <div class="modal-head">
            <h2 class="modal-title">Import CSV into ${escapeHtml(m.table)}</h2>
            <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
          </div>
          <div class="modal-body">
            <label class="field">
              <span class="field-label">Upload CSV File</span>
              <input id="csv-file-input" class="input" type="file" accept=".csv,text/csv" />
            </label>
            <label class="field">
              <span class="field-label">Or Paste CSV Data (first row must be column headers)</span>
              <textarea id="csv-text-input" class="textarea mono" rows="7" placeholder="name,email,role&#10;Anna,anna@example.com,member" required></textarea>
            </label>
          </div>
          <div class="modal-foot">
            <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
            <button type="submit" class="btn btn-primary">Import CSV</button>
          </div>
        </form>
      </div>
    `;
    bindModalClose();
    document.getElementById("csv-file-input")?.addEventListener("change", async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const text = await file.text();
      (document.getElementById("csv-text-input") as HTMLTextAreaElement).value = text;
    });
    document.getElementById("import-csv-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const csv = (document.getElementById("csv-text-input") as HTMLTextAreaElement).value;
      try {
        const res = await studioApi.importTableCsv(m.table, csv);
        state.modal = { kind: "none" };
        renderModal();
        await loadSelectedTableRows();
        state.tables = await studioApi.listTables();
        renderMainBody();
        addToast(`Imported ${res.imported} rows into ${m.table}.`, "success");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "CSV import failed.", "danger");
      }
    });
    return;
  }

  if (m.kind === "test_mail") {
    const b = state.bootstrap;
    const defaultTo = b?.user.email || b?.config.mailTo || b?.config.mailFrom || "";
    root.innerHTML = `
      <div id="modal-backdrop" class="modal-backdrop">
        <form id="test-mail-form" class="modal-dialog" role="dialog" aria-label="Send Test Email">
          <div class="modal-head">
            <h2 class="modal-title">Send Test Email</h2>
            <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
          </div>
          <div class="modal-body">
            <label class="field">
              <span class="field-label">Recipient</span>
              <input id="tm-to" class="input" type="email" value="${escapeHtml(defaultTo)}" placeholder="you@example.com" required />
            </label>
            <label class="field">
              <span class="field-label">Subject</span>
              <input id="tm-subject" class="input" type="text" value="ALOHA Studio Mail Test" required />
            </label>
            <label class="field">
              <span class="field-label">Message</span>
              <textarea id="tm-text" class="textarea" rows="3">Hello from ALOHA Studio! Cloudron outbound mail is connected.</textarea>
            </label>
          </div>
          <div class="modal-foot">
            <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
            <button type="submit" class="btn btn-primary">${icon("send", 13)} Send Email</button>
          </div>
        </form>
      </div>
    `;
    bindModalClose();
    document.getElementById("test-mail-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const to = (document.getElementById("tm-to") as HTMLInputElement).value.trim();
      const subject = (document.getElementById("tm-subject") as HTMLInputElement).value.trim();
      const text = (document.getElementById("tm-text") as HTMLTextAreaElement).value;
      try {
        const res = await studioApi.sendTestMail({ to, subject, text });
        if (res.logs) state.mailLogs = res.logs;
        else if (res.log) state.mailLogs = [res.log, ...state.mailLogs];
        state.modal = { kind: "none" };
        renderModal();
        renderMainBody();
        addToast("Test email dispatched.", "success");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Failed to send test email.", "danger");
      }
    });
    return;
  }

  if (m.kind === "simulate_inbound_mail") {
    const b = state.bootstrap;
    const defaultTo = b?.config.mailTo || b?.config.mailFrom || "inbox@example.com";
    root.innerHTML = `
      <div id="modal-backdrop" class="modal-backdrop">
        <form id="sim-inbound-form" class="modal-dialog" role="dialog" aria-label="Simulate Incoming Email">
          <div class="modal-head">
            <h2 class="modal-title">Simulate Incoming Mail (<span class="mono">/_hooks/mail</span>)</h2>
            <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
          </div>
          <div class="modal-body">
            <label class="field">
              <span class="field-label">From Address</span>
              <input id="sim-from" class="input" type="email" value="member@example.com" required />
            </label>
            <label class="field">
              <span class="field-label">To Address</span>
              <input id="sim-to" class="input" type="email" value="${escapeHtml(defaultTo)}" required />
            </label>
            <label class="field">
              <span class="field-label">Subject</span>
              <input id="sim-subject" class="input" type="text" value="Question about Saturday setup" required />
            </label>
            <label class="field">
              <span class="field-label">Body</span>
              <textarea id="sim-text" class="textarea" rows="3" required>Hi team, can I join the early setup shift at 09:00?</textarea>
            </label>
          </div>
          <div class="modal-foot">
            <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
            <button type="submit" class="btn btn-primary">${icon("mail", 13)} Dispatch Webhook</button>
          </div>
        </form>
      </div>
    `;
    bindModalClose();
    document.getElementById("sim-inbound-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const from = (document.getElementById("sim-from") as HTMLInputElement).value.trim();
      const to = (document.getElementById("sim-to") as HTMLInputElement).value.trim();
      const subject = (document.getElementById("sim-subject") as HTMLInputElement).value.trim();
      const text = (document.getElementById("sim-text") as HTMLTextAreaElement).value;
      try {
        const res = await studioApi.simulateInboundMail({ from, to, subject, text });
        if (res.logs) state.mailLogs = res.logs;
        else if (res.log) state.mailLogs = [res.log, ...state.mailLogs];
        state.modal = { kind: "none" };
        renderModal();
        renderMainBody();
        addToast("Simulated incoming email dispatched to /_hooks/mail.", "success");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Simulation failed.", "danger");
      }
    });
    return;
  }

  if (m.kind === "ai_profile") {
    root.innerHTML = `
      <div id="modal-backdrop" class="modal-backdrop">
        <div class="modal-dialog is-lg" role="dialog" aria-label="Encrypted AI Profile">
          <div class="modal-head">
            <h2 class="modal-title">${m.mode === "export" ? "Export Encrypted AI Profile" : "Import Encrypted AI Profile"}</h2>
            <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
          </div>
          <div class="modal-body">
            <div class="subtabs" style="width:fit-content;">
              <button type="button" class="subtab ${m.mode === "export" ? "is-active" : ""}" data-profile-mode="export">Export</button>
              <button type="button" class="subtab ${m.mode === "import" ? "is-active" : ""}" data-profile-mode="import">Import</button>
            </div>

            ${
              m.mode === "export"
                ? `
              <form id="profile-export-form" style="display:flex;flex-direction:column;gap:12px;">
                <p class="card-desc">Encrypts your CLI adapter, model tiers, budget defaults, and vault API keys with a transfer passphrase so you can reuse them on another Cloudron ALOHA installation.</p>
                <label class="field">
                  <span class="field-label">Transfer Passphrase</span>
                  <input id="pe-passphrase" class="input" type="password" minlength="6" required placeholder="Choose a temporary passphrase" />
                </label>
                <label class="check-row">
                  <input id="pe-include-secrets" type="checkbox" checked />
                  <span>Include encrypted API keys from vault</span>
                </label>
                <button type="submit" class="btn btn-primary" style="align-self:flex-start;">Generate Encrypted Profile</button>
              </form>
              ${
                m.exportedText
                  ? `
                <div class="field">
                  <div style="display:flex;align-items:center;justify-content:space-between;">
                    <span class="field-label">Encrypted Profile Bundle</span>
                    <button id="btn-copy-profile" type="button" class="btn btn-sm">${icon("copy", 12)} Copy</button>
                  </div>
                  <textarea id="pe-output" class="textarea mono" rows="5" readonly>${escapeHtml(m.exportedText)}</textarea>
                </div>
              `
                  : ""
              }
            `
                : `
              <form id="profile-import-form" style="display:flex;flex-direction:column;gap:12px;">
                <label class="field">
                  <span class="field-label">Paste Encrypted Profile Bundle</span>
                  <textarea id="pi-bundle" class="textarea mono" rows="5" required placeholder="Paste exported ALOHA AI profile…"></textarea>
                </label>
                <label class="field">
                  <span class="field-label">Transfer Passphrase</span>
                  <input id="pi-passphrase" class="input" type="password" required placeholder="Enter export passphrase" />
                </label>
                <button type="submit" class="btn btn-primary" style="align-self:flex-start;">Import Profile</button>
              </form>
            `
            }
          </div>
          <div class="modal-foot">
            <button id="btn-modal-cancel" type="button" class="btn">Close</button>
          </div>
        </div>
      </div>
    `;
    bindModalClose();

    root.querySelectorAll<HTMLButtonElement>("[data-profile-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.modal = { kind: "ai_profile", mode: btn.dataset.profileMode as "export" | "import", exportedText: "" };
        renderModal();
      });
    });

    document.getElementById("profile-export-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const passphrase = (document.getElementById("pe-passphrase") as HTMLInputElement).value;
      const includeSecrets = (document.getElementById("pe-include-secrets") as HTMLInputElement).checked;
      try {
        const res = await studioApi.exportAiProfile(passphrase, includeSecrets);
        state.modal = { kind: "ai_profile", mode: "export", exportedText: res.encryptedProfile };
        renderModal();
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Profile export failed.", "danger");
      }
    });

    document.getElementById("btn-copy-profile")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(m.exportedText);
        addToast("Encrypted AI profile copied to clipboard.", "success");
      } catch {
        addToast("Select and copy the profile text manually.", "info");
      }
    });

    document.getElementById("profile-import-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const encryptedProfile = (document.getElementById("pi-bundle") as HTMLTextAreaElement).value.trim();
      const passphrase = (document.getElementById("pi-passphrase") as HTMLInputElement).value;
      try {
        const res = await studioApi.importAiProfile({ passphrase, encryptedProfile });
        if (state.bootstrap) {
          if (res.config) state.bootstrap.config = res.config;
          if (res.secrets) state.bootstrap.secrets = res.secrets;
        }
        state.modal = { kind: "none" };
        renderTopbar();
        renderMainBody();
        renderModal();
        addToast("AI profile imported successfully.", "success");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Profile import failed.", "danger");
      }
    });
  }
}

function renderAgyLoginModal(root: HTMLElement): void {
  const authed = Boolean(state.agyStatus?.authenticated);
  const safeLoginUrl = state.agyLoginUrl ? safeUrl(state.agyLoginUrl, "") : "";

  root.innerHTML = `
    <div id="modal-backdrop" class="modal-backdrop">
      <div class="modal-dialog is-lg" role="dialog" aria-label="Sign in with Antigravity Account">
        <div class="modal-head">
          <div>
            <h2 class="modal-title">Sign in with Google Antigravity (<span class="mono">agy</span>)</h2>
            <div class="card-desc">Headless OAuth sign-in stored persistently in the isolated <code class="mono">aloha-agent</code> sandbox (UID 2001).</div>
          </div>
          <button id="btn-modal-close" type="button" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
        </div>

        <div class="modal-body" style="display:flex;flex-direction:column;gap:14px;">
          ${
            authed
              ? `<div class="pill pill-success">${icon("check", 13)} Antigravity CLI is signed in and ready!</div>`
              : ""
          }
          ${
            state.agyLoginError
              ? `<div class="pill pill-danger" style="white-space:normal;word-break:break-word;">${icon("alert-triangle", 13)} ${escapeHtml(state.agyLoginError)}</div>`
              : ""
          }

          <div style="display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:13px;font-weight:600;">Step 1 — Start login &amp; open Google Antigravity sign-in page</div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
              <button id="btn-agy-start-flow" type="button" class="btn btn-primary" ${state.agyLoginBusy ? "disabled" : ""}>
                ${icon("key", 14)}
                <span>${state.agyLoginBusy ? "Generating sign-in link…" : state.agyLoginSessionId ? "Generate New Link" : "Start agy Sign-In"}</span>
              </button>
              <button id="btn-agy-switch-terminal" type="button" class="btn">
                ${icon("terminal", 14)}
                <span>Prefer Interactive CLI Terminal</span>
              </button>
            </div>
          </div>

          ${
            safeLoginUrl
              ? `
            <div class="agy-oauth-url-box">
              <div class="agy-oauth-url-text">${escapeHtml(safeLoginUrl)}</div>
              <a href="${escapeHtml(safeLoginUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">
                ${icon("external-link", 13)}
                <span>Open Sign-In Page</span>
              </a>
            </div>
          `
              : state.agyLoginSessionId
                ? `<div style="font-size:12px;color:var(--ink-muted);">Waiting for <code class="mono">agy login --no-browser</code> to output the sign-in URL… <button id="btn-agy-poll-now" type="button" class="btn btn-sm" style="margin-left:6px;">Refresh Output</button></div>`
                : ""
          }

          ${
            state.agyLoginSessionId
              ? `
            <form id="agy-code-form" style="display:flex;flex-direction:column;gap:8px;">
              <label class="field">
                <span class="field-label">Step 2 — Paste the authorization code shown in your browser</span>
                <div style="display:flex;gap:8px;">
                  <input id="agy-code-input" class="input mono" type="text" placeholder="Paste authorization code here…" required autocomplete="off" style="flex:1;" />
                  <button id="btn-agy-submit-code" type="submit" class="btn btn-primary" ${state.agyLoginBusy ? "disabled" : ""}>
                    ${icon("check", 14)}
                    <span>Connect Account</span>
                  </button>
                </div>
              </label>
            </form>
          `
              : ""
          }

          ${
            state.agyLoginOutput
              ? `
            <div>
              <div class="field-label" style="margin-bottom:4px;">CLI Output</div>
              <pre class="terminal-screen" style="max-height:180px;min-height:90px;border-radius:var(--radius-sm);">${escapeHtml(state.agyLoginOutput)}</pre>
            </div>
          `
              : ""
          }
        </div>

        <div class="modal-foot">
          <button id="btn-modal-cancel" type="button" class="btn">Close</button>
        </div>
      </div>
    </div>
  `;

  bindModalClose();

  document.getElementById("btn-agy-switch-terminal")?.addEventListener("click", () => {
    openCliTerminal("agy-login");
  });

  document.getElementById("btn-agy-start-flow")?.addEventListener("click", async () => {
    state.agyLoginBusy = true;
    state.agyLoginError = null;
    renderModal();
    try {
      const res = await studioApi.agyLoginStart();
      state.agyLoginSessionId = res.sessionId;
      state.agyLoginUrl = res.url;
      state.agyLoginOutput = res.output;
      if (!res.url && !res.done) {
        window.setTimeout(async () => {
          if (state.modal.kind !== "agy_login" || state.agyLoginSessionId !== res.sessionId) return;
          try {
            const p = await studioApi.agyLoginPoll(res.sessionId);
            state.agyLoginUrl = p.url ?? state.agyLoginUrl;
            state.agyLoginOutput = p.output;
            renderModal();
          } catch {
            // ignore
          }
        }, 1800);
      }
    } catch (err) {
      state.agyLoginError = err instanceof Error ? err.message : "Could not start agy login.";
    } finally {
      state.agyLoginBusy = false;
      renderModal();
    }
  });

  document.getElementById("btn-agy-poll-now")?.addEventListener("click", async () => {
    if (!state.agyLoginSessionId) return;
    try {
      const p = await studioApi.agyLoginPoll(state.agyLoginSessionId);
      state.agyLoginUrl = p.url ?? state.agyLoginUrl;
      state.agyLoginOutput = p.output;
      if (p.authenticated) {
        await refreshAgyStatus();
        addToast("Connected to Google Antigravity!", "success");
      }
      renderModal();
    } catch (err) {
      state.agyLoginError = err instanceof Error ? err.message : "Poll failed.";
      renderModal();
    }
  });

  document.getElementById("agy-code-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.agyLoginSessionId) return;
    const code = (document.getElementById("agy-code-input") as HTMLInputElement).value.trim();
    if (!code) return;
    state.agyLoginBusy = true;
    state.agyLoginError = null;
    renderModal();
    try {
      const res = await studioApi.agyLoginCode(state.agyLoginSessionId, code);
      state.agyLoginOutput = res.output;
      await refreshAgyStatus();
      if (res.authenticated) {
        addToast("Signed in to Google Antigravity CLI (agy)!", "success");
        state.modal = { kind: "none" };
        renderModal();
        renderMainBody();
        return;
      }
      state.agyLoginError = res.detail || "Code submitted — check output below or try again.";
    } catch (err) {
      state.agyLoginError = err instanceof Error ? err.message : "Failed to submit code.";
    } finally {
      state.agyLoginBusy = false;
      renderModal();
    }
  });
}

function renderCliTerminalModal(root: HTMLElement, preset: TerminalPresetId): void {
  const login = Object.values(AI_ACCOUNTS).find(item => item.preset === preset);
  const presets: Array<{ id: TerminalPresetId; label: string }> = [
    { id: "agy-login", label: "agy login" },
    { id: "agy", label: "agy" },
    { id: "claude-code", label: "claude" },
    { id: "codex", label: "codex" },
    { id: "gemini", label: "gemini" },
    { id: "opencode", label: "opencode" },
    { id: "shell", label: "bash (sandbox)" }
  ];

  // If xterm is already mounted in the modal, just update chrome in place
  if (activeXterm && document.getElementById("cli-terminal-screen")) {
    updateTerminalChromeInPlace();
    return;
  }

  disposeXterm();

  root.innerHTML = `
    <div id="modal-backdrop" class="modal-backdrop">
      <div class="modal-dialog is-terminal" role="dialog" aria-label="AI CLI Terminal">
        <div class="modal-head">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;">
            ${icon("terminal", 16)}
            <div style="min-width:0;">
              <h2 class="modal-title" style="display:flex;align-items:center;gap:8px;">
                <span>${login ? login.label : "CLI Terminal"}</span>
                <span id="cli-terminal-status" class="pill ${state.terminalRunning ? "pill-success" : ""}">${state.terminalRunning ? "Running" : "Stopped"}</span>
              </h2>
              <div class="card-desc">Click inside the terminal to type directly (↑/↓/←/→, Enter, Tab, Space, Esc), Isolated <code class="mono">aloha-agent</code> (UID 2001)</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <button id="btn-term-restart" type="button" class="btn btn-sm">${icon("refresh", 12)} Restart</button>
            <button id="btn-term-close" type="button" class="btn" aria-label="Close terminal">${login ? "Done" : icon("x", 16)}</button>
          </div>
        </div>

        ${login ? `<p class="card-desc">Follow the sign-in link below. ${preset === "codex-login" ? "Enter the device code on the OpenAI page. " : ""}After the CLI confirms sign-in, select Done.</p>` : ""}
        <div class="terminal-preset-bar" ${login ? 'style="display:none"' : ""}>
          ${presets
            .map(
              (p) => `
            <button type="button" class="btn btn-sm ${preset === p.id ? "btn-primary" : ""}" data-term-preset="${escapeHtml(p.id)}">
              <span class="mono">${escapeHtml(p.label)}</span>
            </button>
          `
            )
            .join("")}
        </div>

        <div id="cli-terminal-url-slot"></div>

        <div id="cli-terminal-screen" class="terminal-screen"></div>

        <div class="terminal-keys-bar" aria-label="Quick TUI navigation keys">
          <button type="button" class="btn btn-sm" id="btn-term-copy">Copy</button>
          <button type="button" class="btn btn-sm mono" data-term-key="up" title="Arrow Up">↑</button>
          <button type="button" class="btn btn-sm mono" data-term-key="down" title="Arrow Down">↓</button>
          <button type="button" class="btn btn-sm mono" data-term-key="left" title="Arrow Left">←</button>
          <button type="button" class="btn btn-sm mono" data-term-key="right" title="Arrow Right">→</button>
          <button type="button" class="btn btn-sm mono" data-term-key="space" title="Space / Toggle">Space</button>
          <button type="button" class="btn btn-sm mono" data-term-key="enter" title="Enter">Enter</button>
          <button type="button" class="btn btn-sm mono" data-term-key="tab" title="Tab">Tab</button>
          <button type="button" class="btn btn-sm mono" data-term-key="esc" title="Escape">Esc</button>
          <button type="button" class="btn btn-sm mono" data-term-key="ctrlc" title="Ctrl+C">Ctrl+C</button>
        </div>

        <form id="cli-terminal-form" class="terminal-input-bar">
          <input id="cli-terminal-input" class="input mono" type="text" placeholder="Paste OAuth code or send a line…" autocomplete="off" style="flex:1;" />
          <button type="submit" class="btn btn-primary btn-sm">Send Line</button>
        </form>
      </div>
    </div>
  `;

  const container = document.getElementById("cli-terminal-screen");
  if (container) {
    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
      theme: {
        background: "#141311",
        foreground: "#f3efe6",
        cursor: "#22b8a8",
        selectionBackground: "rgba(34, 184, 168, 0.35)",
        black: "#1c1917",
        red: "#f87171",
        green: "#34d399",
        yellow: "#fbbf24",
        blue: "#60a5fa",
        magenta: "#c084fc",
        cyan: "#2dd4bf",
        white: "#f5f2ec"
      },
      scrollback: 3000,
      convertEol: false
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    enableTerminalTouch(term, container);
    activeXterm = term;
    activeFitAddon = fitAddon;

    const fitAndNotify = () => {
      if (!activeFitAddon || !activeXterm) return;
      try {
        activeFitAddon.fit();
        wsClient?.send({ type: "terminal:resize", cols: activeXterm.cols, rows: activeXterm.rows });
      } catch {
        // ignore layout race
      }
    };
    window.requestAnimationFrame(() => {
      fitAndNotify();
      term.focus();
    });

    if (typeof ResizeObserver !== "undefined") {
      activeTermResizeObserver = new ResizeObserver(() => fitAndNotify());
      activeTermResizeObserver.observe(container);
    }

    term.onData((data) => {
      wsClient?.send({ type: "terminal:input", data });
    });

    if (state.terminalOutput) {
      term.write(state.terminalOutput);
      state.terminalOutput = "";
    }
  }

  updateTerminalChromeInPlace();

  const closeTermModal = finishLoginTerminal;

  document.getElementById("btn-term-close")?.addEventListener("click", closeTermModal);
  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeTermModal();
  });

  document.getElementById("btn-term-copy")?.addEventListener("click", () => activeXterm && showTerminalText(activeXterm));
  document.getElementById("btn-term-restart")?.addEventListener("click", () => {
    startCliTerminalPreset(state.terminalPreset);
  });

  const keyMap: Record<string, string> = {
    up: "\x1b[A",
    down: "\x1b[B",
    right: "\x1b[C",
    left: "\x1b[D",
    space: " ",
    enter: "\r",
    tab: "\t",
    esc: "\x1b",
    ctrlc: "\x03"
  };

  root.querySelectorAll<HTMLButtonElement>("[data-term-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const seq = keyMap[btn.dataset.termKey ?? ""];
      if (seq) {
        wsClient?.send({ type: "terminal:input", data: seq });
        activeXterm?.focus();
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-term-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.termPreset as TerminalPresetId;
      startCliTerminalPreset(next);
    });
  });

  document.getElementById("cli-terminal-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = document.getElementById("cli-terminal-input") as HTMLInputElement | null;
    if (!inp) return;
    const val = inp.value;
    wsClient?.send({ type: "terminal:input", data: val + "\r" });
    inp.value = "";
    activeXterm?.focus();
  });
}

function renderOnboardingModal(root: HTMLElement, step: 1 | 2 | 3): void {
  const account = onboardingAccount && isAiAccount(state.obAdapter) ? state.obAdapter : null;
  const obCliOptions: Array<{ id: AgentAdapterId; title: string; desc: string }> = [
    { id: "antigravity", title: "Google Antigravity CLI (agy)", desc: "Sign in with your AGY account, zero API key needed" },
    { id: "opencode", title: "OpenCode", desc: "Pre-installed, 75+ providers or Ollama" },
    { id: "claude-code", title: "Claude Code CLI", desc: "Anthropic subscription or API key" },
    { id: "codex", title: "OpenAI Codex CLI", desc: "ChatGPT subscription or API key" },
    { id: "gemini", title: "Google Gemini CLI", desc: "Google account or Gemini API key" },
    { id: "direct-llm", title: "Direct LLM", desc: "Zero external CLI required (API key or Ollama)" }
  ];

  const templates = [
    { id: "blank", title: "Start from scratch", idea: "" },
    ...(isStudioAdmin() ? [{ id: "migration", title: "Migrate a site", idea: "", description: "Start a private draft, then clone a URL or import a ZIP." }] : []),
    { id: "atlas", title: "Atlas Festival Operations", idea: "", description: "Interactive festival map, crew dispatch and simulation. Keep private." },
    {
      id: "portal-auth",
      title: "Member Portal & Projects",
      idea: "Member workspace with authentication, roles, personal projects, tasks, and admin announcements."
    },
    {
      id: "volunteer-club",
      title: "Volunteer Club Schedule",
      idea: "Club volunteer schedule with shift signups, organizer login, rate-limited registration, and CSV export."
    },
    {
      id: "mail-helpdesk",
      title: "Mail Helpdesk & Tickets",
      idea: "Support inbox that turns incoming emails at /_hooks/mail into tracked tickets with threaded agent replies."
    }
  ];

  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-dialog is-lg" role="dialog" aria-label="ALOHA Studio Setup Wizard">
        <div class="modal-head">
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="brand-mark" aria-hidden="true"></div>
            <div>
              <h2 class="modal-title">Set up your project</h2>
              <div class="card-desc">Choose how you want to start and who can visit.</div>
            </div>
          </div>
          <button id="ob-skip-btn" type="button" class="btn btn-ghost btn-sm">Skip</button>
        </div>

        <div class="modal-body">
          <div class="ob-steps">
            <span class="ob-step-pill ${step === 1 ? "is-active" : step > 1 ? "is-done" : ""}">Account</span>
            <span style="color:var(--ink-faint);">&rarr;</span>
            <span class="ob-step-pill ${step === 2 ? "is-active" : step > 2 ? "is-done" : ""}">Project</span>
            <span style="color:var(--ink-faint);">&rarr;</span>
            <span class="ob-step-pill ${step === 3 ? "is-active" : ""}">Access</span>
          </div>

          ${
            step === 1
              ? `
            <div class="ob-option-grid">
              ${obCliOptions
                .map(
                  (c) => `
                <button type="button" class="ob-option ${state.obAdapter === c.id ? "is-active" : ""}" data-ob-adapter="${escapeHtml(c.id)}">
                  <div style="font-weight:600;font-size:13px;">${escapeHtml(c.title)}</div>
                  <div style="font-size:11.5px;color:var(--ink-muted);">${escapeHtml(c.desc)}</div>
                </button>
              `
                )
                .join("")}
            </div>

            ${isAiAccount(state.obAdapter) && state.obAdapter !== "antigravity" ? `
              <label class="check-row">
                <input type="checkbox" id="ob-use-account" ${account ? "checked" : ""} />
                <span>Sign in with ${AI_ACCOUNTS[state.obAdapter].label} without an API key</span>
              </label>` : ""}
            ${account ? accountControls(account, !!state.bootstrap?.cliTools.some(tool => tool.id === account && tool.installed)) : `
            <div class="form-grid-2">
              <label class="field">
                <span class="field-label">Provider</span>
                <select id="ob-provider" class="select">
                  ${(["anthropic", "openai", "gemini", "openrouter", "ollama", "custom"] as const)
                    .map(
                      (p) =>
                        `<option value="${escapeHtml(p)}" ${state.obProvider === p ? "selected" : ""}>${escapeHtml(p)}</option>`
                    )
                    .join("")}
                </select>
              </label>
              <label class="field">
                <span class="field-label">API Key (optional — saved in encrypted vault)</span>
                <input id="ob-api-key" class="input mono" type="password" value="${escapeHtml(state.obApiKey)}" placeholder="Leave blank if already configured" />
              </label>
            </div>

            `}
            <div style="padding:10px 12px;border-radius:var(--radius-sm);background:var(--bg);border:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:10px;">
              <span style="font-size:12px;color:var(--ink-muted);">Have an encrypted AI profile from another Studio site?</span>
              <button id="ob-open-import" type="button" class="btn btn-sm">${icon("upload", 12)} Import Profile</button>
            </div>
          `
              : step === 2
                ? `
            <label class="field">
              <span class="field-label">Site Name</span>
              <input id="ob-site-name" class="input" type="text" value="${escapeHtml(state.obSiteName)}" placeholder="Community Sports Club" />
            </label>

            <div class="field">
              <span class="field-label">Starter Template</span>
              <div class="ob-option-grid">
                ${templates
                  .map(
                    (tpl) => `
                  <button type="button" class="ob-option ${state.obStarterId === tpl.id ? "is-active" : ""}" data-ob-tpl="${escapeHtml(tpl.id)}">
                    <div style="font-weight:600;font-size:12.5px;">${escapeHtml(tpl.title)}</div>
                    <div style="font-size:11px;color:var(--ink-muted);">${escapeHtml(tpl.description || tpl.idea || "Start from your own description")}</div>
                  </button>
                `
                  )
                  .join("")}
              </div>
            </div>

            <div ${state.obStarterId === "migration" ? "hidden" : ""}>
            <label class="field">
              <span class="field-label">What should your app do? (optional)</span>
              <textarea id="ob-idea-text" class="textarea" rows="3" placeholder="Leave empty to try the starter. Adding a request runs your AI at launch.">${escapeHtml(state.obIdea)}</textarea>
            </label>

            <div class="field">
              <span class="field-label">Who can open this site?</span>
              <div style="display:flex;flex-wrap:wrap;gap:8px;">
                ${(["only_me", "cloudron_team", "public"] as const)
                  .filter(mode => !state.bootstrap?.standalone || mode !== "cloudron_team")
                  .map(
                    (mode) => `
                  <button type="button" class="btn btn-sm ${state.obAccessMode === mode ? "btn-primary" : ""}" data-ob-access="${escapeHtml(mode)}">
                    ${mode === "only_me" ? "Only Me" : mode === "cloudron_team" ? "Cloudron Team" : "Public"}
                  </button>
                `
                  )
                  .join("")}
              </div>
            </div>
            </div>

            <label class="check-row" ${state.bootstrap?.standalone ? 'style="display:none"' : ""}>
              <input id="ob-mail-check" type="checkbox" ${state.obMailEnabled ? "checked" : ""} />
              <span>Enable Cloudron email sending &amp; receiving (<code class="mono">/_hooks/mail</code>)</span>
            </label>
          `
                : `
            <div style="padding:14px;border-radius:var(--radius-sm);background:var(--bg);border:1px solid var(--border);display:flex;flex-direction:column;gap:8px;">
              <div style="font-weight:600;color:var(--success);display:flex;align-items:center;gap:6px;">
                ${icon("check", 15)} Ready to launch ${escapeHtml(state.obSiteName)}
              </div>
              <div style="font-size:12.5px;color:var(--ink-secondary);">
                <div><strong>AI Adapter:</strong> ${escapeHtml(state.obAdapter)} (${escapeHtml(state.obProvider)})</div>
                <div><strong>Template:</strong> ${escapeHtml(state.obStarterId)}</div>
                <div><strong>Access:</strong> ${state.obStarterId === "migration" ? "only me" : escapeHtml(state.obAccessMode.replace("_", " "))}${state.bootstrap?.standalone ? "" : ", Cloudron Mail " + (state.obMailEnabled ? "enabled" : "off")}</div>
              </div>
              <div style="font-size:12px;color:var(--ink-muted);">
                The starter becomes your initial site. Later changes follow your publishing setting.
              </div>
            </div>
          `
          }
        </div>

        <div class="modal-foot" style="justify-content:space-between;">
          <button id="ob-back-btn" type="button" class="btn" ${step === 1 ? "style=\"visibility:hidden;\"" : ""}>
            ${icon("chevron-left", 14)} Back
          </button>
          ${
            step < 3
              ? `<button id="ob-next-btn" type="button" class="btn btn-primary">Next ${icon("chevron-right", 14)}</button>`
              : `<button id="ob-launch-btn" type="button" class="btn btn-primary" ${state.obSubmitting ? "disabled" : ""}>
                  ${icon("rocket", 14)}
                  <span>${state.obSubmitting ? "Launching…" : "Create & Launch"}</span>
                </button>`
          }
        </div>
      </div>
    </div>
  `;

  document.getElementById("ob-skip-btn")?.addEventListener("click", () => {
    state.modal = { kind: "none" };
    renderModal();
  });

  if (step === 1) {
    if (account) bindAccountControls(root, account, true);
    document.getElementById("ob-use-account")?.addEventListener("change", e => {
      onboardingAccount = (e.target as HTMLInputElement).checked;
      state.obApiKey = "";
      renderModal();
    });
    root.querySelectorAll<HTMLButtonElement>("[data-ob-adapter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.obAdapter = btn.dataset.obAdapter as AgentAdapterId;
        state.obApiKey = "";
        onboardingAccount = true;
        if (state.obAdapter === "claude-code") state.obProvider = "anthropic";
        else if (state.obAdapter === "codex") state.obProvider = "openai";
        else if (state.obAdapter === "gemini" || state.obAdapter === "antigravity") state.obProvider = "gemini";
        renderModal();
      });
    });
    document.getElementById("ob-provider")?.addEventListener("change", (e) => {
      state.obProvider = (e.target as HTMLSelectElement).value as AgentConfig["provider"];
    });
    document.getElementById("ob-api-key")?.addEventListener("input", (e) => {
      state.obApiKey = (e.target as HTMLInputElement).value;
    });
    document.getElementById("ob-open-import")?.addEventListener("click", () => {
      state.modal = { kind: "ai_profile", mode: "import", exportedText: "" };
      renderModal();
    });
    document.getElementById("ob-next-btn")?.addEventListener("click", () => {
      state.modal = { kind: "onboarding", step: 2 };
      renderModal();
    });
  } else if (step === 2) {
    document.getElementById("ob-site-name")?.addEventListener("input", (e) => {
      state.obSiteName = (e.target as HTMLInputElement).value;
    });
    root.querySelectorAll<HTMLButtonElement>("[data-ob-tpl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.obTpl ?? "blank";
        state.obStarterId = id;
        if (id === "atlas" || id === "migration") state.obAccessMode = "only_me";
        renderModal();
      });
    });
    document.getElementById("ob-idea-text")?.addEventListener("input", (e) => {
      state.obIdea = (e.target as HTMLTextAreaElement).value;
    });
    root.querySelectorAll<HTMLButtonElement>("[data-ob-access]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.obAccessMode = btn.dataset.obAccess as AccessMode;
        renderModal();
      });
    });
    document.getElementById("ob-mail-check")?.addEventListener("change", (e) => {
      state.obMailEnabled = (e.target as HTMLInputElement).checked;
    });
    document.getElementById("ob-back-btn")?.addEventListener("click", () => {
      state.modal = { kind: "onboarding", step: 1 };
      renderModal();
    });
    document.getElementById("ob-next-btn")?.addEventListener("click", () => {
      state.modal = { kind: "onboarding", step: 3 };
      renderModal();
    });
  } else {
    document.getElementById("ob-back-btn")?.addEventListener("click", () => {
      state.modal = { kind: "onboarding", step: 2 };
      renderModal();
    });
    document.getElementById("ob-launch-btn")?.addEventListener("click", async () => {
      state.obSubmitting = true;
      renderModal();
      const secretMap: Record<AgentConfig["provider"], string> = {
        anthropic: "ANTHROPIC_API_KEY",
        openai: "OPENAI_API_KEY",
        gemini: "GEMINI_API_KEY",
        openrouter: "OPENROUTER_API_KEY",
        ollama: "OLLAMA_API_KEY",
        custom: "CUSTOM_API_KEY"
      };
      try {
        const res = await studioApi.completeOnboarding({
          siteName: state.obSiteName.trim() || "My ALOHA Site",
          starterId: state.obStarterId === "migration" ? "blank" : state.obStarterId,
          idea: state.obStarterId === "migration" ? "" : state.obIdea.trim(),
          accessMode: state.obStarterId === "migration" ? "only_me" : state.obAccessMode,
          mailEnabled: state.obMailEnabled,
          agentConfig: {
            adapter: account ? "direct-llm" : state.obAdapter,
            accountAdapter: account,
            provider: account ? AI_ACCOUNTS[account].provider : state.obProvider
          },
          apiKey: account ? undefined : state.obApiKey.trim() || undefined,
          secretName: !account && state.obApiKey.trim() ? secretMap[state.obProvider] : undefined
        });
        state.obSubmitting = false;
        state.modal = { kind: "none" };
        if (res.bootstrap) {
          applyBootstrapPayload(res.bootstrap);
        } else if (state.bootstrap && res.config) {
          state.bootstrap.config = res.config;
        } else if (state.bootstrap) {
          state.bootstrap.config.onboarded = true;
        }
        if (res.runId && draftText === state.obIdea) draftText = "";
        disposeWorkbenchXterm();
        lastPreviewIframeSrc = "";
        document.getElementById("main-root")?.replaceChildren();
        renderRoot();
        reloadPreviewIframe();
        if (state.obStarterId === "migration") openMigration();
        else addToast(res.runId ? "Request queued. Follow progress in Chat." : "Workspace ready.", "success");
      } catch (err) {
        state.obSubmitting = false;
        renderModal();
        addToast(err instanceof Error ? err.message : "Onboarding failed.", "danger");
      }
    });
  }
}

let restoring = false;
function bindModalClose(): void {
  const close = () => {
    if (restoring) return;
    state.modal = { kind: "none" };
    renderModal();
  };
  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) close();
  });
  document.getElementById("btn-modal-close")?.addEventListener("click", close);
  document.getElementById("btn-modal-cancel")?.addEventListener("click", close);
}

// ==================== TOASTS & GLOBAL KEYBOARD ====================

function renderToasts(): void {
  const root = document.getElementById("toast-root");
  if (!root) return;
  root.innerHTML = state.toasts
    .map(
      (t) => `
    <div class="toast is-${escapeHtml(t.kind)}" role="status">
      <span>${escapeHtml(t.message)}</span>
      <button type="button" class="btn btn-ghost btn-icon btn-sm" data-dismiss-toast="${escapeHtml(t.id)}" aria-label="Dismiss notification">
        ${icon("x", 13)}
      </button>
    </div>
  `
    )
    .join("");

  root.querySelectorAll<HTMLButtonElement>("[data-dismiss-toast]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.dismissToast);
      state.toasts = state.toasts.filter((t) => t.id !== id);
      renderToasts();
    });
  });
}

document.addEventListener("click", (e) => {
  if (state.healthPopoverOpen) {
    const target = e.target as HTMLElement | null;
    if (target && !target.closest(".health-wrap")) {
      // Keep the clicked control mounted so the browser can open its popover.
      state.healthPopoverOpen = false;
      document.querySelector(".health-popover")?.remove();
      document.getElementById("btn-health-pill")?.setAttribute("aria-expanded", "false");
    }
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || restoring) return;
  if (state.healthPopoverOpen) {
    state.healthPopoverOpen = false;
    renderTopbar();
  } else if (state.modal.kind === "cli_terminal") {
    finishLoginTerminal();
  } else if (state.modal.kind !== "none" && state.modal.kind !== "onboarding") {
    state.modal = { kind: "none" };
    renderModal();
  } else if (state.skillsDrawerOpen || state.guideDrawerOpen || state.healDrawerOpen) {
    openSideDrawer(null);
  } else if (state.appearanceOpen) {
    closeAppearanceDrawer();
  } else if (state.expertOpen) {
    state.expertOpen = false;
    renderTopbar();
    renderExpertDrawer();
  }
});

void loadBootstrap();
