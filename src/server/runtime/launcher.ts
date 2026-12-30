import { detached, killGroup, stopTerminal } from "./child-group.js";
import { terminalJobsRunning } from "./terminal-activity.js";
import net from "node:net";
import { existsSync, mkdirSync } from "node:fs";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runAcpSession, type AcpActivity, type AcpRunResult } from "../agents/acp-adapter.js";

const PTY_BRIDGE_PATH = resolve(fileURLToPath(new URL("../../../scripts/pty-bridge.py", import.meta.url)));
const PYTHON3_BIN = existsSync("/usr/bin/python3") ? "/usr/bin/python3" : "python3";

export interface RuntimeServiceSpec {
  id: "openresty-test" | "openresty-preview" | "openresty-live" | "openresty-next";
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface RuntimeOneShotSpec {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
}

export interface RuntimeAcpSpec {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  prompt: string;
  images?: string[];
  referenceImages?: string[];
  idleMs?: number;
  onActivity?: (event:AcpActivity) => void;
  timeoutMs?: number;
}

export interface RuntimeTerminalSpec {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols?: number;
  rows?: number;
}

export interface TerminalSessionHandlers {
  onData: (chunk: string) => void;
  onExit: (exitCode: number) => void;
  onError?: (err: Error) => void;
}

export interface TerminalHandle {
  review?(): Promise<Buffer>;
  baseline?: Map<string, Buffer>;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

export interface RuntimeOneShotResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface RuntimeBackend {
  readonly kind: "native-isolated" | "local-direct";
  ping(): Promise<boolean>;
  terminalBusy(): Promise<boolean>;
  prepareWorkspace?(): Promise<void>;
  startService(spec: RuntimeServiceSpec): Promise<{ pid: number }>;
  stopService(id: RuntimeServiceSpec["id"]): Promise<void>;
  signalService(id: RuntimeServiceSpec["id"], signal: "HUP" | "TERM" | "QUIT"): Promise<void>;
  getServiceStatus(id: RuntimeServiceSpec["id"]): Promise<{ running: boolean; pid: number | null }>;
  runShortTask(
    spec: RuntimeOneShotSpec,
    onOutput?: (chunk: string) => void
  ): Promise<RuntimeOneShotResult>;
  runAcpTask(spec: RuntimeAcpSpec): Promise<AcpRunResult>;
  openTerminal(spec: RuntimeTerminalSpec, handlers: TerminalSessionHandlers): Promise<TerminalHandle>;
  shutdown(): Promise<void>;
}

interface LauncherRpcResponse {
  ok: boolean;
  pong?: boolean;
  busy?: boolean;
  pid?: number | null;
  running?: boolean;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
  assistantText?: string;
  rawLog?: string;
  failedWrites?: string[];
  error?: string;
}

export class SocketLauncherBackend implements RuntimeBackend {
  readonly kind = "native-isolated" as const;

  constructor(private readonly socketPath: string) {}

