import { terminalJobsRunning } from "./runtime/terminal-activity.js";
import net from "node:net";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { chmodSync, chownSync, mkdirSync, rmSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { detached, killGroup, stopTerminal } from "./runtime/child-group.js";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { runAcpSession } from "./agents/acp-adapter.js";
import type {
  RuntimeAcpSpec,
  RuntimeOneShotSpec,
  RuntimeServiceSpec,
  RuntimeTerminalSpec
} from "./runtime/launcher.js";

const PTY_BRIDGE_PATH = resolve(fileURLToPath(new URL("../../scripts/pty-bridge.py", import.meta.url)));

export interface LauncherDaemonOptions {
  socketPath: string;
  appUid: number;
  appGid: number;
  agentUid: number;
  agentGid: number;
  testUid?: number;
  testGid?: number;
  guidanceGid?: number;
  agentHome: string;
  cloudronGid: number;
  useSetpriv: boolean;
  allowedAppRoot: string;
  toolsRoot: string;
}

const researchScript = fileURLToPath(new URL("../../scripts/research-render.mjs", import.meta.url));
const uiScript = fileURLToPath(new URL("../../scripts/aloha-ui.mjs", import.meta.url));
const SAFE_EXACT_COMMANDS = new Set([
  uiScript,
  "openresty",
  "/usr/local/openresty/bin/openresty",
  "/usr/bin/openresty",
  "agy",
  "/usr/local/bin/agy",
  "opencode",
  "/usr/local/bin/opencode",
  "/usr/local/node-24/bin/opencode",
  "claude",
  "codex",
  "gemini",
  "lapis",
  "/usr/local/bin/lapis"
]);

const TERMINAL_EXTRA_COMMANDS = new Set(["/bin/bash", "bash"]);

const ALLOWED_APP_ENV_VARS = new Set([
  "ALOHA_DB_PATH",
  "ALOHA_BRIDGE_SOCKET",
  "ALOHA_BRIDGE_TOKEN",
  "ALOHA_CRON_TOKEN",
  "ALOHA_SESSION_SECRET",
  "ALOHA_SAFE_MODE",
  "ALOHA_SITE_NAME",
  "ALOHA_UPLOADS_DIR",
  "ALOHA_LIVE_ORIGIN",
  "ALOHA_TRUST_ROUTER_HEADERS",
  "CLOUDRON_POSTGRESQL_URL",
  "LAPIS_ENVIRONMENT",
]);
const ALLOWED_AGENT_ENV_VARS = new Set([
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_API_KEY",
  "GEMINI_API_BASE",
  "GOOGLE_GEMINI_BASE_URL",
  "GEMINI_API_KEY",
  "OLLAMA_HOST",
  "LANG",
  "LC_ALL",
  "TERM",
  "PS1",
  "NO_COLOR",
  "CI",
  "SSH_CONNECTION",
  "SSH_TTY"
]);

function isAllowedCommand(cmd: string, toolsRoot: string, allowTerminalShell = false): boolean {
  if (!cmd || cmd.includes("\0") || cmd.includes("..")) return false;
  if (SAFE_EXACT_COMMANDS.has(cmd)) return true;
  if (allowTerminalShell && TERMINAL_EXTRA_COMMANDS.has(cmd)) return true;
  const toolsBinPrefix = `${resolve(toolsRoot)}/bin/`;
  if (cmd.startsWith(toolsBinPrefix)) {
    const rest = cmd.slice(toolsBinPrefix.length);
    return rest.length > 0 && !rest.includes("/");
  }
  return false;
}

function isAllowedCwd(cwd: string, allowedAppRoot: string): boolean {
  if (!cwd) return false;
  const root = resolve(allowedAppRoot);
  const abs = resolve(cwd);
  if (abs === root) return true;
  const rel = relative(root, abs);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function lookupId(cmd: "id" | "getent", args: string[], fallback: number): number {
  try {
    const out = execFileSync(cmd, args, { encoding: "utf8" }).trim();
    if (cmd === "getent") {
      const parts = out.split(":");
      const n = Number.parseInt(parts[2] ?? "", 10);
      return Number.isFinite(n) && n > 0 ? n : fallback;
    }
    const n = Number.parseInt(out, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  } catch {
    return fallback;
  }
}

export class LauncherDaemon {
  private server: net.Server | null = null;
  private readonly connections = new Set<net.Socket>();
  private readonly services = new Map<string, ChildProcessWithoutNullStreams>();
  private readonly terminals = new Set<ChildProcessWithoutNullStreams>();

  constructor(readonly options: LauncherDaemonOptions) {}

  private assertValidSandboxIds(): void {
    if (!this.options.useSetpriv) return;
    const { appUid, agentUid, testUid, appGid, agentGid, testGid, guidanceGid, cloudronGid } = this.options;
    const users = [appUid, agentUid, testUid];
    const groups = [appGid, agentGid, testGid, guidanceGid, cloudronGid];
    if ([...groups,...users].some(id => !id || !Number.isSafeInteger(id) || id < 1 || id >= 0xffffffff) ||
        new Set(users).size !== users.length || new Set(groups).size !== groups.length) {
      throw Error("Invalid or overlapping sandbox UID/GID");
    }
  }

  private buildSpawnCommand(
    command: string,
    args: string[],
    role: "app" | "agent" | "test" | "preview" = "app"
  ): { bin: string; fullArgs: string[] } {
    this.assertValidSandboxIds();
    if (!this.options.useSetpriv) {
      return { bin: command, fullArgs: args };
    }
    if (role !== "app") {
      return {
        bin: "setpriv",
        fullArgs: [
          `--reuid=${role === "agent" ? this.options.agentUid : this.options.testUid}`,
          `--regid=${role === "test" ? this.options.testGid : this.options.agentGid}`,
          // Only agent processes may read Studio project memory. Preview shares the workspace group.
          role === "agent" ? "--groups=" + this.options.guidanceGid : "--clear-groups",
          "--no-new-privs",
          "--",
          command,
          ...args
        ]
      };
    }
    return {
      bin: "setpriv",
      fullArgs: [
        `--reuid=${this.options.appUid}`,
        `--regid=${this.options.appGid}`,
        "--clear-groups",
        "--no-new-privs",
        "--",
        command,
        ...args
      ]
    };
  }

  private sanitizeAppEnv(env: Record<string, string>, role: "app" | "agent" = "app"): NodeJS.ProcessEnv {
    const allowed: Record<string, string> = {};
    for (const [k, v] of Object.entries(env)) {
      if (typeof v === "string" && (role === "agent" ? ALLOWED_AGENT_ENV_VARS : ALLOWED_APP_ENV_VARS).has(k)) {
        allowed[k] = v;
      }
    }
    const runtimeBin = dirname(process.execPath);
    if (role === "agent") {
      const home = resolve(this.options.agentHome);
      allowed.HOME = home;
      allowed.XDG_CONFIG_HOME = `${home}/.config`;
      allowed.XDG_DATA_HOME = `${home}/.local/share`;
      allowed.XDG_CACHE_HOME = "/tmp/aloha-agent-cache";
      // Keep edition selection under Studio control for supported package CLIs.
      allowed.DISABLE_AUTOUPDATER = "1";
      allowed.OPENCODE_DISABLE_AUTOUPDATE = "1";
      allowed.NPM_CONFIG_PREFIX = `${home}/.local`;
      allowed.NPM_CONFIG_CACHE = "/tmp/aloha-agent-cache/npm";
      allowed.TERM = allowed.TERM || "xterm-256color";
      allowed.PATH = `${resolve(this.options.toolsRoot)}/bin:${home}/.local/bin:${runtimeBin}:/opt/aloha-studio/bin:/usr/local/node-24/bin:/usr/local/openresty/bin:/usr/local/bin:/usr/bin:/bin`;
    } else {
      allowed.HOME = this.options.allowedAppRoot;
      allowed.PATH = `${resolve(this.options.toolsRoot)}/bin:${runtimeBin}:/opt/aloha-studio/bin:/usr/local/node-24/bin:/usr/local/openresty/bin:/usr/local/bin:/usr/bin:/bin`;
    }
    allowed.PLAYWRIGHT_BROWSERS_PATH = "/opt/aloha-browsers";
    allowed.TMPDIR = "/tmp";
    return allowed;
  }

  private async stopService(id: string): Promise<void> {
    const child = this.services.get(id);
    if (!child) return;
    this.services.delete(id);
    await new Promise<void>((resolvePromise) => {
      const timer = setTimeout(() => {
        killGroup(child);
        resolvePromise();
      }, 3000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolvePromise();
      });
      child.kill("SIGTERM");
    });
  }

  private async startService(spec: RuntimeServiceSpec): Promise<{ pid: number }> {
    if (!isAllowedCommand(spec.command, this.options.toolsRoot) || !spec.command.includes("openresty")) {
      throw new Error(`Service command not permitted in app sandbox: ${spec.command}`);
    }
    if (!isAllowedCwd(spec.cwd, this.options.allowedAppRoot)) {
      throw new Error(`Service cwd outside allowedAppRoot: ${spec.cwd}`);
    }
    if (
      spec.args.length !== 4 ||
      spec.args[0] !== "-p" ||
      spec.args[2] !== "-c" ||
      spec.args[1].includes("..") ||
      spec.args[3].includes("..")
    ) {
      throw new Error("Invalid OpenResty service args");
    }
    await this.stopService(spec.id);
    const { bin, fullArgs } = this.buildSpawnCommand(spec.command, spec.args,
      spec.id === "openresty-test" ? "test" : spec.id === "openresty-preview" ? "preview" : "app");
    const child = spawn(bin, fullArgs, {
      cwd: spec.cwd,
      env: this.sanitizeAppEnv(spec.env),
      detached, stdio: ["pipe", "pipe", "pipe"]
    });
    child.stdout.on("data", () => undefined);
    child.stderr.on("data", () => undefined);
    return await new Promise<{ pid: number }>((resolvePromise, rejectPromise) => {
      let settled = false;
      child.on("error", (err) => {
        if (this.services.get(spec.id) === child) {
          this.services.delete(spec.id);
        }
        if (!settled) {
          settled = true;
          rejectPromise(new Error(`Failed to start ${spec.id} (${spec.command}): ${err.message}`));
        }
      });
      child.once("spawn", () => {
        if (!child.pid) {
          if (!settled) {
            settled = true;
            rejectPromise(new Error(`Failed to start ${spec.id} (${spec.command})`));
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
          resolvePromise({ pid: child.pid });
        }
      });
    });
  }

  private async runTask(spec: RuntimeOneShotSpec, signal?: AbortSignal): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
    timedOut: boolean;
  }> {
    const research = spec.command === researchScript;
    if (research ? spec.args.length > 0 : !isAllowedCommand(spec.command, this.options.toolsRoot)) {
      throw new Error(`Command not permitted in app sandbox: ${spec.command}`);
    }
    if (!isAllowedCwd(spec.cwd, this.options.allowedAppRoot)) {
      throw new Error(`Task cwd outside allowedAppRoot: ${spec.cwd}`);
    }
    const test = spec.command === uiScript;
    // Only the trusted browser runner may receive a plan. Keep it out of
    // OpenResty services, interactive terminals and agent processes.
    const env = research ? { ...this.sanitizeAppEnv({}), HOME:"/tmp/aloha-test", PATH:dirname(process.execPath) + ":/usr/bin:/bin" } :
      test ? { ...this.sanitizeAppEnv(spec.env), HOME: "/tmp/aloha-test" } : this.sanitizeAppEnv(spec.env, "agent");
    if (test && spec.env.ALOHA_REHEARSAL_POSTGRES) env.ALOHA_REHEARSAL_POSTGRES = spec.env.ALOHA_REHEARSAL_POSTGRES;
    if (test && spec.env.ALOHA_IMPORT_CHECKS !== undefined) {
      env.ALOHA_IMPORT_CHECKS = spec.env.ALOHA_IMPORT_CHECKS;
    }
    const { bin, fullArgs } = this.buildSpawnCommand(spec.command, spec.args, test || research ? "test" : "agent");
    return new Promise((resolvePromise) => {
      const timeoutMs = Math.min(300_000, Math.max(1000, spec.timeoutMs ?? 120_000));
      const child = spawn(bin, fullArgs, {
        cwd: research ? "/tmp" : spec.cwd,
        env,
        detached, stdio: ["pipe", "pipe", "pipe"]
      });
      const abort = () => killGroup(child);
      signal?.addEventListener("abort", abort, { once: true });
      child.once("close", () => signal?.removeEventListener("abort", abort));
      child.stdin.on("error", abort);
      if (signal?.aborted) abort();
      let stdout = "";
      let stderr = "";
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        killGroup(child);
      }, timeoutMs);

      child.stdout.on("data", (d: Buffer) => {
        if (stdout.length < 1_000_000) stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d: Buffer) => {
        if (stderr.length < 250_000) stderr += d.toString("utf8");
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        resolvePromise({ exitCode: 127, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolvePromise({ exitCode: code ?? 1, stdout, stderr, timedOut });
      });

      if (spec.stdin !== undefined) {
        // A CLI may reject its flags and close stdin before all images arrive.
        child.stdin.write(spec.stdin);
      }
      child.stdin.end();
    });
  }

  private attachTerminalSession(socket: net.Socket, spec: RuntimeTerminalSpec): void {
    if (!isAllowedCommand(spec.command, this.options.toolsRoot, true)) {
      socket.end(JSON.stringify({ ok: false, error: `Terminal command not permitted: ${spec.command}` }) + "\n");
      return;
    }
    if (!isAllowedCwd(spec.cwd, this.options.allowedAppRoot)) {
      socket.end(JSON.stringify({ ok: false, error: `Terminal cwd outside allowedAppRoot: ${spec.cwd}` }) + "\n");
      return;
    }
    const cols = Math.min(240, Math.max(40, Number(spec.cols) || 100));
    const rows = Math.min(80, Math.max(12, Number(spec.rows) || 28));
    const pyArgs = ["-u", PTY_BRIDGE_PATH, String(cols), String(rows), spec.command, ...(spec.args ?? [])];
    const { bin, fullArgs } = this.buildSpawnCommand("python3", pyArgs, "agent");

    const child = spawn(bin, fullArgs, {
      cwd: spec.cwd,
      env: this.sanitizeAppEnv(
        {
          TERM: "xterm-256color",
          SSH_TTY: "/dev/pts/0",
          ...spec.env
        },
        "agent"
      ),
      detached, stdio: ["pipe", "pipe", "pipe"]
    });
    child.stdin.on("error", () => socket.destroy());
    this.terminals.add(child);
    let ended = false;

    const sendFrame = (payload: Record<string, unknown>) => {
      if (ended || socket.destroyed) return;
      try {
        socket.write(JSON.stringify(payload) + "\n");
      } catch {
        // ignore write errors on closing socket
      }
    };

    child.once("spawn", () => {
      sendFrame({ ok: true, type: "ready" });
    });

    child.stdout.on("data", (chunk: Buffer) => {
      sendFrame({ type: "data", b64: chunk.toString("base64") });
    });
    child.stderr.on("data", (chunk: Buffer) => {
      sendFrame({ type: "data", b64: chunk.toString("base64") });
    });

    child.on("error", (err) => {
      this.terminals.delete(child);
      if (!ended) {
        ended = true;
        if (!socket.destroyed) {
          socket.end(JSON.stringify({ ok: false, error: err.message }) + "\n");
        }
      }
    });

    child.on("close", (code) => {
      this.terminals.delete(child);
      if (!ended) {
        ended = true;
        if (!socket.destroyed) {
          socket.end(JSON.stringify({ type: "exit", exitCode: code ?? 0 }) + "\n");
        }
      }
    });

    let rx = "";
    socket.on("data", (chunk) => {
      rx += chunk.toString("utf8");
      while (true) {
        const nl = rx.indexOf("\n");
        if (nl === -1) break;
        const line = rx.slice(0, nl);
        rx = rx.slice(nl + 1);
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line) as { type?: string; b64?: string; cols?: number; rows?: number };
          if (msg.type === "input" && typeof msg.b64 === "string" && !child.stdin.destroyed) {
            child.stdin.write(Buffer.from(msg.b64, "base64"));
          } else if (msg.type === "resize" && !child.stdin.destroyed) {
            const c = Math.min(240, Math.max(40, Number(msg.cols) || 100));
            const r = Math.min(80, Math.max(12, Number(msg.rows) || 28));
            child.stdin.write(`\x1b]9999;${c};${r}\x07`);
          } else if (msg.type === "stop") {
            stopTerminal(child);
          }
        } catch {
          // ignore malformed input frame
        }
      }
    });

    socket.on("close", () => {
      ended = true;
      if (child.exitCode === null && child.signalCode === null) {
        stopTerminal(child);
      }
    });
  }

  private async handleMessage(msg: Record<string, unknown>, notify?: (event: unknown)=>void, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const op = msg.op;
    if (op === "terminal_busy") return { ok: true, busy: await terminalJobsRunning(this.terminals) };
    if (op === "prepare_workspace") {
      const script = fileURLToPath(new URL("../../scripts/prepare-workspace.mjs", import.meta.url));
      const { bin, fullArgs } = this.buildSpawnCommand(process.execPath, [script, resolve(this.options.allowedAppRoot, "repo")], "agent");
      await promisify(execFile)(bin, fullArgs, { timeout: 15_000, env: { PATH: "/usr/bin:/bin" }, signal });
      return { ok: true };
    }
    if (op === "ping") {
      return { ok: true, pong: true };
    }
    if (op === "start_service") {
      const res = await this.startService(msg.spec as RuntimeServiceSpec);
      return { ok: true, ...res };
    }
    if (op === "stop_service") {
      await this.stopService(String(msg.id ?? ""));
      return { ok: true };
    }
    if (op === "signal_service") {
      const id = String(msg.id ?? "");
      const signal = String(msg.signal ?? "HUP");
      const child = this.services.get(id);
      if (child && child.exitCode === null && child.signalCode === null && (signal === "HUP" || signal === "TERM" || signal === "QUIT")) {
        child.kill(`SIG${signal}`);
      }
      return { ok: true };
    }
    if (op === "status") {
      const id = String(msg.id ?? "");
      const child = this.services.get(id);
      return {
        ok: true,
        running: Boolean(child && child.exitCode === null && child.signalCode === null),
        pid: child?.pid ?? null
      };
    }
    if (op === "run_task") {
      const res = await this.runTask(msg.spec as RuntimeOneShotSpec, signal);
      return { ok: true, ...res };
    }
    if (op === "run_acp") {
      const spec = msg.spec as RuntimeAcpSpec;
      if (!isAllowedCommand(spec.command, this.options.toolsRoot)) {
        throw new Error(`ACP command not permitted in app sandbox: ${spec.command}`);
      }
      if (!isAllowedCwd(spec.cwd, this.options.allowedAppRoot)) {
        throw new Error(`ACP cwd outside allowedAppRoot: ${spec.cwd}`);
      }
      const { bin, fullArgs } = this.buildSpawnCommand(spec.command, spec.args, "agent");
      const sanitizedEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(this.sanitizeAppEnv(spec.env, "agent"))) {
        if (typeof v === "string") sanitizedEnv[k] = v;
      }
      const res = await runAcpSession({
        command: bin,
        args: fullArgs,
        cwd: spec.cwd,
        env: sanitizedEnv,
        prompt: spec.prompt,
        images: spec.images,
        referenceImages: spec.referenceImages,
        idleMs: spec.idleMs,
        onActivity: notify,
        signal,
        timeoutMs: spec.timeoutMs
      });
      return { ok: true, ...res };
    }
    return { ok: false, error: "Unsupported launcher operation" };
  }

  async listen(): Promise<void> {
    this.assertValidSandboxIds();
    mkdirSync(dirname(this.options.socketPath), { recursive: true, mode: 0o755 });
    rmSync(this.options.socketPath, { force: true });

    const server = net.createServer((socket) => {
      const controller = new AbortController();
      this.connections.add(socket);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => {
        this.connections.delete(socket);
        controller.abort();
      });
      let buffer = "";
      let streamingMode = false;
      const onInitialData = (chunk: Buffer) => {
        if (streamingMode) return;
        buffer += chunk.toString("utf8");
        if (buffer.length > 2_000_000) {
          socket.end(JSON.stringify({ ok: false, error: "Payload too large" }) + "\n");
          return;
        }
        const nl = buffer.indexOf("\n");
        if (nl === -1) return;
        const line = buffer.slice(0, nl);
        buffer = "";
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
          if (!parsed || typeof parsed !== "object") throw Error("Invalid request");
        } catch {
          socket.end(JSON.stringify({ ok: false, error: "Invalid JSON" }) + "\n");
          return;
        }
        if (parsed.op === "open_terminal") {
          streamingMode = true;
          socket.off("data", onInitialData);
          try {
            this.attachTerminalSession(socket, parsed.spec as RuntimeTerminalSpec);
          } catch {
            socket.end(JSON.stringify({ ok: false, error: "Invalid terminal request" }) + "\n");
          }
          return;
        }
        socket.off("data", onInitialData);
        let lastUpdate = 0;
        void this.handleMessage(parsed, activity => {
          if (socket.destroyed || (Date.now()-lastUpdate < 500 && (activity as {kind:string}).kind !== "plan")) return;
          lastUpdate = Date.now();
          socket.write(JSON.stringify({activity}) + "\n");
        }, controller.signal)
          .then((res) => socket.end(JSON.stringify(res) + "\n"))
          .catch((err) => {
            socket.end(
              JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }) + "\n"
            );
          });
      };
      socket.on("data", onInitialData);
    });

    await new Promise<void>((resolvePromise, rejectPromise) => {
      server.once("error", rejectPromise);
      server.listen(this.options.socketPath, () => resolvePromise());
    });

    if (this.options.useSetpriv) {
      chownSync(this.options.socketPath, 0, this.options.cloudronGid);
      chmodSync(this.options.socketPath, 0o660);
    } else {
      chmodSync(this.options.socketPath, 0o600);
    }
    this.server = server;
  }

  async close(): Promise<void> {
    for (const socket of this.connections) socket.destroy();
    if (this.server) {
      await new Promise<void>((resolvePromise) => this.server?.close(() => resolvePromise()));
      this.server = null;
    }
    for (const term of this.terminals) {
      try {
        stopTerminal(term);
      } catch {
        // ignore
      }
    }
    this.terminals.clear();
    await Promise.all([...this.services.keys()].map((id) => this.stopService(id)));
    rmSync(this.options.socketPath, { force: true });
  }
}

