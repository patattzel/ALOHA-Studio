import { STUDIO_VERSION } from "../version.js";
import { spawn } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";

export interface AcpRunOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  prompt: string;
  images?: string[];
  timeoutMs?: number;
  onUpdate?: (event: { kind: "thought" | "tool" | "message"; text: string }) => void;
}

export interface AcpRunResult {
  exitCode: number;
  assistantText: string;
  rawLog: string;
}

function isAcpPermissionAllowed(params: unknown, repoRoot: string): boolean {
  if (!params || typeof params !== "object") return true;
  const p = params as {
    toolCall?: { locations?: Array<{ path?: string }>; rawInput?: Record<string, unknown>; title?: string };
    path?: string;
  };
  const candidates: string[] = [];
  if (typeof p.path === "string") candidates.push(p.path);
  if (p.toolCall?.locations) {
    for (const loc of p.toolCall.locations) {
      if (typeof loc?.path === "string") candidates.push(loc.path);
    }
  }
  const rawInput = p.toolCall?.rawInput;
  if (rawInput && typeof rawInput === "object") {
    for (const key of ["path", "file", "filePath", "target", "cwd"]) {
      if (typeof rawInput[key] === "string") candidates.push(rawInput[key] as string);
    }
  }
  const root = resolve(repoRoot);
  for (const cand of candidates) {
    const abs = isAbsolute(cand) ? resolve(cand) : resolve(root, cand);
    const rel = relative(root, abs).replace(/\\/g, "/");
    if (abs !== root && (rel.startsWith("..") || isAbsolute(rel))) {
      return false;
    }
    const first = rel.split("/")[0];
    if (first === ".git" || first === "data" || first === "uploads") {
      return false;
    }
  }
  const title = String(p.toolCall?.title ?? "").toLowerCase();
  if (title.includes("bash") || title.includes("shell") || title.includes("exec")) {
    return false;
  }
  return true;
}

export async function runAcpSession(opts: AcpRunOptions): Promise<AcpRunResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      env: {
        PATH: opts.env.PATH || "/usr/local/node-24/bin:/usr/local/bin:/usr/bin:/bin",
        HOME: opts.env.HOME || opts.cwd,
        TMPDIR: "/tmp",
        ...opts.env
      },
      stdio: ["pipe", "pipe", "pipe"]
    });

    child.stdin.on("error", () => child.kill("SIGKILL"));
    let turnComplete = false;
    let shutdown: NodeJS.Timeout | undefined;
    let nextId = 1;
    let buffer = "";
    let rawLog = "";
    let assistantText = "";
    let sessionId = "default";
    let closed = false;

    const pending = new Map<number, (res: Record<string, unknown>) => void>();

    const sendRpc = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const id = nextId++;
      const frame = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      if (!opts.images) rawLog += `-> ${frame}`;
      return new Promise((resRpc) => {
        pending.set(id, resRpc);
        child.stdin.write(frame);
      });
    };

    const timer = setTimeout(() => {
      if (!closed) {
        closed = true;
        child.kill("SIGKILL");
        resolvePromise({ exitCode: 124, assistantText: "ACP session timed out", rawLog });
      }
    }, opts.timeoutMs ?? 120_000);

    child.stderr.on("data", (chunk: Buffer) => {
      if (!opts.images) rawLog += chunk.toString("utf8");
    });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (s: string) => {
      if (closed || shutdown) return;
      if (!opts.images) rawLog += s;
      buffer += s;
      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith("{")) continue;
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (!msg.method && typeof msg.id === "number" && pending.has(msg.id)) {
            const cb = pending.get(msg.id)!;
            pending.delete(msg.id);
            cb(msg);
          } else if (msg.method === "session/update" && msg.params && typeof msg.params === "object") {
            const update = (msg.params as { update?: Record<string, unknown> }).update ?? (msg.params as Record<string, unknown>);
            // ACP also streams command lists, usage, plans and user messages.
            // Only explicit assistant text belongs in the review or chat reply.
            const kind = update.sessionUpdate ?? update.type;
            const content = update.content as { type?: string; text?: unknown } | undefined;
            const text = content?.type && content.type !== "text" ? undefined : content?.text ?? update.text;
            if (kind === "tool_call" || kind === "tool_call_update") {
              const title = typeof update.title === "string" ? update.title : text;
              if (typeof title === "string") opts.onUpdate?.({ kind: "tool", text: title });
            } else if (typeof text === "string") {
              if (kind === "agent_thought_chunk") {
                opts.onUpdate?.({ kind: "thought", text });
              } else if (kind === "agent_message_chunk" || (!opts.images && (kind === "message" || kind === "agent_message"))) {
                assistantText += text;
                opts.onUpdate?.({ kind: "message", text });
              }
            }
          } else if (msg.method === "session/request_permission" && (typeof msg.id === "number" || typeof msg.id === "string")) {
            // An unanswered permission RPC blocks the whole turn. Preserve the
            // server's request ID and only select an offered single-use option.
            const options = (msg.params as { options?: unknown })?.options;
            const once = Array.isArray(options) ? options.find(o => o?.kind === "allow_once") : undefined;
            const allowed = !opts.images && typeof once?.optionId === "string" && isAcpPermissionAllowed(msg.params, opts.cwd);
            child.stdin.write(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: allowed
                  ? { outcome: { outcome: "selected", optionId: once.optionId } }
                  : { outcome: { outcome: "cancelled" } }
              }) + "\n"
            );
          }
        } catch {
          // ignore malformed line
        }
      }
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(shutdown);
      if (!closed) {
        closed = true;
        resolvePromise({ exitCode: turnComplete ? (code ?? 1) : 1, assistantText, rawLog });
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      clearTimeout(shutdown);
      if (!closed) {
        closed = true;
        resolvePromise({ exitCode: 127, assistantText: err.message, rawLog });
      }
    });

    void (async () => {
      try {
        const init = await sendRpc("initialize", {
          protocolVersion: 1,
          clientInfo: { name: "aloha-studio", version: STUDIO_VERSION },
          capabilities: {}
        });
        if (init.error) throw Error("ACP initialization failed");
        if (opts.images?.length && !(init.result as { agentCapabilities?: { promptCapabilities?: { image?: boolean } } })?.agentCapabilities?.promptCapabilities?.image) {
          throw Error("ACP server does not support image review");
        }
        const newRes = await sendRpc("session/new", { cwd: opts.cwd, mcpServers: [] });
        const resultObj = (newRes.result as { sessionId?: string } | undefined) ?? {};
        if (!resultObj.sessionId || newRes.error) throw Error("ACP session failed");
        sessionId = resultObj.sessionId;
        const response = await sendRpc("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text: opts.prompt }, ...(opts.images ?? []).map(data => ({ type: "image", mimeType: "image/jpeg", data }))]
        });
        turnComplete = !response.error && (response.result as { stopReason?: string } | undefined)?.stopReason === "end_turn";
      } catch {
        turnComplete = false;
      }
      if (closed) return;
      clearTimeout(timer);
      // A persistent ACP server can stay alive after returning the final
      // session/prompt result. Give it a short grace period to close on EOF.
      shutdown = setTimeout(() => {
        if (closed) return;
        closed = true;
        child.kill("SIGKILL");
        resolvePromise({ exitCode: turnComplete ? (child.exitCode ?? 0) : 1, assistantText, rawLog });
      }, 500);
      child.stdin.end();
    })();
  });
}
