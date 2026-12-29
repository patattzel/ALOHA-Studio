import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import type { MailLogRecord } from "../../shared/types.js";

export interface MailLogger {
  logMail(record: MailLogRecord): void | Promise<void>;
}

export type MailLoggerInput = MailLogger | ((record: MailLogRecord) => void | Promise<void>);

export interface MailServiceConfig {
  env?: NodeJS.ProcessEnv;
  logger?: MailLoggerInput;
  smtpServer?: string;
  smtpPort?: number;
  smtpUsername?: string;
  smtpPassword?: string;
  smtpFrom?: string;
  smtpFromDisplayName?: string;
  smtpSecure?: boolean;
  tlsRejectUnauthorized?: boolean;
  smtpTimeoutMs?: number;
  imapServer?: string;
  imapPort?: number;
  imapUsername?: string;
  imapPassword?: string;
  imapSecure?: boolean;
  webhookPath?: string;
  webhookSecret?: string;
  onWebhookFailure?: (info: { from: string; subject: string; error: string }) => void | Promise<void>;
}

export interface SendMailInput {
  to: string | string[];
  subject: string;
  text?: string;
  html?: string;
  from?: string;
  replyTo?: string;
}

export interface SendMailResult {
  ok: boolean;
  id: string;
  status: "sent" | "logged_local" | "failed";
  errorMessage?: string;
}

export interface InboundMailPayload {
  from: string;
  to: string;
  subject: string;
  text?: string;
  html?: string;
  messageId?: string;
  receivedAt?: string;
  headers?: Record<string, string>;
}

export interface DispatchWebhookResult {
  ok: boolean;
  id: string;
  statusCode?: number;
  body?: string;
  errorMessage?: string;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\0]+/g, " ").trim();
}

function extractBareAddress(raw: string): string {
  const cleaned = sanitizeHeaderValue(raw);
  const angleMatch = cleaned.match(/<([^<>\s@]+@[^<>\s@]+)>/);
  const candidate = angleMatch ? angleMatch[1] : cleaned;
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(candidate) && !/^[^\s<>@]+@localhost$/.test(candidate)) {
    throw new Error(`Invalid email address: ${cleaned}`);
  }
  return candidate;
}

function normalizeRecipients(to: string | string[]): string[] {
  const rawList = Array.isArray(to) ? to : to.split(",");
  const out: string[] = [];
  for (const item of rawList) {
    const trimmed = sanitizeHeaderValue(item);
    if (!trimmed) continue;
    out.push(trimmed);
  }
  if (out.length === 0) {
    throw new Error("At least one recipient email address is required");
  }
  return out;
}

