import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { scryptAsync } from "../security/scrypt.js";
import { SsrfBlockedError, ssrfSafeFetch } from "../security/ssrf.js";
import { MailService } from "./mail-service.js";

const DEFAULT_BRIDGE_SOCKET = "/run/aloha/bridge.sock";
const DEFAULT_SCRYPT_N = 16384;
const DEFAULT_SCRYPT_R = 8;
const DEFAULT_SCRYPT_P = 1;
const DEFAULT_SCRYPT_KEYLEN = 64;
const MAX_RATE_LIMIT_KEYS = 10_000;

export interface CronJobRecord {
  name: string;
  schedule: string;
  path: string;
  method: string;
  registeredAt: string;
}

export interface BridgeServerOptions {
  socketPath?: string;
  bridgeToken?: string;
  socketMode?: number;
  offline?: boolean;
  mailService?: MailService;
  allowedInternalHosts?: string[];
  getAllowedInternalHosts?: () => string[] | Promise<string[]>;
  initialCronJobs?: Array<{name:string; schedule:string; path:string; createdAt:string}>;
  onCronRegister?: (job: CronJobRecord) => void | Promise<void>;
  onCronUnregister?: (name: string) => void | Promise<void>;
  resolveAppSecret?: (name: string, targetUrl: URL) => { ok: true; value: string } | { ok: false; error: string };
  hasAppSecret?: (name: string) => boolean;
}

function timingSafeTokenMatch(expected: string, actual: string): boolean {
  const key = "aloha-bridge-token-hmac";
  const a = crypto.createHmac("sha256", key).update(expected, "utf8").digest();
  const b = crypto.createHmac("sha256", key).update(actual, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

export function matchesAllowedHost(targetUrl: URL, pattern: string): boolean {
  const clean = pattern.trim().toLowerCase();
  if (!clean || clean === "*") return false;
  const hostWithPort = targetUrl.host.toLowerCase();
  const hostname = targetUrl.hostname.toLowerCase();
  if (clean.includes(":")) {
    if (clean.startsWith("*.")) {
      const suffix = clean.slice(1); // .example.com:8443
      const colonIdx = suffix.lastIndexOf(":");
      const hostSuffix = suffix.slice(0, colonIdx);
      const port = suffix.slice(colonIdx + 1);
      return targetUrl.port === port && hostname.endsWith(hostSuffix) && hostname.length > hostSuffix.length;
    }
    return hostWithPort === clean;
  }
  if (clean.startsWith("*.")) {
    const suffix = clean.slice(1); // .example.com
    return hostname.endsWith(suffix) && hostname.length > suffix.length;
  }
  return hostname === clean;
}

function isValidCronSchedule(schedule: string): boolean {
  const trimmed = schedule.trim();
  if (/^@(yearly|annually|monthly|weekly|daily|midnight|hourly)$/i.test(trimmed)) {
    return true;
  }
  const fields = trimmed.split(/\s+/);
  return fields.length === 5 && fields.every((f) => /^[0-9*,/-]+$/.test(f));
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        req.destroy(new Error("Request payload too large"));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new Error("JSON request body must be an object"));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error("Invalid JSON request body"));
      }
    });
    req.on("error", reject);
  });
}

function writeJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: Record<string, unknown>
): void {
  const json = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(json));
  res.end(json);
}

export class BridgeServer {
  private readonly socketPath: string;
  private readonly bridgeToken: string;
  private readonly socketMode: number;
  private readonly offline: boolean;
  private readonly mailService: MailService;
  private readonly staticAllowedInternalHosts?: string[];
  private readonly getAllowedInternalHosts?: () => string[] | Promise<string[]>;
  private readonly onCronRegister?: (job: CronJobRecord) => void | Promise<void>;
  private readonly onCronUnregister?: (name: string) => void | Promise<void>;
  private readonly resolveAppSecret?: (name: string, targetUrl: URL) => { ok: true; value: string } | { ok: false; error: string };
  private readonly hasAppSecret?: (name: string) => boolean;

  private readonly rateLimitWindows = new Map<string, { timestamps: number[]; expires: number }>();
  private readonly cronJobs = new Map<string, CronJobRecord>();
  private server: http.Server | null = null;