export function createDefaultLauncherOptions(env: NodeJS.ProcessEnv = process.env): LauncherDaemonOptions {
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const runDir = env.ALOHA_RUN_DIR || "/run/aloha";
  const dataDir = env.ALOHA_DATA_DIR || "/app/data";
  const appUid = Number(env.ALOHA_APP_UID ?? lookupId("id", ["-u", "aloha-app"], 2000));
  const appGid = Number(env.ALOHA_APP_GID ?? lookupId("id", ["-g", "aloha-app"], 2000));
  return {
    socketPath: env.ALOHA_LAUNCHER_SOCKET || `${runDir}/launcher.sock`,
    appUid,
    appGid,
    testUid: Number(env.ALOHA_TEST_UID ?? 2002),
    testGid: Number(env.ALOHA_TEST_GID ?? 2002),
    guidanceGid: Number(env.ALOHA_GUIDANCE_GID ?? 2003),
    agentUid: Number(env.ALOHA_AGENT_UID ?? lookupId("id", ["-u", "aloha-agent"], 2001)),
    agentGid: Number(env.ALOHA_AGENT_GID ?? lookupId("id", ["-g", "aloha-agent"], 2001)),
    agentHome: env.ALOHA_AGENT_HOME || `${dataDir}/agent-home`,
    cloudronGid: Number(env.ALOHA_CLOUDRON_GID ?? lookupId("id", ["-g", "cloudron"], 1000)),
    useSetpriv: isRoot && env.ALOHA_DISABLE_SETPRIV !== "1",
    allowedAppRoot: `${dataDir}/app`,
    toolsRoot: `${dataDir}/tools`
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const opts = createDefaultLauncherOptions();
  const daemon = new LauncherDaemon(opts);
  await daemon.listen();
  console.log(
    `[aloha-launcher] Listening on ${opts.socketPath} (setpriv=${opts.useSetpriv}, appUid=${opts.appUid}, agentUid=${opts.agentUid})`
  );

  const shutdown = async () => {
    await daemon.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}
