import { studioFetch, tabKey } from "./tab.js";
import type { StudioWsConnectionState, StudioWsEvent } from "./api.js";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function fields(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return record(value) && keys.every(key => typeof value[key] === "string");
}

function list(value: unknown, ...keys: string[]) {
  return Array.isArray(value) && value.every(item => fields(item, ...keys));
}

function sessions(value: unknown) {
  return Array.isArray(value) && value.every(session =>
    fields(session,"id","title","createdAt","preset") && typeof session.running === "boolean");
}

// The Studio server sends a single, flat protocol. Reject unknown shapes before
// mutating application state. Session identity comes only from HTTP bootstrap.
function valid(raw: unknown): raw is StudioWsEvent {
  if (!record(raw) || (raw.sessionId !== undefined && typeof raw.sessionId !== "string")) return false;
  switch (raw.type) {
    case "checks_changed": return true;
    case "approval_updated": return list(raw.approvals, "id","title","kind","detail","status","createdAt","expiresAt");
    case "cron_run": return fields(raw.run,"id","jobName","path","trigger");
    case "health": return fields(raw.health,"state","label","detail") &&
      Number.isFinite(raw.health.openErrorsCount) && Number.isFinite(raw.health.pendingPublishCount) &&
      Array.isArray(raw.health.circuitTrippedFingerprints) && raw.health.circuitTrippedFingerprints.every(id => typeof id === "string");
    case "card": return fields(raw.card,"id","runId","kind","title","timestamp") &&
      (raw.card.detail == null || typeof raw.card.detail === "string");
    case "chat": return fields(raw.message,"id","role","content","createdAt") &&
      ["assistant","user","system"].includes(String(raw.message.role)) &&
      (raw.message.costUsd == null || Number.isFinite(raw.message.costUsd)) &&
      (raw.message.commitSha == null || typeof raw.message.commitSha === "string") &&
      (raw.message.selectedElement == null || fields(raw.message.selectedElement,"label"));
    case "cli": return typeof raw.line === "string";
    case "checkpoint": return fields(raw.checkpoint,"sha","shortSha","subject","trigger","agent","model","createdAt") &&
      typeof raw.checkpoint.isPublished === "boolean" && (raw.checkpoint.files == null ||
        (Array.isArray(raw.checkpoint.files) && raw.checkpoint.files.every(f => typeof f === "string")));
    case "budget": return record(raw.budget) && [raw.budget.todayUsd,raw.budget.dailyCapUsd,raw.budget.totalUsd,raw.budget.runCountToday].every(Number.isFinite);
    case "config": return fields(raw.config,"siteName","accessMode","publishMode","starterId","liveOriginUrl","studioOriginUrl") &&
      fields(raw.config.agentConfig,"adapter","provider","builderModel","guardModel") &&
      Array.isArray(raw.config.allowedInternalHosts) && raw.config.allowedInternalHosts.every(host => typeof host === "string");
    case "theme": return fields(raw.theme,"preset","accent","fontSans");
    case "preview_reload": return raw.route === undefined || typeof raw.route === "string";
    case "error_event": return fields(raw.event,"id","fingerprint","route","message","errorClass","circuitState","lastSeenAt");
    case "mail": return fields(raw.mail,"id","direction","subject","fromAddress","toAddress","bodyPreview","status","createdAt");
    case "run_start": case "run_end": return typeof raw.runId === "string" && (raw.costUsd == null || Number.isFinite(raw.costUsd));
    case "terminal:review": return typeof raw.sessionId === "string" && typeof raw.blocked === "boolean" &&
      fields(raw.proposal,"id") && Array.isArray(raw.proposal.files) &&
      raw.proposal.files.every(f => fields(f,"path","content") && (f.before === null || typeof f.before === "string"));
    case "terminal:review-error": return fields(raw,"sessionId","error");
    case "terminal:applied": return typeof raw.sessionId === "string" && Number.isSafeInteger(raw.count) && typeof raw.closed === "boolean";
    case "terminal:started": return fields(raw,"preset","label");
    case "terminal:attached": return fields(raw,"sessionId","preset","title","scrollback") &&
      (raw.url === null || typeof raw.url === "string") && typeof raw.running === "boolean" && sessions(raw.sessions);
    case "terminal:list": return sessions(raw.sessions);
    case "terminal:data": return typeof raw.data === "string";
    case "terminal:url": return typeof raw.url === "string";
    case "terminal:exit": return Number.isInteger(raw.exitCode);
    case "terminal:error": return typeof raw.error === "string";
    default: return false;
  }
}