  constructor(options: BridgeServerOptions = {}) {
    this.socketPath =
      options.socketPath ?? process.env.ALOHA_BRIDGE_SOCKET ?? DEFAULT_BRIDGE_SOCKET;
    this.bridgeToken =
      options.bridgeToken ??
      process.env.ALOHA_BRIDGE_TOKEN ??
      crypto.randomBytes(32).toString("hex");
    this.socketMode = options.socketMode ?? 0o660;
    this.offline = Boolean(options.offline);
    this.mailService = options.mailService ?? new MailService();
    this.staticAllowedInternalHosts = options.allowedInternalHosts;
    this.getAllowedInternalHosts = options.getAllowedInternalHosts;
    for (const job of options.initialCronJobs ?? []) {
      this.cronJobs.set(job.name, {name:job.name, path:job.path, schedule:job.schedule, method:"POST", registeredAt:job.createdAt});
    }
    this.onCronRegister = options.onCronRegister;
    this.onCronUnregister = options.onCronUnregister;
    this.resolveAppSecret = options.resolveAppSecret;
    this.hasAppSecret = options.hasAppSecret;
  }

  public getSocketPath(): string {
    return this.socketPath;
  }

  public getToken(): string {
    return this.bridgeToken;
  }

  public getCronJobs(): CronJobRecord[] {
    return Array.from(this.cronJobs.values());
  }

  public getCronJob(name: string): CronJobRecord | undefined {
    return this.cronJobs.get(name);
  }

  public async start(): Promise<{ socketPath: string }> {
    if (this.server) {
      return { socketPath: this.socketPath };
    }

    const dir = path.dirname(this.socketPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    try {
      fs.lstatSync(this.socketPath);
      fs.unlinkSync(this.socketPath);
    } catch {
      // No pre-existing socket file
    }

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          const message = err instanceof Error ? err.message : "Bridge internal error";
          writeJson(res, 500, { ok: false, error: message });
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
      server.listen(this.socketPath);
    });

