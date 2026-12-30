import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import { once } from "node:events";
import { pinnedOptions, SsrfBlockedError, validateOutboundUrl, type ValidatedOutboundUrl } from "./ssrf.js";

export interface VaultReader {
  getSecret(name: string): string | null | Promise<string | null>;
}

export interface RunTokenSpec {
  runId: string;
  provider: string;
  model: string;
  dailyCapUsd: number;
}

export interface LlmProxyUpstreamUrls {
  anthropic?: string;
  openai?: string;
  openrouter?: string;
  ollama?: string;
  gemini?: string;
  custom?: string;
}

export interface LlmUsageEvent {
  runId: string;
  provider: string;
  model: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

export interface LlmProxyOptions {
  vault: VaultReader;
  upstreamBaseUrl?: LlmProxyUpstreamUrls;
  getDynamicUpstreams?: () => LlmProxyUpstreamUrls;
  getAllowedInternalHosts?: () => string[];
  getDailySpendUsd?: (runId: string, spec: RunTokenSpec) => number | Promise<number>;
  onUsageRecorded?: (event: LlmUsageEvent) => void | Promise<void>;
  host?: string;
  port?: number;
  requestTimeoutMs?: number;
}

export type LlmProxyServerOptions = LlmProxyOptions;

type ProxyRouteKind = "anthropic" | "openai" | "gemini";

interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
}

const DEFAULT_UPSTREAMS = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
  openrouter: "https://openrouter.ai/api",
  ollama: "http://127.0.0.1:11434",
  gemini: "https://generativelanguage.googleapis.com"
} as const;

const MODEL_PRICING_TABLE: Array<{ match: RegExp; pricing: ModelPricing }> = [
  { match: /claude-.*opus/i, pricing: { inputPerMillion: 15, outputPerMillion: 75 } },
  { match: /claude-.*haiku/i, pricing: { inputPerMillion: 0.8, outputPerMillion: 4 } },
  { match: /claude-/i, pricing: { inputPerMillion: 3, outputPerMillion: 15 } },
  { match: /gpt-4o-mini/i, pricing: { inputPerMillion: 0.15, outputPerMillion: 0.6 } },
  { match: /gpt-4o/i, pricing: { inputPerMillion: 2.5, outputPerMillion: 10 } },
  { match: /gpt-4\.1-mini/i, pricing: { inputPerMillion: 0.4, outputPerMillion: 1.6 } },
  { match: /gpt-4\.1-nano/i, pricing: { inputPerMillion: 0.1, outputPerMillion: 0.4 } },
  { match: /gpt-4\.1/i, pricing: { inputPerMillion: 2, outputPerMillion: 8 } },
  { match: /gpt-5/i, pricing: { inputPerMillion: 2.5, outputPerMillion: 10 } },
  { match: /o3-mini|o4-mini|o1-mini/i, pricing: { inputPerMillion: 1.1, outputPerMillion: 4.4 } },
  { match: /o1|o3/i, pricing: { inputPerMillion: 10, outputPerMillion: 40 } },
  { match: /gemini-.*flash-lite/i, pricing: { inputPerMillion: 0.075, outputPerMillion: 0.3 } },
  { match: /gemini-.*flash/i, pricing: { inputPerMillion: 0.15, outputPerMillion: 0.6 } },
  { match: /gemini-.*pro/i, pricing: { inputPerMillion: 1.25, outputPerMillion: 5 } }
];

const DEFAULT_FALLBACK_PRICING: ModelPricing = {
  inputPerMillion: 2.0,
  outputPerMillion: 8.0
};

function estimateCostUsd(provider: string, model: string, inputTokens: number, outputTokens: number): number {
  if (provider === "ollama") {
    return 0;
  }
  const entry = MODEL_PRICING_TABLE.find((item) => item.match.test(model));
  const pricing = entry ? entry.pricing : DEFAULT_FALLBACK_PRICING;
  const cost =
    (Math.max(0, inputTokens) / 1_000_000) * pricing.inputPerMillion +
    (Math.max(0, outputTokens) / 1_000_000) * pricing.outputPerMillion;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

function getUtcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function readRequestBody(req: http.IncomingMessage, maxBytes = 16 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        req.destroy(new Error("Request body exceeds maximum allowed size"));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function writeJson(res: http.ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(payload));
  res.end(payload);
}

function extractBearer(authHeader: string | string[] | undefined): string | null {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!raw) return null;
  const match = raw.match(/^\s*Bearer\s+(\S+)\s*$/i);
  return match ? match[1] : null;
}