function encodeSubjectHeader(subject: string): string {
  const clean = sanitizeHeaderValue(subject);
  if (/^[\x20-\x7e]*$/.test(clean)) {
    return clean;
  }
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function makeBodyPreview(text?: string, html?: string): string {
  const source = text?.trim()
    ? text.trim()
    : (html ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return source.slice(0, 240);
}

function dotStuffSmtpBody(rawMessage: string): string {
  const crlf = rawMessage.replace(/\r?\n/g, "\r\n");
  return crlf.replace(/(^|\r\n)\./g, "$1..");
}

function buildMimeMessage(params: {
  fromHeader: string;
  toHeaders: string[];
  subject: string;
  replyTo?: string;
  text?: string;
  html?: string;
  messageId: string;
}): string {
  const lines: string[] = [
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${params.messageId}`,
    `From: ${sanitizeHeaderValue(params.fromHeader)}`,
    `To: ${params.toHeaders.map(sanitizeHeaderValue).join(", ")}`,
    `Subject: ${encodeSubjectHeader(params.subject)}`,
    "MIME-Version: 1.0"
  ];

  if (params.replyTo) {
    lines.push(`Reply-To: ${sanitizeHeaderValue(params.replyTo)}`);
  }

  const textBody = params.text ?? "";
  const htmlBody = params.html ?? "";

  if (params.text !== undefined && params.html !== undefined) {
    const boundary = `aloha_${crypto.randomBytes(12).toString("hex")}`;
    lines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    lines.push("");
    lines.push(`--${boundary}`);
    lines.push("Content-Type: text/plain; charset=utf-8");
    lines.push("Content-Transfer-Encoding: 8bit");
    lines.push("");
    lines.push(textBody);
    lines.push(`--${boundary}`);
    lines.push("Content-Type: text/html; charset=utf-8");
    lines.push("Content-Transfer-Encoding: 8bit");
    lines.push("");
    lines.push(htmlBody);
    lines.push(`--${boundary}--`);
  } else if (params.html !== undefined) {
    lines.push("Content-Type: text/html; charset=utf-8");
    lines.push("Content-Transfer-Encoding: 8bit");
    lines.push("");
    lines.push(htmlBody);
  } else {
    lines.push("Content-Type: text/plain; charset=utf-8");
    lines.push("Content-Transfer-Encoding: 8bit");
    lines.push("");
    lines.push(textBody);
  }

  return lines.join("\r\n");
}

class SmtpSocketSession {
  private socket: net.Socket | tls.TLSSocket;
  private buffer = "";
  private readonly lineWaiters: Array<{
    resolve: (res: { code: number; lines: string[] }) => void;
    reject: (err: Error) => void;
  }> = [];
  private closed = false;
  private fatalError: Error | null = null;
  private pendingLines: string[] = [];
  private greeting?: {code:number; lines:string[]};
  private receivedGreeting = false;

  constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    this.attachListeners(socket);
  }

  private attachListeners(sock: net.Socket | tls.TLSSocket): void {
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => {
      this.buffer += chunk;
      if (this.buffer.length > 128 * 1024) return void sock.destroy(Error("SMTP response too large"));
      this.processBuffer();
    });
    sock.on("error", (err: Error) => {
      this.failAll(err);
    });
    sock.on("close", () => {
      this.closed = true;
      this.failAll(new Error("SMTP connection closed unexpectedly"));
    });
  }

  private detachListeners(sock: net.Socket | tls.TLSSocket): void {
    sock.removeAllListeners("data");
    sock.removeAllListeners("error");
    sock.removeAllListeners("close");
  }

  private failAll(err: Error): void {
    if (!this.fatalError) {
      this.fatalError = err;
    }
    while (this.lineWaiters.length > 0) {
      const waiter = this.lineWaiters.shift();
      waiter?.reject(err);
    }
  }

  private processBuffer(): void {
    while (true) {
      const idx = this.buffer.indexOf("\n");
      if (idx === -1) break;
      const line = this.buffer.slice(0, idx).replace(/\r$/, "");
      this.buffer = this.buffer.slice(idx + 1);
      this.pendingLines.push(line);

      if (this.pendingLines.length > 100 || line.length > 8192)
        return void this.socket.destroy(Error("SMTP response too large"));
      const match = line.match(/^(\d{3})(?: |$)/);
      if (!match) continue;
      const response = {code:Number(match[1]), lines:this.pendingLines};
      this.pendingLines = [];
      const waiter = this.lineWaiters.shift();
      if (waiter) waiter.resolve(response);
      else if (!this.receivedGreeting) this.greeting = response;
      else return void this.socket.destroy(Error("Unexpected SMTP response"));
      this.receivedGreeting = true;
    }
  }

  public readResponse(): Promise<{ code: number; lines: string[] }> {
    if (this.fatalError) {
      return Promise.reject(this.fatalError);
    }
    if (this.greeting) {
      const reply = this.greeting;
      this.greeting = undefined;
      return Promise.resolve(reply);
    }
    if (this.closed) {
      return Promise.reject(new Error("SMTP socket already closed"));
    }
    return new Promise((resolve, reject) => {
      this.lineWaiters.push({ resolve, reject });
    });
  }

  public async command(
    line: string,
    expectedCodes: number[]
  ): Promise<{ code: number; lines: string[] }> {
    const respPromise = this.readResponse();
    this.socket.write(`${line}\r\n`);
    const resp = await respPromise;
    if (!expectedCodes.includes(resp.code)) {
      // AUTH LOGIN credentials are sent as bare lines. Never log request or server text.
      throw new Error("SMTP command failed (" + resp.code + ")");
    }
    return resp;
  }

  public async sendRawData(dataWithTerminator: string): Promise<{ code: number; lines: string[] }> {
    const respPromise = this.readResponse();
    this.socket.write(dataWithTerminator);
    const resp = await respPromise;
    if (resp.code !== 250) {
      throw new Error("SMTP DATA failed (" + resp.code + ")");
    }
    return resp;
  }

  public async upgradeToTls(host: string, rejectUnauthorized: boolean): Promise<void> {
    const oldSocket = this.socket;
    this.detachListeners(oldSocket);
    this.buffer = "";
    this.pendingLines = [];

    const tlsSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const upgraded = tls.connect(
        {
          socket: oldSocket,
          servername: net.isIP(host) === 0 ? host : undefined,
          rejectUnauthorized
        },
        () => resolve(upgraded)
      );
      upgraded.once("error", reject);
    });

    this.socket = tlsSocket;
    this.attachListeners(tlsSocket);
  }

  public close(): void {
    this.closed = true;
    try {
      this.socket.end();
      this.socket.destroy();
    } catch {
      // Ignore cleanup errors
    }
  }
}

class ImapSocketSession {
  private readonly socket: net.Socket | tls.TLSSocket;
  private rawBuffer = Buffer.alloc(0);
  private readonly waiters: Array<{
    resolve: (chunk: Buffer | string) => void;
    reject: (err: Error) => void;
  }> = [];
  private fatalError: Error | null = null;
  private tagCounter = 1;

  constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (this.rawBuffer.length + buf.length > 16 * 1024 * 1024)
        return void socket.destroy(Error("IMAP response too large"));
      this.rawBuffer = Buffer.concat([this.rawBuffer, buf]);
      this.flushWaiters();
    });
    socket.on("error", (err: Error) => {
      this.fatalError = err;
      this.flushErrors(err);
    });
    socket.on("close", () => {
      const err = new Error("IMAP connection closed");
      if (!this.fatalError) this.fatalError = err;
      this.flushErrors(err);
    });
  }

  private flushErrors(err: Error): void {
    while (this.waiters.length > 0) {
      this.waiters.shift()?.reject(err);
    }
  }

  private flushWaiters(): void {
    if (this.waiters.length > 0) {
      const w = this.waiters.shift();
      w?.resolve(this.rawBuffer);
    }
  }

  private waitForMoreData(): Promise<void> {
    if (this.fatalError) return Promise.reject(this.fatalError);
    return new Promise((resolve, reject) => {
      this.waiters.push({
        resolve: () => resolve(),
        reject
      });
    });
  }

  public async readLine(): Promise<string> {
    while (true) {
      const nlIdx = this.rawBuffer.indexOf("\n");
      if (nlIdx !== -1) {
        const line = this.rawBuffer.subarray(0, nlIdx).toString("utf8").replace(/\r$/, "");
        this.rawBuffer = this.rawBuffer.subarray(nlIdx + 1);
        return line;
      }
      await this.waitForMoreData();
    }
  }

  private async readExactBytes(count: number): Promise<string> {
    while (this.rawBuffer.length < count) {
      await this.waitForMoreData();
    }
    const str = this.rawBuffer.subarray(0, count).toString("utf8");
    this.rawBuffer = this.rawBuffer.subarray(count);
    return str;
  }

  public async readGreeting(): Promise<string> {
    const line = await this.readLine();
    if (!line.startsWith("* OK")) {
      throw new Error(`Unexpected IMAP greeting: ${line}`);
    }
    return line;
  }

  public async command(cmd: string): Promise<{ lines: string[]; literals: Map<string,string> }> {
    const tag = `A${String(this.tagCounter++).padStart(4, "0")}`;
    this.socket.write(`${tag} ${cmd}\r\n`);

    const lines: string[] = [];
    const literals = new Map<string,string>();
    let size = 0;

    while (true) {
      const line = await this.readLine();
      size += line.length;
      if (lines.length >= 10000 || size > 16*1024*1024) throw Error("IMAP response too large");
      lines.push(line);

      const litMatch = line.match(/\{(\d+)\}$/);
      if (litMatch) {
        const litLen = Number.parseInt(litMatch[1], 10);
        size += litLen;
        if (size > 16*1024*1024) throw Error("IMAP message too large");
        const litData = await this.readExactBytes(litLen);
        const field = line.match(/BODY\[(HEADER(?:\.FIELDS)?|TEXT)[^\]]*\]\s+\{\d+\}$/i)?.[1];
        if (field) literals.set(field.toUpperCase().split(".")[0],litData);
        continue;
      }

      if (line.startsWith(`${tag} `)) {
        if (!line.startsWith(`${tag} OK`)) {
          throw new Error("IMAP command failed");
        }
        return { lines, literals };
      }
    }
  }

  public close(): void {
    try {
      this.socket.end();
      this.socket.destroy();
    } catch {
      // Ignore cleanup errors
    }
  }
}

function quoteImapString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function parseRfc822Headers(rawHeaders: string): Record<string, string> {
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, " ");
  const out: Record<string, string> = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    out[key] = val;
  }
  return out;
}

export class MailService {
  private readonly env: NodeJS.ProcessEnv;
  private readonly logger?: MailLoggerInput;
  private readonly smtpServer?: string;
  private readonly smtpPort: number;
  private readonly smtpUsername?: string;
  private readonly smtpPassword?: string;
  private readonly smtpFrom?: string;
  private readonly smtpFromDisplayName?: string;
  private readonly smtpSecure?: boolean;
  private readonly tlsRejectUnauthorized: boolean;
  private readonly smtpTimeoutMs: number;

  private readonly imapServer?: string;
  private readonly imapPort: number;
  private readonly imapUsername?: string;
  private readonly imapPassword?: string;
  private readonly imapSecure?: boolean;
  private readonly webhookPath: string;
  private readonly webhookSecret?: string;

  private readonly onWebhookFailure?: (info: { from: string; subject: string; error: string }) => void | Promise<void>;

  private imapTimer: NodeJS.Timeout | null = null;
  private imapPollingInFlight = false;

  constructor(config: MailServiceConfig = {}) {
    this.env = config.env ?? process.env;
    this.logger = config.logger;
    this.onWebhookFailure = config.onWebhookFailure;

    this.smtpServer = config.smtpServer ?? this.env.CLOUDRON_MAIL_SMTP_SERVER;
    const envSmtpPort = this.env.CLOUDRON_MAIL_SMTP_PORT
      ? Number.parseInt(this.env.CLOUDRON_MAIL_SMTP_PORT, 10)
      : undefined;
    this.smtpPort = config.smtpPort ?? (envSmtpPort && Number.isFinite(envSmtpPort) ? envSmtpPort : 587);
    this.smtpUsername = config.smtpUsername ?? this.env.CLOUDRON_MAIL_SMTP_USERNAME;
    this.smtpPassword = config.smtpPassword ?? this.env.CLOUDRON_MAIL_SMTP_PASSWORD;
    this.smtpFrom = config.smtpFrom ?? this.env.CLOUDRON_MAIL_FROM;
    this.smtpFromDisplayName =
      config.smtpFromDisplayName ?? this.env.CLOUDRON_MAIL_FROM_DISPLAY_NAME;
    this.smtpSecure = config.smtpSecure;
    this.tlsRejectUnauthorized =
      config.tlsRejectUnauthorized ?? this.env.CLOUDRON_MAIL_TLS_REJECT_UNAUTHORIZED !== "0";
    this.smtpTimeoutMs = config.smtpTimeoutMs ?? 15_000;

    this.imapServer = config.imapServer ?? this.env.CLOUDRON_MAIL_IMAP_SERVER;
    const envImapPort = this.env.CLOUDRON_MAIL_IMAP_PORT
      ? Number.parseInt(this.env.CLOUDRON_MAIL_IMAP_PORT, 10)
      : undefined;
    this.imapPort = config.imapPort ?? (envImapPort && Number.isFinite(envImapPort) ? envImapPort : 993);
    this.imapUsername = config.imapUsername ?? this.env.CLOUDRON_MAIL_IMAP_USERNAME;
    this.imapPassword = config.imapPassword ?? this.env.CLOUDRON_MAIL_IMAP_PASSWORD;
    this.imapSecure = config.imapSecure;

    this.webhookPath = config.webhookPath ?? "/_hooks/mail";
    this.webhookSecret = config.webhookSecret;
  }

  public isSmtpConfigured(): boolean {
    return Boolean(this.smtpServer && this.smtpServer.trim().length > 0);
  }

  public isImapConfigured(): boolean {
    return Boolean(
      this.imapServer &&
        this.imapServer.trim().length > 0 &&
        this.imapUsername &&
        this.imapPassword
    );
  }

  private async emitLog(record: MailLogRecord): Promise<void> {
    if (!this.logger) return;
    if (typeof this.logger === "function") {
      await this.logger(record);
    } else {
      await this.logger.logMail(record);
    }
  }

  public async sendMail(input: SendMailInput): Promise<SendMailResult> {
    const id = `mail_${crypto.randomBytes(8).toString("hex")}`;
    const createdAt = new Date().toISOString();
    const recipients = normalizeRecipients(input.to);
    const recipientAddrs = recipients.map(extractBareAddress);

    const rawFrom =
      input.from ??
      this.smtpFrom ??
      (this.smtpUsername && this.smtpUsername.includes("@")
        ? this.smtpUsername
        : "noreply@localhost");
    const envelopeFrom = extractBareAddress(rawFrom);
    const fromHeader =
      !input.from && this.smtpFromDisplayName && !rawFrom.includes("<")
        ? `${sanitizeHeaderValue(this.smtpFromDisplayName)} <${envelopeFrom}>`
        : sanitizeHeaderValue(rawFrom);

    const subject = sanitizeHeaderValue(input.subject);
    if (!subject) {
      throw new Error("Email subject must not be empty");
    }
    if (input.text === undefined && input.html === undefined) {
      throw new Error("Email must provide text or html content");
    }

    const bodyPreview = makeBodyPreview(input.text, input.html);

    if (!this.isSmtpConfigured()) {
      await this.emitLog({
        id,
        direction: "outbound",
        fromAddress: envelopeFrom,
        toAddress: recipientAddrs.join(", "),
        subject,
        bodyPreview,
        status: "logged_local",
        createdAt
      });
      return { ok: true, id, status: "logged_local" };
    }

    const domainPart = envelopeFrom.split("@")[1] || "localhost";
    const messageId = `<${id}@${domainPart}>`;
    const mime = buildMimeMessage({
      fromHeader,
      toHeaders: recipients,
      subject,
      replyTo: input.replyTo,
      text: input.text,
      html: input.html,
      messageId
    });
    const smtpData = `${dotStuffSmtpBody(mime)}\r\n.\r\n`;

    try {
      await this.deliverOverSmtp({
        host: this.smtpServer!,
        port: this.smtpPort,
        ehloDomain: domainPart,
        username: this.smtpUsername,
        password: this.smtpPassword,
        envelopeFrom,
        recipientAddrs,
        smtpData
      });

      await this.emitLog({
        id,
        direction: "outbound",
        fromAddress: envelopeFrom,
        toAddress: recipientAddrs.join(", "),
        subject,
        bodyPreview,
        status: "sent",
        createdAt
      });
      return { ok: true, id, status: "sent" };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      await this.emitLog({
        id,
        direction: "outbound",
        fromAddress: envelopeFrom,
        toAddress: recipientAddrs.join(", "),
        subject,
        bodyPreview,
        status: "failed",
        errorMessage,
        createdAt
      });
      return { ok: false, id, status: "failed", errorMessage };
    }
  }

  private async deliverOverSmtp(params: {
    host: string;
    port: number;
    ehloDomain: string;
    username?: string;
    password?: string;
    envelopeFrom: string;
    recipientAddrs: string[];
    smtpData: string;
  }): Promise<void> {
    const useImplicitTls = this.smtpSecure ?? params.port === 465;
    let isTls = useImplicitTls;

    const rawSocket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
      const timer = setTimeout(() => {
        sock.destroy(new Error(`SMTP connection timed out after ${this.smtpTimeoutMs} ms`));
      }, this.smtpTimeoutMs);

      const onError = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };

      const sock = useImplicitTls
        ? tls.connect(
            {
              host: params.host,
              port: params.port,
              servername: net.isIP(params.host) === 0 ? params.host : undefined,
              rejectUnauthorized: this.tlsRejectUnauthorized
            },
            () => {
              clearTimeout(timer);
              sock.off("error", onError);
              resolve(sock);
            }
          )
        : net.connect({ host: params.host, port: params.port }, () => {
            clearTimeout(timer);
            sock.off("error", onError);
            resolve(sock);
          });

      sock.once("error", onError);
    });

    const session = new SmtpSocketSession(rawSocket);
    const timeoutGuard = setTimeout(() => {
      session.close();
    }, this.smtpTimeoutMs);

    try {
      const greeting = await session.readResponse();
      if (greeting.code !== 220) {
        throw new Error(`Unexpected SMTP greeting (${greeting.code})`);
      }

      let ehloResp = await session.command(`EHLO ${params.ehloDomain}`, [250]);
      const supportsStartTls = ehloResp.lines.some((line) =>
        /\bSTARTTLS\b/i.test(line)
      );

      if (!isTls && supportsStartTls) {
        await session.command("STARTTLS", [220]);
        await session.upgradeToTls(params.host, this.tlsRejectUnauthorized);
        isTls = true;
        ehloResp = await session.command(`EHLO ${params.ehloDomain}`, [250]);
      }

      if (params.username && params.password) {
        const authLine = ehloResp.lines.find((line) => /\bAUTH\b/i.test(line)) ?? "";
        if (/\bPLAIN\b/i.test(authLine) || !/\bLOGIN\b/i.test(authLine)) {
          const b64 = Buffer.from(
            `\0${params.username}\0${params.password}`,
            "utf8"
          ).toString("base64");
          await session.command(`AUTH PLAIN ${b64}`, [235]);
        } else {
          await session.command("AUTH LOGIN", [334]);
          await session.command(Buffer.from(params.username, "utf8").toString("base64"), [334]);
          await session.command(Buffer.from(params.password, "utf8").toString("base64"), [235]);
        }
      }

      await session.command(`MAIL FROM:<${params.envelopeFrom}>`, [250]);
      for (const rcpt of params.recipientAddrs) {
        await session.command(`RCPT TO:<${rcpt}>`, [250, 251]);
      }
      await session.command("DATA", [354]);
      await session.sendRawData(params.smtpData);
      await session.command("QUIT", [221]).catch(() => {});
    } finally {
      clearTimeout(timeoutGuard);
      session.close();
    }
  }

  public async dispatchInboundWebhook(
    appSocketPath: string,
    payload: InboundMailPayload
  ): Promise<DispatchWebhookResult> {
    const id = `mail_in_${crypto.randomBytes(8).toString("hex")}`;
    const createdAt = payload.receivedAt ?? new Date().toISOString();
    const bodyJson = JSON.stringify({
      from: payload.from,
      to: payload.to,
      subject: payload.subject,
      text: payload.text ?? "",
      html: payload.html ?? "",
      messageId: payload.messageId,
      receivedAt: createdAt,
      headers: payload.headers ?? {}
    });

    const headers: Record<string, string> = {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(Buffer.byteLength(bodyJson))
    };
    if (this.webhookSecret) {
      headers["x-aloha-bridge-token"] = this.webhookSecret;
    }

    try {
      const response =
        appSocketPath.startsWith("http://") || appSocketPath.startsWith("https://")
          ? await (async () => {
              const targetUrl = new URL(this.webhookPath, appSocketPath).toString();
              const res = await fetch(targetUrl, {
                method: "POST",
                headers,
                body: bodyJson,
                redirect:"error",
                signal: AbortSignal.timeout(10_000)
              });
              const text = await res.text();
              return { statusCode: res.status, body: text };
            })()
          : await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
              const req = http.request(
                {
                  socketPath: appSocketPath,
                  path: this.webhookPath,
                  method: "POST",
                  headers,
                  timeout: 10_000
                },
                (res) => {
                  const chunks: Buffer[] = [];
                  let size = 0;
                  res.on("error", reject);
                  res.on("data", (c: Buffer | string) => {
                    size += Buffer.byteLength(c);
                    if (size > 1024 * 1024) return void res.destroy(Error("Webhook reply too large"));
                    chunks.push(typeof c === "string" ? Buffer.from(c) : c);
                  });
                  res.on("end", () => {
                    resolve({
                      statusCode: res.statusCode ?? 500,
                      body: Buffer.concat(chunks).toString("utf8")
                    });
                  });
                }
              );
              req.on("timeout", () => req.destroy(new Error("Webhook socket request timed out")));
              req.on("error", reject);
              req.end(bodyJson);
            });

      const ok = response.statusCode >= 200 && response.statusCode < 300;
      await this.emitLog({
        id,
        direction: "inbound",
        fromAddress: payload.from,
        toAddress: payload.to,
        subject: payload.subject,
        bodyPreview: makeBodyPreview(payload.text, payload.html),
        status: ok ? "hook_dispatched" : "failed",
        errorMessage: ok ? null : `App webhook returned HTTP ${response.statusCode}`,
        createdAt
      });

      if (!ok) {
        await Promise.resolve(
          this.onWebhookFailure?.({
            from: payload.from,
            subject: payload.subject,
            error: `Webhook HTTP ${response.statusCode}`
          })
        ).catch(() => undefined);
      }

      return {
        ok,
        id,
        statusCode: response.statusCode,
        body: response.body,
        ...(ok ? {} : { errorMessage: `Webhook HTTP ${response.statusCode}` })
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      await this.emitLog({
        id,
        direction: "inbound",
        fromAddress: payload.from,
        toAddress: payload.to,
        subject: payload.subject,
        bodyPreview: makeBodyPreview(payload.text, payload.html),
        status: "failed",
        errorMessage,
        createdAt
      });
      await Promise.resolve(
        this.onWebhookFailure?.({
          from: payload.from,
          subject: payload.subject,
          error: errorMessage
        })
      ).catch(() => undefined);
      return { ok: false, id, errorMessage };
    }
  }

  public async pollImapOnce(appSocketPath?: string): Promise<InboundMailPayload[]> {
    if (!this.isImapConfigured()) {
      return [];
    }

    const useTls = this.imapSecure ?? this.imapPort === 993;
    const rawSocket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
      const timer = setTimeout(() => {
        sock.destroy(new Error("IMAP connection timed out"));
      }, this.smtpTimeoutMs);
      const onError = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };

      const sock = useTls
        ? tls.connect(
            {
              host: this.imapServer!,
              port: this.imapPort,
              servername: net.isIP(this.imapServer!) === 0 ? this.imapServer : undefined,
              rejectUnauthorized: this.tlsRejectUnauthorized
            },
            () => {
              clearTimeout(timer);
              sock.off("error", onError);
              resolve(sock);
            }
          )
        : net.connect({ host: this.imapServer!, port: this.imapPort }, () => {
            clearTimeout(timer);
            sock.off("error", onError);
            resolve(sock);
          });
      sock.once("error", onError);
    });

    const imap = new ImapSocketSession(rawSocket);
    rawSocket.setTimeout(this.smtpTimeoutMs, () => rawSocket.destroy(Error("IMAP command timed out")));
    const messages: InboundMailPayload[] = [];

    try {
      await imap.readGreeting();
      await imap.command(
        `LOGIN ${quoteImapString(this.imapUsername!)} ${quoteImapString(this.imapPassword!)}`
      );
      await imap.command("SELECT INBOX");
      const searchRes = await imap.command("UID SEARCH UNSEEN");
      const searchLine = searchRes.lines.find((l) => l.startsWith("* SEARCH"));
      const seqIds = searchLine
        ? searchLine
            .slice("* SEARCH".length)
            .trim()
            .split(/\s+/)
            .filter((s) => /^\d+$/.test(s))
        : [];

      for (const seq of seqIds.slice(0, 50)) {
        const fetchRes = await imap.command(
          `UID FETCH ${seq} (BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID)] BODY.PEEK[TEXT])`
        );
        const headerRaw = fetchRes.literals.get("HEADER");
        const bodyText = fetchRes.literals.get("TEXT");
        if (headerRaw === undefined || bodyText === undefined) continue;
        const parsedHeaders = parseRfc822Headers(headerRaw);

        const msg: InboundMailPayload = {
          from: parsedHeaders.from ?? "",
          to: parsedHeaders.to ?? this.imapUsername ?? "",
          subject: parsedHeaders.subject ?? "(no subject)",
          text: bodyText,
          messageId: parsedHeaders["message-id"],
          receivedAt: new Date().toISOString(),
          headers: parsedHeaders
        };

        await this.emitLog({
          id: `imap_${crypto.randomBytes(6).toString("hex")}`,
          direction: "inbound",
          fromAddress: msg.from,
          toAddress: msg.to,
          subject: msg.subject,
          bodyPreview: makeBodyPreview(msg.text),
          status: "received",
          createdAt: msg.receivedAt!
        });

        if (appSocketPath && !(await this.dispatchInboundWebhook(appSocketPath, msg)).ok) continue;
        await imap.command(`UID STORE ${seq} +FLAGS (\\Seen)`);
        messages.push(msg);
      }

      await imap.command("LOGOUT").catch(() => {});
    } finally {
      rawSocket.setTimeout(0);
      imap.close();
    }

    return messages;
  }

  public startImapPolling(appSocketPath?: string | (() => string), intervalMs = 30_000): void {
    this.stopImapPolling();
    if (!this.isImapConfigured()) {
      return;
    }

    const tick = async () => {
      if (this.imapPollingInFlight) return;
      this.imapPollingInFlight = true;
      try {
        await this.pollImapOnce(typeof appSocketPath === "function" ? appSocketPath() : appSocketPath);
      } catch {
        // Swallow polling transient network errors; next interval retries cleanly
      } finally {
        this.imapPollingInFlight = false;
      }
    };

    this.imapTimer = setInterval(() => {
      void tick();
    }, Math.max(5_000, intervalMs));
    this.imapTimer.unref();
  }

  public stopImapPolling(): void {
    if (this.imapTimer) {
      clearInterval(this.imapTimer);
      this.imapTimer = null;
    }
  }
}
