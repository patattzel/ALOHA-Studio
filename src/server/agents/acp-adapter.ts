import { STUDIO_VERSION } from "../version.js";
import { detached, killGroup } from "../runtime/child-group.js";
import { spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

export function toolActivity(update: Record<string,unknown>): AcpActivity {
  const action = typeof update.kind === "string" && ["read","edit","delete","move","search","execute","fetch"].includes(update.kind) ? update.kind : undefined;
  const status = update.status === "completed" || update.status === "failed" ? update.status : undefined;
  // Only standard project entrypoints, never provider text, commands, arguments or output.
  const file = Array.isArray(update.locations) && typeof update.locations[0]?.path === "string" ?
    update.locations[0].path.split("/").pop() : undefined;
  const entry = ["app.lua","layout.etlua","app.css","app.js","ui-checks.json","kernbox.sql","kernbox.lua"].includes(file) ? file : undefined;
  return {kind:"tool", ...(action?{action}:{}), ...(status?{status}:{}), ...(entry?{entry}:{})};
}
export interface AcpActivity {
  action?:string; status?:string; entry?:string;
  kind: "agent" | "tool" | "message" | "plan";
  steps?: {done:number; total:number};
}
export interface AcpRunOptions {
  signal?: AbortSignal;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  prompt: string;
  // Review images imply read-only permissions. Chat references do not.
  images?: string[];
  referenceImages?: string[];
  idleMs?: number;
  onActivity?: (event:AcpActivity) => void;
  timeoutMs?: number;
  onUpdate?: (event: { kind: "thought" | "tool" | "message"; text: string }) => void;
}

export interface AcpRunResult {
  exitCode: number;
  assistantText: string;
  rawLog: string;
}

export function isAcpPermissionAllowed(params: unknown, repoRoot: string): boolean {
  if (!params || typeof params !== "object") return false;
  const p = params as { path?:unknown; toolCall?:{kind?:unknown; title?:unknown; locations?:unknown; rawInput?:unknown} };
  const call = p.toolCall;
  if (!call || typeof call !== "object") return false;
  const title = typeof call.title === "string" ? call.title.toLowerCase() : "";
  if (/(?:^|[^a-z])(?:bash|shell|terminal|python|exec(?:ute)?|command|powershell|run)(?:$|[^a-z])/.test(title)) return false;
  if (call.kind === undefined ? !/^(?:read|edit|write|create|view)(?:[ _-](?:file|to_file))?$/.test(title)
      : !["edit","read","search"].includes(String(call.kind)) || typeof call.kind !== "string") return false;

  const candidates:unknown[] = [];
  const collect = (obj:unknown, depth = 0):boolean => {
    if (depth > 8 || candidates.length > 64) return false;
    if (!obj || typeof obj !== "object") return true;
    for (const [key,value] of Object.entries(obj)) {
      const normalized = key.replace(/[_-]/g,"").toLowerCase();
      if (/command|^cmd$|^argv$|^args$|^interpreter$|script|shell|terminal|executable/.test(normalized)) return false;
      if (/path$|file$|^target$|^uri$|^cwd$|^directory$|^destination$|^source$/.test(normalized)) candidates.push(value);
      if (/paths$|files$/.test(normalized) || !collect(value, depth+1)) return false;
    }
    return true;
  };
  if (p.path !== undefined) candidates.push(p.path);
  if (!collect(call.locations) || !collect(call.rawInput) || !candidates.length) return false;
  const root = resolve(repoRoot);
  for (const cand of candidates) {
    if (typeof cand !== "string" || !cand || /[\\\0]/.test(cand) || cand.includes("://")) return false;
    const abs = resolve(root,cand);
    const rel = relative(root, abs);
    if (isAbsolute(rel) || rel.startsWith("..") || (!rel && call.kind === "edit")) return false;
    let part = root;
    for (const component of rel.split("/")) {
      if ([".git","data","uploads"].includes(component.toLowerCase())) return false;
      part = resolve(part, component);
      try {
        if (lstatSync(part, {throwIfNoEntry:false})?.isSymbolicLink()) return false;
      } catch { return false; }
    }
  }
  return true;
}

export async function runAcpSession(opts: AcpRunOptions): Promise<AcpRunResult> {
  return new Promise((resolvePromise) => {
    const images = opts.images ?? opts.referenceImages ?? [];
    const child = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      env: {
        PATH: opts.env.PATH || "/usr/local/node-24/bin:/usr/local/bin:/usr/bin:/bin",
        HOME: opts.env.HOME || opts.cwd,
        TMPDIR: "/tmp",
        ...opts.env
      },
      detached, stdio: ["pipe", "pipe", "pipe"]
    });

    const abort = () => killGroup(child);
    child.stdin.on("error", abort);
    opts.signal?.addEventListener("abort", abort, { once: true });
    child.once("close", () => opts.signal?.removeEventListener("abort", abort));
    if (opts.signal?.aborted) abort();
    let turnComplete = false;
    let shutdown: NodeJS.Timeout | undefined;
    let nextId = 1;
    let buffer = "";
    let rawLog = "";
    const keep = (text:string) => {
      if (!opts.images && !opts.referenceImages) rawLog = (rawLog + text.slice(-32768)).slice(-32768);
    };
    let assistantText = "";
    let sessionId = "default";
    let closed = false;

    const pending = new Map<number, (res: Record<string, unknown>) => void>();

    const sendRpc = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const id = nextId++;
      const frame = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      keep("-> " + method + "\n");
      return new Promise((resRpc) => {
        pending.set(id, resRpc);
        child.stdin.write(frame);
      });
    };

    // Interactive sessions may continue for as long as the agent makes progress.
    // Wait for the process to exit before allowing any workspace checks or rollback.
    let stalled = false;
    const timer = setTimeout(() => {
      if (closed) return;
      stalled = true;
      killGroup(child);
    }, opts.idleMs ?? opts.timeoutMs ?? 120_000);
    function activity(event: AcpActivity) {
      if (!opts.idleMs || stalled || shutdown) return;
      timer.refresh();
      opts.onActivity?.(event);
    }

    child.stderr.on("data", (chunk: Buffer) => {
      keep(chunk.toString("utf8"));
    });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (s: string) => {
      if (closed || shutdown) return;
      keep(s);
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
            activity({kind:"agent"});
            cb(msg);
          } else if (msg.method === "session/update" && msg.params && typeof msg.params === "object") {
            const update = (msg.params as { update?: Record<string, unknown> }).update ?? (msg.params as Record<string, unknown>);
            // ACP also streams command lists, usage, plans and user messages.
            // Only explicit assistant text belongs in the review or chat reply.
            const kind = update.sessionUpdate ?? update.type;
            const content = update.content as { type?: string; text?: unknown } | undefined;
            const text = content?.type && content.type !== "text" ? undefined : content?.text ?? update.text;
            if (kind === "tool_call" || kind === "tool_call_update") {
              activity(toolActivity(update));
              const title = typeof update.title === "string" ? update.title : text;
              if (typeof title === "string") opts.onUpdate?.({ kind: "tool", text: title });
            } else if (kind === "plan" && Array.isArray(update.entries) && update.entries.length) {
              activity({kind:"plan", steps:{done:update.entries.filter(e => e?.status === "completed").length, total:update.entries.length}});
            } else if (typeof text === "string") {
              if (kind === "agent_thought_chunk") {
                if (text.trim()) activity({kind:"agent"});
                opts.onUpdate?.({ kind: "thought", text });
              } else if (kind === "agent_message_chunk" || (!opts.images && (kind === "message" || kind === "agent_message"))) {
                if (text.trim()) activity({kind:"message"});
                assistantText += text;
                opts.onUpdate?.({ kind: "message", text });
              }
            }
          } else if (msg.method === "session/request_permission" && (typeof msg.id === "number" || typeof msg.id === "string")) {
            // An unanswered permission RPC blocks the whole turn. Preserve the
            // server's request ID and only select an offered single-use option.
            activity({kind:"tool"});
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
        if (stalled) return resolvePromise({exitCode:124,assistantText:"ACP session timed out",rawLog});
        resolvePromise({ exitCode: turnComplete ? (code ?? (shutdown ? 0 : 1)) : 1, assistantText, rawLog });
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
        if (images.length && !(init.result as { agentCapabilities?: { promptCapabilities?: { image?: boolean } } })?.agentCapabilities?.promptCapabilities?.image) {
          assistantText = "This agent does not support image input. Choose a vision model or attach text.";
          throw Error("ACP server does not support image review");
        }
        const newRes = await sendRpc("session/new", { cwd: opts.cwd, mcpServers: [] });
        const resultObj = (newRes.result as { sessionId?: string } | undefined) ?? {};
        if (!resultObj.sessionId || newRes.error) throw Error("ACP session failed");
        sessionId = resultObj.sessionId;
        const response = await sendRpc("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text: opts.prompt }, ...images.map(data => ({ type: "image", mimeType: "image/jpeg", data }))]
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
        killGroup(child);
      }, 500);
      child.stdin.end();
    })();
  });
}