export function normalizeWsEvent(raw: unknown): StudioWsEvent | null {
  return valid(raw) ? raw : null;
}

// A local Studio remains reachable over loopback without a network interface.
// WebKit reports navigator.onLine=false in that case, even after a successful login.
function isRemoteOffline(): boolean {
  return window.navigator.onLine === false &&
    !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
}

export class StudioSocketClient {
  private socket: WebSocket | null = null;
  private timer: number | undefined;
  private revision = 0;
  private attempt = 0;
  private readonly online = () => void this.retry(this.revision);

  constructor(
    private readonly onEvent: (event: StudioWsEvent) => void,
    private readonly onStateChange?: (state: StudioWsConnectionState) => void
  ) {}

  send(payload: Record<string, unknown>) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(payload));
    return true;
  }

  connect() {
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;
    this.cancelRetry();
    if (isRemoteOffline()) return this.schedule();
    this.onStateChange?.("connecting");
    try {
      const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
      const key = tabKey();
      const url = scheme + "//" + window.location.host + "/ws";
      const socket = key ? new WebSocket(url, "aloha." + key) : new WebSocket(url);
      this.socket = socket;
      socket.addEventListener("open", () => {
        if (this.socket !== socket) return;
        this.attempt = 0;
        this.onStateChange?.("open");
      });
      socket.addEventListener("message", msg => {
        if (this.socket !== socket || typeof msg.data !== "string") return;
        let frame: unknown;
        try { frame = JSON.parse(msg.data); } catch { return; }
        const event = normalizeWsEvent(frame);
        if (event) this.onEvent(event);
      });
      socket.addEventListener("close", event => {
        if (this.socket !== socket) return;
        this.socket = null;
        if ([1008,4001,4003,4401,4403].includes(event.code)) this.disconnect();
        else this.schedule();
      });
    } catch {
      this.schedule();
    }
  }

  disconnect() {
    this.cancelRetry();
    const old = this.socket;
    this.socket = null;
    old?.close(1000, "client disconnect");
    this.onStateChange?.("closed");
  }

  private schedule() {
    this.cancelRetry();
    this.onStateChange?.("closed");
    if (isRemoteOffline()) {
      window.addEventListener("online", this.online, { once:true });
      return;
    }
    const delay = Math.min(15000,1000 * 2 ** Math.min(this.attempt++,4)) + Math.random() * 350;
    const revision = this.revision;
    this.timer = window.setTimeout(() => void this.retry(revision), delay);
  }

  private async retry(revision: number) {
    if (revision !== this.revision) return;
    if (isRemoteOffline()) return this.schedule();
    // Browsers hide the HTTP status of a failed WebSocket handshake.
    try {
      const res = await studioFetch("/api/guard/status", {
        headers: { "X-Aloha-Studio":"1", Accept:"application/json" },
        cache:"no-store", signal:AbortSignal.timeout(8000)
      });
      await res.body?.cancel();
      if (revision !== this.revision) return;
      if (res.status === 401 || res.status === 403 || res.redirected) return this.disconnect();
      if (res.ok) return this.connect();
    } catch { /* retry transient network failures */ }
    if (revision === this.revision) this.schedule();
  }

  private cancelRetry() {
    ++this.revision;
    window.clearTimeout(this.timer);
    window.removeEventListener("online", this.online);
  }
}