  private request(payload: Record<string, unknown>, timeoutMs = 180_000, onActivity?: (event:AcpActivity)=>void): Promise<LauncherRpcResponse> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ path: this.socketPath });
      let buffer = "";
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`Launcher RPC timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      sock.on("connect", () => {
        sock.write(JSON.stringify(payload) + "\n");
      });
      sock.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        for (;;) {
          const nl = buffer.indexOf("\n");
          if (nl === -1) break;
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl+1);
          try {
            const parsed = JSON.parse(line) as LauncherRpcResponse & {activity?:AcpActivity};
            if (parsed.activity && onActivity) {
              timer.refresh();
              onActivity(parsed.activity);
              continue;
            }
            clearTimeout(timer);
            sock.end();
            if (!parsed.ok) {
              reject(new Error(parsed.error || "Launcher RPC error"));
            } else {
              resolve(parsed);
            }
          } catch (err) {
            clearTimeout(timer);
            sock.destroy();
            reject(err);
          }
          return;
        }
      });
      sock.on("close", () => {
        clearTimeout(timer);
        reject(new Error("Launcher RPC closed before responding"));
      });
      sock.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  async prepareWorkspace(): Promise<void> {
    await this.request({ op: "prepare_workspace" }, 20_000);
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.request({ op: "ping" }, 3000);
      return res.pong === true;
    } catch {
      return false;
    }
  }

  async startService(spec: RuntimeServiceSpec): Promise<{ pid: number }> {
    const res = await this.request({ op: "start_service", spec }, 15_000);
    return { pid: res.pid ?? 0 };
  }

  async stopService(id: RuntimeServiceSpec["id"]): Promise<void> {
    await this.request({ op: "stop_service", id }, 10_000);
  }

  async signalService(id: RuntimeServiceSpec["id"], signal: "HUP" | "TERM" | "QUIT"): Promise<void> {
    await this.request({ op: "signal_service", id, signal }, 10_000);
  }

  async getServiceStatus(id: RuntimeServiceSpec["id"]): Promise<{ running: boolean; pid: number | null }> {
    const res = await this.request({ op: "status", id }, 5_000);
    return { running: Boolean(res.running), pid: res.pid ?? null };
  }

  async runShortTask(
    spec: RuntimeOneShotSpec,
    onOutput?: (chunk: string) => void
  ): Promise<RuntimeOneShotResult> {
    const res = await this.request({ op: "run_task", spec }, (spec.timeoutMs ?? 120_000) + 10_000);
    const out = res.stdout ?? "";
    const err = res.stderr ?? "";
    if (onOutput) {
      if (out) onOutput(out);
      if (err) onOutput(err);
    }
    return {
      exitCode: res.exitCode ?? 1,
      stdout: out,
      stderr: err,
      timedOut: Boolean(res.timedOut)
    };
  }

  async runAcpTask(spec: RuntimeAcpSpec): Promise<AcpRunResult> {
    const res = await this.request({ op: "run_acp", spec }, (spec.idleMs ?? spec.timeoutMs ?? 120_000) + 10_000, spec.idleMs ? spec.onActivity ?? (()=>{}) : undefined);
    return {
      exitCode: res.exitCode ?? 1,
      assistantText: res.assistantText ?? "",
      rawLog: res.rawLog ?? "",
      ...(res.failedWrites?.length ? {failedWrites: res.failedWrites} : {})
    };
  }

  async terminalBusy() {
    return (await this.request({ op: "terminal_busy" }, 5000)).busy !== false;
  }

  async openTerminal(spec: RuntimeTerminalSpec, handlers: TerminalSessionHandlers): Promise<TerminalHandle> {
    return await new Promise<TerminalHandle>((resolvePromise, rejectPromise) => {
      const sock = net.createConnection({ path: this.socketPath });
      let buffer = "";
      let opened = false;
      let closed = false;

      const handle: TerminalHandle = {
        write(data: string) {
          if (closed || sock.destroyed) return;
          sock.write(JSON.stringify({ type: "input", b64: Buffer.from(data, "utf8").toString("base64") }) + "\n");
        },
        resize(cols: number, rows: number) {
          if (closed || sock.destroyed) return;
          sock.write(JSON.stringify({ type: "resize", cols, rows }) + "\n");
        },
        close() {
          if (closed) return;
          closed = true;
          if (!sock.destroyed) {
            try {
              sock.write(JSON.stringify({ type: "stop" }) + "\n");
            } catch {
              // ignore
            }
            sock.end();
          }
        }
      };

      sock.on("connect", () => {
        sock.write(JSON.stringify({ op: "open_terminal", spec }) + "\n");
      });

      sock.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        while (true) {
          const nl = buffer.indexOf("\n");
          if (nl === -1) break;
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line) as {
              ok?: boolean;
              type?: string;
              b64?: string;
              exitCode?: number;
              error?: string;
            };
            if (!opened) {
              if (msg.ok === false) {
                closed = true;
                sock.destroy();
                rejectPromise(new Error(msg.error || "Failed to open terminal"));
                return;
              }
              if (msg.ok === true && msg.type === "ready") {
                opened = true;
                resolvePromise(handle);
                continue;
              }
            }
            if (msg.type === "data" && typeof msg.b64 === "string") {
              handlers.onData(Buffer.from(msg.b64, "base64").toString("utf8"));
            } else if (msg.type === "exit") {
              closed = true;
              handlers.onExit(typeof msg.exitCode === "number" ? msg.exitCode : 0);
              sock.end();
            }
          } catch {
            // ignore malformed frame
          }
        }
      });

      sock.on("error", (err) => {
        if (!opened) {
          rejectPromise(err);
        } else if (!closed) {
          handlers.onError?.(err);
        }
      });

      sock.on("close", () => {
        if (!opened) {
          rejectPromise(new Error("Launcher closed terminal socket before ready"));
        } else if (!closed) {
          closed = true;
          handlers.onExit(0);
        }
      });
    });
  }

  async shutdown(): Promise<void> {
    await this.stopService("openresty-test").catch(() => undefined);
    await this.stopService("openresty-preview").catch(() => undefined);
    await this.stopService("openresty-next").catch(() => undefined);
    await this.stopService("openresty-live").catch(() => undefined);
  }
}

export class LocalDirectRuntimeBackend implements RuntimeBackend {
  constructor(private readonly agentHome: string) {
    mkdirSync(agentHome, { recursive: true, mode: 0o700 });
  }

  readonly kind = "local-direct" as const;
  private readonly services = new Map<string, ChildProcessWithoutNullStreams>();

  async ping(): Promise<boolean> {
    return true;
  }

  async startService(spec: RuntimeServiceSpec): Promise<{ pid: number }> {
    await this.stopService(spec.id);
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, LUA_PATH: process.env.LUA_PATH, LUA_CPATH: process.env.LUA_CPATH, ...spec.env },
      detached, stdio: ["pipe", "pipe", "pipe"]
    });
    child.stdout.on("data", () => undefined);
    child.stderr.on("data", () => undefined);
    return await new Promise<{ pid: number }>((resolve, reject) => {
      let settled = false;
      child.on("error", (err) => {
        if (this.services.get(spec.id) === child) {
          this.services.delete(spec.id);
        }
        if (!settled) {
          settled = true;
          reject(new Error(`Failed to spawn ${spec.id} (${spec.command}): ${err.message}`));
        }
      });
      child.once("spawn", () => {
        if (!child.pid) {
          if (!settled) {
            settled = true;
            reject(new Error(`Failed to spawn ${spec.id} (${spec.command})`));
          }
          return;
        }
        this.services.set(spec.id, child);
        child.once("exit", () => {
          if (this.services.get(spec.id) === child) {
            this.services.delete(spec.id);
          }
        });
        if (!settled) {
          settled = true;
          resolve({ pid: child.pid });
        }
      });
    });
  }

  async stopService(id: RuntimeServiceSpec["id"]): Promise<void> {
    const existing = this.services.get(id);
    if (!existing) return;
    this.services.delete(id);
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        killGroup(existing);
        resolve();
      }, 3000);
      existing.once("exit", () => {
        clearTimeout(timeout);
        resolve();
      });
      existing.kill("SIGTERM");
    });
  }

  async signalService(id: RuntimeServiceSpec["id"], signal: "HUP" | "TERM" | "QUIT"): Promise<void> {
    const existing = this.services.get(id);
    if (!existing || existing.exitCode !== null || existing.signalCode !== null) return;
    existing.kill(`SIG${signal}`);
  }

  async getServiceStatus(id: RuntimeServiceSpec["id"]): Promise<{ running: boolean; pid: number | null }> {
    const existing = this.services.get(id);
    return {
      running: Boolean(existing && existing.exitCode === null && existing.signalCode === null),
      pid: existing?.pid ?? null
    };
  }

  async runShortTask(
    spec: RuntimeOneShotSpec,
    onOutput?: (chunk: string) => void
  ): Promise<RuntimeOneShotResult> {
    return new Promise((resolve) => {
      const timeoutMs = spec.timeoutMs ?? 120_000;
      const child = spawn(spec.command, spec.args, {
        cwd: spec.cwd,
        env: {
          HOME: spec.env.HOME || this.agentHome,
          TMPDIR: "/tmp",
          ...spec.env,
          PATH: dirname(process.execPath) + ":" + (spec.env.PATH || "/usr/local/bin:/usr/bin:/bin")
        },
        detached, stdio: ["pipe", "pipe", "pipe"]
      });

      let stdout = "";
      let stderr = "";
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        killGroup(child);
      }, timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stdout += text;
        onOutput?.(text);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stderr += text;
        onOutput?.(text);
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve({ exitCode: 127, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? 1, stdout, stderr, timedOut });
      });

      if (spec.stdin !== undefined) {
        // A CLI may reject its flags and close stdin before all images arrive.
        child.stdin.on("error", () => killGroup(child));
        child.stdin.write(spec.stdin);
      }
      child.stdin.end();
    });
  }

  async runAcpTask(spec: RuntimeAcpSpec): Promise<AcpRunResult> {
    return await runAcpSession({
      command: spec.command,
      args: spec.args,
      cwd: spec.cwd,
      env: { HOME: this.agentHome, ...spec.env },
      prompt: spec.prompt,
      images: spec.images,
      referenceImages: spec.referenceImages,
      idleMs: spec.idleMs,
      onActivity: spec.onActivity,
      timeoutMs: spec.timeoutMs
    });
  }

  private readonly terminals = new Set<ChildProcessWithoutNullStreams>();

  async terminalBusy() { return terminalJobsRunning(this.terminals); }

  async openTerminal(spec: RuntimeTerminalSpec, handlers: TerminalSessionHandlers): Promise<TerminalHandle> {
    const cols = Math.min(240, Math.max(40, Number(spec.cols) || 100));
    const rows = Math.min(80, Math.max(12, Number(spec.rows) || 28));
    const pyArgs = ["-u", PTY_BRIDGE_PATH, String(cols), String(rows), spec.command, ...(spec.args ?? [])];
    const child = spawn(PYTHON3_BIN, pyArgs, {
      cwd: spec.cwd,
      env: {
        HOME: spec.env.HOME || this.agentHome,
        TMPDIR: "/tmp",
        TERM: "xterm-256color",
        SSH_TTY: "/dev/pts/0",
        ...spec.env,
        PATH: (spec.env.PATH || process.env.PATH || "/usr/local/bin:/usr/bin:/bin") + ":" + dirname(process.execPath)
      },
      detached, stdio: ["pipe", "pipe", "pipe"]
    });
    child.stdin.on("error", () => stopTerminal(child));
    const terminals = this.terminals;
    terminals.add(child);
    let closed = false;

    return await new Promise<TerminalHandle>((resolvePromise, rejectPromise) => {
      let spawned = false;
      const handle: TerminalHandle = {
        write(data: string) {
          if (closed || child.stdin.destroyed) return;
          child.stdin.write(data);
        },
        resize(c: number, r: number) {
          if (closed || child.stdin.destroyed) return;
          const nc = Math.min(240, Math.max(40, Number(c) || 100));
          const nr = Math.min(80, Math.max(12, Number(r) || 28));
          child.stdin.write(`\x1b]9999;${nc};${nr}\x07`);
        },
        close() {
          if (closed) return;
          closed = true;
          terminals.delete(child);
          if (child.exitCode === null && !child.killed) {
            stopTerminal(child);
          }
        }
      };

      child.stdout.on("data", (chunk: Buffer) => {
        if (!closed) handlers.onData(chunk.toString("utf8"));
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (!closed) handlers.onData(chunk.toString("utf8"));
      });
      child.once("spawn", () => {
        spawned = true;
        resolvePromise(handle);
      });
      child.on("error", (err) => {
        this.terminals.delete(child);
        if (!spawned) {
          rejectPromise(err);
        } else if (!closed) {
          handlers.onError?.(err);
        }
      });
      child.on("close", (code) => {
        this.terminals.delete(child);
        if (!closed) {
          closed = true;
          handlers.onExit(code ?? 0);
        }
      });
    });
  }

  async shutdown(): Promise<void> {
    for (const term of this.terminals) {
      try {
        stopTerminal(term);
      } catch {
        // ignore
      }
    }
    this.terminals.clear();
    await Promise.all([this.stopService("openresty-test"), this.stopService("openresty-preview"), this.stopService("openresty-live"), this.stopService("openresty-next")]);
  }
}