    fs.chmodSync(this.socketPath, this.socketMode);
    this.server = server;
    return { socketPath: this.socketPath };
  }

  public async stop(): Promise<void> {
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve, reject) => {
        srv.close((err) => (err ? reject(err) : resolve()));
        srv.closeAllConnections();
      });
    }
    try {
      if (fs.existsSync(this.socketPath)) {
        fs.unlinkSync(this.socketPath);
      }
    } catch {
      // Best-effort cleanup
    }
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const rawHeader = req.headers["x-aloha-bridge-token"];
    const providedToken = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!providedToken || !timingSafeTokenMatch(this.bridgeToken, providedToken)) {
      writeJson(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }

    const parsedUrl = new URL(req.url ?? "/", "http://localhost");
    const pathname = parsedUrl.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    if (method === "GET" && pathname === "/internal/cron/list") {
      writeJson(res, 200, { ok: true, jobs: this.getCronJobs() });
      return;
    }

    if (method !== "POST") {
      writeJson(res, 405, { ok: false, error: "Method not allowed; use POST" });
      return;
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Bad request";
      writeJson(res, 400, { ok: false, error: message });
      return;
    }

    switch (pathname) {
      case "/internal/crypto/hash-password":
        await this.handleHashPassword(body, res);
        return;
      case "/internal/crypto/verify-password":
        await this.handleVerifyPassword(body, res);
        return;
      case "/internal/crypto/random-token":
        this.handleRandomToken(body, res);
        return;
      case "/internal/auth/rate-limit":
        this.handleRateLimit(body, res);
        return;
      case "/internal/mail/send":
        await this.handleMailSend(body, res);
        return;
      case "/internal/http/fetch":
      case "/internal/http/request":
        if (this.offline) return writeJson(res, 403, { ok: false, error: "External HTTP disabled in tests" });
        await this.handleHttpFetch(body, res);
        return;
      case "/internal/http/has-secret":
        this.handleHasSecret(body, res);
        return;
      case "/internal/cron/register":
        await this.handleCronRegister(body, res);
        return;
      case "/internal/cron/unregister":
        await this.handleCronUnregister(body, res);
        return;
      case "/internal/cron/list":
        writeJson(res, 200, { ok: true, jobs: this.getCronJobs() });
        return;
      default:
        writeJson(res, 404, { ok: false, error: `Unknown bridge route: ${pathname}` });
    }
  }

  private async handleHashPassword(
    body: Record<string, unknown>,
    res: http.ServerResponse
  ): Promise<void> {
    if (typeof body.password !== "string" || body.password.length === 0 || body.password.length > 4096) {
      writeJson(res, 400, {
        ok: false,
        error: "password must be a non-empty string (max 4096 chars)"
      });
      return;
    }

    const salt = crypto.randomBytes(16);
    const derived = await scryptAsync(body.password, salt, DEFAULT_SCRYPT_KEYLEN, {
      N: DEFAULT_SCRYPT_N,
      r: DEFAULT_SCRYPT_R,
      p: DEFAULT_SCRYPT_P
    });

    const hash = `scrypt$${DEFAULT_SCRYPT_N}$${DEFAULT_SCRYPT_R}$${DEFAULT_SCRYPT_P}$${salt.toString("hex")}$${derived.toString("hex")}`;
    writeJson(res, 200, { ok: true, hash });
  }

  private async handleVerifyPassword(
    body: Record<string, unknown>,
    res: http.ServerResponse
  ): Promise<void> {
    if (typeof body.password !== "string" || body.password.length > 4096 || typeof body.hash !== "string" || body.hash.length > 512) {
      writeJson(res, 400, {
        ok: false,
        error: "password and hash strings are required"
      });
      return;
    }

    const parts = body.hash.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") {
      writeJson(res, 200, { ok: true, valid: false });
      return;
    }

    const N = Number.parseInt(parts[1], 10);
    const r = Number.parseInt(parts[2], 10);
    const p = Number.parseInt(parts[3], 10);
    const saltHex = parts[4];
    const hashHex = parts[5];

    if (
      !Number.isInteger(N) ||
      !Number.isInteger(r) ||
      !Number.isInteger(p) ||
      N < 1024 ||
      N > 1048576 ||
      (N & (N - 1)) !== 0 ||
      r < 1 ||
      r > 32 ||
      p < 1 ||
      p > 16 || N * r * p > 524288 ||
      !/^[0-9a-fA-F]+$/.test(saltHex) ||
      !/^[0-9a-fA-F]+$/.test(hashHex) ||
      saltHex.length % 2 !== 0 ||
      hashHex.length % 2 !== 0
    ) {
      writeJson(res, 200, { ok: true, valid: false });
      return;
    }

    const salt = Buffer.from(saltHex, "hex");
    const expectedHash = Buffer.from(hashHex, "hex");
    if (salt.length === 0 || expectedHash.length === 0) {
      writeJson(res, 200, { ok: true, valid: false });
      return;
    }

    let valid = false;
    try {
      const derived = await scryptAsync(body.password, salt, expectedHash.length, {
        N,
        r,
        p,
        maxmem: 128 * 1024 * 1024
      });
      valid =
        derived.length === expectedHash.length &&
        crypto.timingSafeEqual(derived, expectedHash);
    } catch {
      valid = false;
    }
    writeJson(res, 200, { ok: true, valid });
  }

  private handleRandomToken(body: Record<string, unknown>, res: http.ServerResponse): void {
    const rawBytes = body.bytes ?? 32;
    if (
      typeof rawBytes !== "number" ||
      !Number.isInteger(rawBytes) ||
      rawBytes < 1 ||
      rawBytes > 256
    ) {
      writeJson(res, 400, { ok: false, error: "bytes must be an integer between 1 and 256" });
      return;
    }
    const token = crypto.randomBytes(rawBytes).toString("base64url");
    writeJson(res, 200, { ok: true, token });
  }

  private handleRateLimit(body: Record<string, unknown>, res: http.ServerResponse): void {
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!key) {
      writeJson(res, 400, { ok: false, error: "key must be a non-empty string" });
      return;
    }

    const limit = typeof body.limit === "number" ? Math.floor(body.limit) : 10;
    const windowMs =
      typeof body.windowMs === "number"
        ? Math.floor(body.windowMs)
        : typeof body.windowSeconds === "number"
          ? Math.floor(body.windowSeconds * 1000)
          : 60_000;
    const cost = typeof body.cost === "number" ? Math.floor(body.cost) : 1;

    if (key.length > 256 || ![limit,windowMs,cost].every(Number.isSafeInteger) ||
        limit < 1 || limit > 1000 || windowMs < 1 || windowMs > 86400000 || cost < 1 || cost > limit) {
      writeJson(res, 400, {
        ok: false,
        error: "Use 1–1000 units, cost within the limit and a window of up to one day"
      });
      return;
    }

    const now = Date.now();
    const cutoff = now - windowMs;

    if (!this.rateLimitWindows.has(key) && this.rateLimitWindows.size >= MAX_RATE_LIMIT_KEYS) {
      for (const [existingKey, bucket] of this.rateLimitWindows) {
        if (bucket.expires <= now) this.rateLimitWindows.delete(existingKey);
      }
      if (this.rateLimitWindows.size >= MAX_RATE_LIMIT_KEYS) {
        writeJson(res, 200, {ok:true, allowed:false, remaining:0, limit, windowMs, retryAfterMs:1000});
        return;
      }
    }

    const existing = this.rateLimitWindows.get(key)?.timestamps ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length + cost <= limit) {
      for (let i = 0; i < cost; i++) {
        active.push(now);
      }
      this.rateLimitWindows.set(key, {timestamps:active, expires:active[active.length-1]+windowMs});
      writeJson(res, 200, {
        ok: true,
        allowed: true,
        remaining: limit - active.length,
        limit,
        windowMs,
        retryAfterMs: 0
      });
      return;
    }

    this.rateLimitWindows.set(key, {timestamps:active, expires:active[active.length-1]+windowMs});
    const oldestActive = active[active.length + cost - limit - 1] ?? now;
    const retryAfterMs = Math.max(1, oldestActive + windowMs - now);
    writeJson(res, 200, {
      ok: true,
      allowed: false,
      remaining: 0,
      limit,
      windowMs,
      retryAfterMs
    });
  }

  private async handleMailSend(
    body: Record<string, unknown>,
    res: http.ServerResponse
  ): Promise<void> {
    const to = body.to;
    const subject = body.subject;
    const text = typeof body.text === "string" ? body.text : undefined;
    const html = typeof body.html === "string" ? body.html : undefined;
    const from = typeof body.from === "string" ? body.from : undefined;
    const replyTo = typeof body.replyTo === "string" ? body.replyTo : undefined;

    if (
      (typeof to !== "string" && !Array.isArray(to)) ||
      typeof subject !== "string" ||
      (text === undefined && html === undefined)
    ) {
      writeJson(res, 400, {
        ok: false,
        error: "to, subject, and text or html are required"
      });
      return;
    }

    let result;
    try {
      result = await this.mailService.sendMail({
        to: to as string | string[],
        subject,
        text,
        html,
        from,
        replyTo
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      writeJson(res, 400, { ok: false, error: message });
      return;
    }

    if (!result.ok) {
      writeJson(res, 502, {
        ok: false,
        id: result.id,
        status: result.status,
        error: result.errorMessage ?? "Mail delivery failed"
      });
      return;
    }

    writeJson(res, 200, {
      ok: true,
      id: result.id,
      status: result.status
    });
  }

  private handleHasSecret(body: Record<string, unknown>, res: http.ServerResponse): void {
    const name = typeof body.name === "string" ? body.name.trim().toUpperCase() : "";
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name)) {
      writeJson(res, 400, { ok: false, error: "Invalid app secret name" });
      return;
    }
    const configured = Boolean(this.hasAppSecret?.(name));
    writeJson(res, 200, { ok: true, configured });
  }

  private async handleHttpFetch(
    body: Record<string, unknown>,
    res: http.ServerResponse
  ): Promise<void> {
    if (typeof body.url !== "string" || body.url.trim().length === 0) {
      writeJson(res, 400, { ok: false, error: "url must be a non-empty string" });
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(body.url.trim());
    } catch {
      writeJson(res, 400, { ok: false, error: "Invalid URL" });
      return;
    }

    const rawHeaders: Record<string, string> | undefined =
      body.headers && typeof body.headers === "object" && !Array.isArray(body.headers)
        ? Object.fromEntries(
            Object.entries(body.headers as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string"
            )
          )
        : undefined;

    const SECRET_RE = /\{\{SECRET:([A-Z][A-Z0-9_]{1,63})\}\}/g;
    const injectedValues: string[] = [];
    const resolveTemplate = (text: string): { ok: true; text: string } | { ok: false; error: string } => {
      if (!text.includes("{{SECRET:")) return { ok: true, text };
      let out = "";
      let lastIdx = 0;
      SECRET_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = SECRET_RE.exec(text)) !== null) {
        out += text.slice(lastIdx, match.index);
        if (parsedUrl.protocol !== "https:" && !["127.0.0.1","[::1]"].includes(parsedUrl.hostname))
          return {ok:false,error:"Use HTTPS for requests with secrets"};
        const secretName = match[1];
        if (!this.resolveAppSecret) {
          return { ok: false, error: `App secret '${secretName}' is not configured` };
        }
        const resolved = this.resolveAppSecret(secretName, parsedUrl);
        if (!resolved.ok) {
          return { ok: false, error: resolved.error };
        }
        injectedValues.push(resolved.value);
        out += resolved.value;
        lastIdx = match.index + match[0].length;
      }
      out += text.slice(lastIdx);
      return { ok: true, text: out };
    };

    // Resolve {{SECRET:NAME}} in URL query/path (never hostname) and request headers.
    if (parsedUrl.hostname.includes("{{SECRET:")) {
      writeJson(res, 403, { ok: false, error: "Secrets cannot be injected into hostnames" });
      return;
    }
    const urlRes = resolveTemplate(body.url.trim());
    if (!urlRes.ok) {
      writeJson(res, 403, { ok: false, code: "SECRET_HOST_DENIED", error: urlRes.error });
      return;
    }

    if (new URL(urlRes.text).origin !== parsedUrl.origin) {
      writeJson(res, 403, {ok:false, error:"Secret expansion changed the request origin"});
      return;
    }
    if ((typeof body.maxBytes === "number" && body.maxBytes > 4 * 1024 * 1024) ||
        (typeof body.timeoutMs === "number" && body.timeoutMs > 60_000)) {
      writeJson(res, 400, {ok:false, error:"Maximum bridge fetch is 4 MiB and 60 seconds"});
      return;
    }
    let finalHeaders: Record<string, string> | undefined;
    if (rawHeaders) {
      finalHeaders = {};
      for (const [k, v] of Object.entries(rawHeaders)) {
        const hdrRes = resolveTemplate(v);
        if (!hdrRes.ok) {
          writeJson(res, 403, { ok: false, code: "SECRET_HOST_DENIED", error: hdrRes.error });
          return;
        }
        finalHeaders[k] = hdrRes.text;
      }
    }

    const allowedInternalHosts = this.getAllowedInternalHosts
      ? await this.getAllowedInternalHosts()
      : this.staticAllowedInternalHosts;

    const scrub = (msg: string): string => {
      let clean = msg;
      for (const val of injectedValues) {
        if (val) clean = clean.replaceAll(val, "[REDACTED_SECRET]");
      }
      return clean;
    };

    try {
      const response = await ssrfSafeFetch(
        urlRes.text,
        {
          method: typeof body.method === "string" ? body.method : undefined,
          headers: finalHeaders,
          body: typeof body.body === "string" ? body.body : undefined,
          timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined,
          // Never follow redirects when a secret was injected to prevent redirect-based secret theft.
          redirect: injectedValues.length > 0 || body.followRedirects === false ? "error" : undefined,
          maxBytes: typeof body.maxBytes === "number" ? body.maxBytes : undefined
        },
        allowedInternalHosts
      );

      writeJson(res, 200, {
        ok: true,
        status: response.status,
        headers: response.headers,
        body: response.body
      });
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        writeJson(res, 403, { ok: false, code: err.code, error: scrub(err.message) });
        return;
      }
      const message = scrub(err instanceof Error ? err.message : String(err));
      writeJson(res, 502, { ok: false, error: message });
    }
  }

  private async handleCronRegister(
    body: Record<string, unknown>,
    res: http.ServerResponse
  ): Promise<void> {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const schedule = typeof body.schedule === "string" ? body.schedule.trim() : "";
    const cronPath = typeof body.path === "string" ? body.path.trim() : "";
    const method =
      typeof body.method === "string" && body.method.trim().length > 0
        ? body.method.trim().toUpperCase()
        : "POST";

    if (!name) {
      writeJson(res, 400, { ok: false, error: "cron job name must be a non-empty string" });
      return;
    }
    if (!isValidCronSchedule(schedule)) {
      writeJson(res, 400, { ok: false, error: `Invalid cron schedule: ${schedule}` });
      return;
    }
    if (!/^\/_cron\/[\w-]+(?:\/[\w-]+)*$/.test(cronPath) || cronPath.length>256 || name.length>100 || method!=="POST") {
      writeJson(res,400,{ok:false,error:"Use POST and a local path under /_cron/"});
      return;
    }
    if (!this.cronJobs.has(name) && this.cronJobs.size>=100) {
      writeJson(res,400,{ok:false,error:"Remove a job before registering more than 100"});
      return;
    }

    const job: CronJobRecord = {
      name,
      schedule,
      path: cronPath,
      method,
      registeredAt: new Date().toISOString()
    };

    const previous = this.cronJobs.get(name);
    this.cronJobs.set(name,job);
    try { await this.onCronRegister?.(job); }
    catch(error) {
      if (this.cronJobs.get(name)===job) {
        if (previous) this.cronJobs.set(name,previous);
        else this.cronJobs.delete(name);
      }
      throw error;
    }

    writeJson(res, 200, { ok: true, job });
  }

  private async handleCronUnregister(
    body: Record<string, unknown>,
    res: http.ServerResponse
  ): Promise<void> {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      writeJson(res, 400, { ok: false, error: "cron job name must be a non-empty string" });
      return;
    }
    await this.onCronUnregister?.(name);
    const deleted = this.cronJobs.delete(name);
    writeJson(res, 200, { ok: true, deleted });
  }
}