function extractHeaderString(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function joinUpstreamUrl(baseUrl: string, suffixPath: string, searchParams: URLSearchParams): string {
  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  let cleanSuffix = suffixPath.startsWith("/") ? suffixPath : `/${suffixPath}`;

  if (basePath.endsWith("/v1") && (cleanSuffix === "/v1" || cleanSuffix.startsWith("/v1/"))) {
    cleanSuffix = cleanSuffix.slice(3) || "/";
  }

  base.pathname = `${basePath}${cleanSuffix}` || "/";
  const qs = searchParams.toString();
  base.search = qs ? `?${qs}` : "";
  return base.toString();
}

interface ParsedUsage {
  inputTokens: number;
  outputTokens: number;
  foundExplicit: boolean;
}

function extractUsageFromJsonObject(obj: unknown): ParsedUsage {
  if (!obj || typeof obj !== "object") {
    return { inputTokens: 0, outputTokens: 0, foundExplicit: false };
  }
  const record = obj as Record<string, unknown>;

  if (record.usage && typeof record.usage === "object") {
    const u = record.usage as Record<string, unknown>;
    const inTok =
      typeof u.input_tokens === "number"
        ? u.input_tokens
        : typeof u.prompt_tokens === "number"
          ? u.prompt_tokens
          : null;
    const outTok =
      typeof u.output_tokens === "number"
        ? u.output_tokens
        : typeof u.completion_tokens === "number"
          ? u.completion_tokens
          : null;
    if (inTok !== null || outTok !== null) {
      const cacheRead = typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0;
      const cacheCreate =
        typeof u.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : 0;
      return {
        inputTokens: (inTok ?? 0) + cacheRead + cacheCreate,
        outputTokens: outTok ?? 0,
        foundExplicit: true
      };
    }
  }

  if (record.message && typeof record.message === "object") {
    const nested = extractUsageFromJsonObject(record.message);
    if (nested.foundExplicit) {
      return nested;
    }
  }

  if (record.usageMetadata && typeof record.usageMetadata === "object") {
    const m = record.usageMetadata as Record<string, unknown>;
    const inTok = typeof m.promptTokenCount === "number" ? m.promptTokenCount : null;
    const outTok = typeof m.candidatesTokenCount === "number" ? m.candidatesTokenCount : null;
    if (inTok !== null || outTok !== null) {
      return {
        inputTokens: inTok ?? 0,
        outputTokens: outTok ?? 0,
        foundExplicit: true
      };
    }
  }

  return { inputTokens: 0, outputTokens: 0, foundExplicit: false };
}

function extractTextCharsFromSseEvent(obj: unknown): number {
  if (!obj || typeof obj !== "object") return 0;
  const r = obj as Record<string, unknown>;
  let chars = 0;
  if (r.delta && typeof r.delta === "object") {
    const d = r.delta as Record<string, unknown>;
    if (typeof d.text === "string") chars += d.text.length;
    if (typeof d.partial_json === "string") chars += d.partial_json.length;
  }
  if (Array.isArray(r.choices)) {
    for (const choice of r.choices) {
      if (choice && typeof choice === "object") {
        const c = choice as Record<string, unknown>;
        if (c.delta && typeof c.delta === "object") {
          const d = c.delta as Record<string, unknown>;
          if (typeof d.content === "string") chars += d.content.length;
        }
      }
    }
  }
  return chars;
}

export class LlmProxyServer {
  private readonly vault: VaultReader;
  private readonly upstreamBaseUrl: LlmProxyUpstreamUrls;
  private readonly getDynamicUpstreams?: () => LlmProxyUpstreamUrls;
  private readonly getAllowedInternalHosts?: () => string[];
  private readonly getDailySpendUsd?: (runId: string, spec: RunTokenSpec) => number | Promise<number>;
  private readonly onUsageRecorded?: (event: LlmUsageEvent) => void | Promise<void>;
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly requestTimeoutMs: number;

  private reservedUsd = 0;
  private readonly tokens = new Map<string, RunTokenSpec>();
  private readonly dailySpendByDate = new Map<string, number>();
  private server: http.Server | null = null;
  private boundPort = 0;

  constructor(options: LlmProxyOptions) {
    this.vault = options.vault;
    this.upstreamBaseUrl = options.upstreamBaseUrl ?? {};
    this.getDynamicUpstreams = options.getDynamicUpstreams;
    this.getAllowedInternalHosts = options.getAllowedInternalHosts;
    this.getDailySpendUsd = options.getDailySpendUsd;
    this.onUsageRecorded = options.onUsageRecorded;
    this.host = options.host ?? "127.0.0.1";
    this.requestedPort = options.port ?? 0;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
  }

  public mintRunToken(spec: RunTokenSpec): string {
    const token = `aloha_run_${crypto.randomBytes(16).toString("hex")}`;
    this.tokens.set(token, { ...spec });
    return token;
  }

  public revokeRunToken(token: string): boolean {
    return this.tokens.delete(token);
  }

  public getActiveTokenCount(): number {
    return this.tokens.size;
  }

  public getPort(): number {
    return this.boundPort;
  }

  public getBaseUrl(): string {
    if (!this.server || this.boundPort === 0) {
      throw new Error("LlmProxyServer is not listening");
    }
    return `http://${this.host}:${this.boundPort}`;
  }

  public async start(): Promise<{ host: string; port: number; url: string }> {
    if (this.server) {
      return { host: this.host, port: this.boundPort, url: this.getBaseUrl() };
    }

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          const message = err instanceof Error ? err.message : "Internal proxy error";
          writeJson(res, 502, { error: { type: "proxy_error", message } });
        } else {
          res.destroy();
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.requestedPort, this.host);
    });

    const addr = server.address();
    if (!addr || typeof addr === "string") {
      server.close();
      throw new Error("Unexpected address type from LlmProxyServer");
    }

    this.server = server;
    this.boundPort = addr.port;
    return {
      host: this.host,
      port: this.boundPort,
      url: this.getBaseUrl()
    };
  }

  public async stop(): Promise<void> {
    this.tokens.clear();
    if (!this.server) {
      return;
    }
    const srv = this.server;
    this.server = null;
    this.boundPort = 0;
    await new Promise<void>((resolve, reject) => {
      srv.close((err) => (err ? reject(err) : resolve()));
    });
  }

  private hasUnsafeSuffixPath(suffixPath: string): boolean {
    if (suffixPath.includes("..") || suffixPath.includes("\\") || suffixPath.includes("\0")) {
      return true;
    }
    try {
      const decoded = decodeURIComponent(suffixPath);
      if (decoded.includes("..") || decoded.includes("\\") || decoded.includes("\0")) {
        return true;
      }
    } catch {
      return true;
    }
    return false;
  }

  private isAllowedInferencePath(kind: ProxyRouteKind, path: string, method?: string): boolean {
    if (method === "GET") {
      if (kind === "openai" && (path === "/models" || path === "/api/tags")) return true;
      if (kind === "gemini" && path === "/v1beta/models") return true;
      return /^\/v1\/models(?:\/[\w.-]+)?$/.test(path);
    }
    if (method !== "POST") return false;
    if (kind === "anthropic")
      return ["/v1/messages", "/v1/messages/count_tokens", "/v1/complete"].includes(path);
    if (kind === "gemini")
      return /^\/v1(?:beta)?\/models\/[\w.-]+:(?:generateContent|streamGenerateContent|countTokens)$/.test(
        path
      );
    return [
      "/v1/chat/completions",
      "/v1/completions",
      "/v1/responses",
      "/v1/embeddings",
      "/chat/completions",
      "/responses",
      "/api/chat",
      "/api/generate",
      "/api/embeddings"
    ].includes(path);
  }

  private resolveRouteAndToken(
    req: http.IncomingMessage,
    parsedUrl: URL
  ): { routeKind: ProxyRouteKind; suffixPath: string; token: string | null } | null {
    const pathname = parsedUrl.pathname;

    if (pathname === "/anthropic" || pathname.startsWith("/anthropic/")) {
      const suffixPath = pathname.slice("/anthropic".length) || "/";
      const token =
        extractHeaderString(req.headers["x-api-key"]) ?? extractBearer(req.headers["authorization"]);
      return { routeKind: "anthropic", suffixPath, token };
    }

    if (pathname === "/openai" || pathname.startsWith("/openai/")) {
      const suffixPath = pathname.slice("/openai".length) || "/";
      const token = extractBearer(req.headers["authorization"]);
      return { routeKind: "openai", suffixPath, token };
    }

    if (pathname === "/gemini" || pathname.startsWith("/gemini/")) {
      const suffixPath = pathname.slice("/gemini".length) || "/";
      const token =
        extractHeaderString(req.headers["x-goog-api-key"]) ??
        parsedUrl.searchParams.get("key") ??
        extractBearer(req.headers["authorization"]);
      return { routeKind: "gemini", suffixPath, token };
    }

    return null;
  }

  private getExpectedRouteKind(provider: string): ProxyRouteKind | null {
    const normalized = provider.trim().toLowerCase();
    if (normalized === "anthropic") return "anthropic";
    if (normalized === "gemini") return "gemini";
    if (
      normalized === "openai" ||
      normalized === "openrouter" ||
      normalized === "ollama" ||
      normalized === "custom"
    ) {
      return "openai";
    }
    return null;
  }

  private async resolveUpstreamTarget(spec: RunTokenSpec, suffixPath: string, params: URLSearchParams) {
    const provider = spec.provider.trim().toLowerCase() as keyof LlmProxyUpstreamUrls;
    const dynamic = this.getDynamicUpstreams?.()[provider]?.trim();
    const fixed = this.upstreamBaseUrl[provider]?.trim();
    // A custom provider may speak the OpenAI protocol but its key and prompts
    // must never be forwarded to OpenAI when the endpoint is unset.
    const base = dynamic || fixed || (provider === "custom" ? undefined : DEFAULT_UPSTREAMS[provider]);
    if (!base) throw Error("Configure a custom provider URL");
    const query = new URLSearchParams();
    for (const key of ["alt", "beta", "api-version", "pageSize", "pageToken"]) {
      const value = params.get(key);
      if (value) query.set(key, value);
    }
    const target = joinUpstreamUrl(base, suffixPath, query);
    // Only process-provided fixtures and the built-in local Ollama endpoint can
    // use loopback implicitly. All site-configured endpoints need explicit policy.
    const allowed = [...(this.getAllowedInternalHosts?.() ?? [])];
    const url = new URL(target);
    if (
      !dynamic &&
      (fixed || provider === "ollama") &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
      allowed.push(url.host);
    const validated = await validateOutboundUrl(target, allowed);
    const headers: Record<string, string> = {};
    if (provider !== "ollama") {
      const keyName = provider.toUpperCase() + "_API_KEY";
      const secret = await this.vault.getSecret(keyName);
      if (!secret && provider !== "custom") throw Error("Missing " + keyName + " in Vault");
      if (secret) {
        if (provider === "anthropic") headers["x-api-key"] = secret;
        else if (provider === "gemini") headers["x-goog-api-key"] = secret;
        else headers.authorization = "Bearer " + secret;
      }
    }
    return { validated, headers };
  }

  private async recordUsage(event: LlmUsageEvent): Promise<void> {
    const dateKey = getUtcDateKey();
    const prev = this.dailySpendByDate.get(dateKey) ?? 0;
    this.dailySpendByDate.set(dateKey, prev + event.costUsd);

    if (this.onUsageRecorded) {
      try {
        await this.onUsageRecorded(event);
      } catch {
        // Never allow telemetry callback errors to break proxy response handling
      }
    }
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawUrl = req.url ?? "/";
    const rawPath = rawUrl.split(/[?#]/)[0] ?? "/";
    for (const prefix of ["/anthropic", "/openai", "/gemini"]) {
      if (rawPath === prefix || rawPath.startsWith(`${prefix}/`)) {
        const rawSuffix = rawPath.slice(prefix.length) || "/";
        if (this.hasUnsafeSuffixPath(rawSuffix)) {
          writeJson(res, 400, {
            error: { type: "invalid_path", message: "Invalid proxy request path" }
          });
          return;
        }
        break;
      }
    }

    const parsedUrl = new URL(rawUrl, "http://127.0.0.1");
    const route = this.resolveRouteAndToken(req, parsedUrl);
    if (!route) {
      writeJson(res, 404, {
        error: { type: "not_found", message: `Unknown proxy route: ${parsedUrl.pathname}` }
      });
      return;
    }

    if (
      this.hasUnsafeSuffixPath(route.suffixPath) ||
      !this.isAllowedInferencePath(route.routeKind, route.suffixPath, req.method)
    ) {
      writeJson(res, 400, {
        error: { type: "invalid_path", message: "Disallowed or unsafe upstream proxy path" }
      });
      return;
    }

    if (!route.token || !route.token.startsWith("aloha_run_")) {
      writeJson(res, 401, {
        error: { type: "authentication_error", message: "Missing ALOHA ephemeral run token" }
      });
      return;
    }

    const spec = this.tokens.get(route.token);
    if (!spec) {
      writeJson(res, 401, {
        error: { type: "authentication_error", message: "Invalid or revoked ALOHA run token" }
      });
      return;
    }

    const expectedRouteKind = this.getExpectedRouteKind(spec.provider);
    if (expectedRouteKind !== route.routeKind) {
      writeJson(res, 403, {
        error: {
          type: "provider_route_mismatch",
          message: `Run token for provider "${spec.provider}" is not permitted on /${route.routeKind} route`
        }
      });
      return;
    }

    const model = spec.model;
    const isPost = req.method === "POST";
    let body: string | undefined;
    let reserved = 0;
    if (isPost) {
      const bytes = await readRequestBody(req);
      let parsed;
      try {
        parsed = JSON.parse(bytes.toString());
      } catch {
        /* reject below */
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        writeJson(res, 400, { error: { type: "invalid_body", message: "Expected a JSON object" } });
        return;
      }
      const gemini = route.routeKind === "gemini";
      if (
        !model ||
        (gemini && route.suffixPath.split("/").pop()?.split(":")[0] !== model) ||
        ((!gemini || Object.hasOwn(parsed, "model")) && parsed.model !== model) ||
        Object.hasOwn(parsed, "models") ||
        parsed.background === true
      ) {
        writeJson(res, 403, {
          error: { type: "model_mismatch", message: "Use the model selected for this run" }
        });
        return;
      }
      // Re-encode the validated object so providers cannot interpret duplicate keys differently.
      body = JSON.stringify(parsed);
      const maximum = (values:unknown[], fallback:number) => {
        const provided = values.filter(n=>n!==undefined);
        if (!provided.length) return fallback;
        if (!provided.every(n=>typeof n==="number" && Number.isSafeInteger(n) && n>0)) return NaN;
        return Math.max(...provided as number[]);
      };
      const limit = maximum([parsed.max_output_tokens,parsed.max_completion_tokens,parsed.max_tokens,
        parsed.generationConfig?.maxOutputTokens,parsed.options?.num_predict],4096);
      const copies = maximum([parsed.n,parsed.generationConfig?.candidateCount],1);
      if (!Number.isSafeInteger(limit * copies)) {
        writeJson(res, 400, { error: { type: "invalid_limit", message: "Invalid output limit" } });
        return;
      }
      reserved = estimateCostUsd(spec.provider, model, Math.ceil(bytes.length / 4), limit * copies);
      const spent = Math.max(
        this.dailySpendByDate.get(getUtcDateKey()) ?? 0,
        (await this.getDailySpendUsd?.(spec.runId, spec)) ?? 0
      );
      if (
        !Number.isFinite(spent + reserved + spec.dailyCapUsd) ||
        spent >= spec.dailyCapUsd ||
        spent + this.reservedUsd + reserved > spec.dailyCapUsd
      ) {
        writeJson(res, 429, {
          error: { type: "budget_exceeded", message: "Daily AI budget unavailable or already reserved" }
        });
        return;
      }
      this.reservedUsd += reserved;
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("Upstream LLM request timed out")),
      this.requestTimeoutMs
    );
    const onClientClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once("close", onClientClose);
    let upstream: http.IncomingMessage | undefined;
    let billable = false;
    let inputTokens = 0,
      outputTokens = 0,
      textChars = 0,
      totalBytes = 0;
    try {
      let validated: ValidatedOutboundUrl;
      let headers: Record<string, string>;
      try {
        ({ validated, headers } = await this.resolveUpstreamTarget(
          spec,
          route.suffixPath,
          parsedUrl.searchParams
        ));
      } catch (err) {
        if (err instanceof SsrfBlockedError)
          writeJson(res, 403, { error: { type: "ssrf_blocked", code: err.code } });
        else
          writeJson(res, 503, {
            error: { type: "configuration_error", message: "Check the upstream URL and provider key" }
          });
        return;
      }
      if (this.tokens.get(route.token) !== spec || res.destroyed) {
        if (!res.destroyed) writeJson(res, 401, { error: { type: "revoked_token" } });
        return;
      }
      for (const key of ["accept", "anthropic-version", "anthropic-beta"]) {
        const value = extractHeaderString(req.headers[key]);
        if (value) headers[key] = value;
      }
      if (body) {
        headers["content-type"] = "application/json";
        headers["content-length"] = String(Buffer.byteLength(body));
      }
      const client = validated.url.protocol === "https:" ? https : http;
      upstream = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const request = client.request(
          validated.url,
          {
            ...pinnedOptions(validated),
            method: req.method,
            headers,
            signal: controller.signal
          },
          resolve
        );
        request.on("error", reject);
        request.end(body);
      });
      const status = upstream.statusCode ?? 502;
      if (status >= 300 && status < 400) throw new Error("Upstream redirects are not supported");
      billable =
        isPost &&
        status >= 200 &&
        status < 300 &&
        !route.suffixPath.endsWith("count_tokens") &&
        !route.suffixPath.endsWith(":countTokens");
      const type = upstream.headers["content-type"] ?? "application/json";
      const stream = type.toLowerCase().includes("text/event-stream");
      const max = (stream ? 64 : 16) * 1024 * 1024;
      if (Number(upstream.headers["content-length"]) > max) throw new Error("Upstream response too large");
      res.statusCode = status;
      res.setHeader("content-type", type);
      res.setHeader("cache-control", "no-store");
      if (upstream.headers["retry-after"]) res.setHeader("retry-after", upstream.headers["retry-after"]);
      const usage = (value: string) => {
        try {
          const event = JSON.parse(value);
          textChars += extractTextCharsFromSseEvent(event);
          const parsed = extractUsageFromJsonObject(event?.response ?? event);
          if (Number.isSafeInteger(parsed.inputTokens))
            inputTokens = Math.max(inputTokens, parsed.inputTokens);
          if (Number.isSafeInteger(parsed.outputTokens))
            outputTokens = Math.max(outputTokens, parsed.outputTokens);
        } catch {
          /* Non-JSON frames use the byte estimate. */
        }
      };
      const chunks: Buffer[] = [];
      const decoder = new TextDecoder();
      let pending = "";
      for await (const chunk of upstream) {
        totalBytes += chunk.length;
        if (totalBytes > max) throw new Error("Upstream response too large");
        if (!stream) {
          chunks.push(chunk);
          continue;
        }
        if (!res.write(chunk)) await once(res, "drain", { signal: controller.signal });
        pending += decoder.decode(chunk, { stream: true });
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? "";
        if (pending.length > 2 * 1024 * 1024) throw new Error("Upstream event too large");
        for (const line of lines) if (line.startsWith("data:")) usage(line.slice(5).trim());
      }
      if (stream) {
        if (pending.startsWith("data:")) usage(pending.slice(5).trim());
        res.end();
      } else {
        const result = Buffer.concat(chunks);
        usage(result.toString());
        res.end(result);
      }
    } finally {
      upstream?.destroy();
      res.off("close", onClientClose);
      clearTimeout(timer);
      try {
        if (billable) {
          inputTokens ||= Math.max(1, Math.ceil(Buffer.byteLength(body ?? "") / 4));
          outputTokens ||= Math.max(1, Math.ceil((textChars || totalBytes) / 4));
          const costUsd = estimateCostUsd(spec.provider, model, inputTokens, outputTokens);
          await this.recordUsage({
            runId: spec.runId,
            provider: spec.provider,
            model,
            inputTokens,
            outputTokens,
            costUsd
          });
        }
      } finally {
        this.reservedUsd = Math.max(0, this.reservedUsd - reserved);
      }
    }
  }
}
