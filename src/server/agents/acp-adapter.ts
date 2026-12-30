import { STUDIO_VERSION } from "../version.js";
import { detached, killGroup } from "../runtime/child-group.js";
import { spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";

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
  failedWrites?: string[];
}

// The Cloudron launcher wraps the executable in setpriv. Do not change the
// provider's permission mode or inject workspace instructions into reviews.
function sessionPrompt(opts: AcpRunOptions): string {
  const separator = opts.args.indexOf("--");
  const program = basename(opts.command) === "setpriv" && separator >= 0
    ? opts.args[separator+1] : opts.command;
  if (opts.images || !program || basename(program) !== "agy") return opts.prompt;
  return [
    "This is an ALOHA Studio ACP editing session. Use native project file tools only.",
    "Start with list_dir or view_file in the current project. Use write_to_file or replace_file_content for edits. Keep all paths inside this workspace.",
    "Shell commands are unavailable. Skip terminal-only guide steps including aloha-agent status, aloha-context, notes, git and test commands. Do not request unsandboxed access. If a command is denied, continue with native file tools.",
    "Studio runs checks after your edits. Report what changed without claiming those checks already passed.",
    "",
    opts.prompt
  ].join("\n");
}

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function isAcpPermissionAllowed(params: unknown, repoRoot: string): boolean {
  if (!params || typeof params !== "object") return false;
  const p = params as { path?:unknown; toolCall?:{name?:unknown; kind?:unknown; title?:unknown; locations?:unknown; args?:unknown; rawInput?:unknown; content?:unknown} };
  const call = p.toolCall;
  if (!call || typeof call !== "object") return false;
  const title = typeof call.title === "string" ? call.title.toLowerCase() : "";
  if (/(?:^|[^a-z])(?:bash|shell|terminal|python|exec(?:ute)?|command|powershell|run|unsandboxed|bypass)(?:$|[^a-z])/.test(title)) return false;
  if (call.kind === undefined ? !/^(?:read|edit|write|create|view)(?:[ _-](?:file|to_file))?$/.test(title)
      : typeof call.kind !== "string" || !["edit","read","search"].includes(call.kind)) return false;

  const candidates:unknown[] = [];
  const collect = (obj:unknown, depth = 0):boolean => {
    if (depth > 8 || candidates.length > 64) return false;
    if (!obj || typeof obj !== "object") return true;
    for (const [key,value] of Object.entries(obj)) {
      const normalized = key.replace(/[_-]/g,"").toLowerCase();
      // agy includes Description in file edits and EmptyFile on new files.
      // Match those metadata fields exactly, never a nested object or a command.
      if (normalized === "description" && typeof value === "string") continue;
      if (normalized === "emptyfile" && typeof value === "boolean") continue;
      if (/command|^cmd$|^argv$|^args$|^interpreter$|script|shell|terminal|executable|unsandboxed|bypass/.test(normalized)) return false;
      if (/path$|file$|^target$|^uri$|^cwd$|^directory$|^destination$|^source$/.test(normalized)) candidates.push(value);
      // Native batches must go through the ordered diff check, never this fallback.
      if (key === "Edits" || /paths$|files$/.test(normalized) || !collect(value, depth+1)) return false;
    }
    return true;
  };
  if (p.path !== undefined) candidates.push(p.path);
  // agy uses Target for the old text. Require an exact, ordered match
  // between both argument copies and the per-edit diffs for one file.
  let batch = false;
  if (call.name === "edit_file") {
    const { args, rawInput, locations, content, ...metadata } = call;
    const batchKeys = ["Path", "Edits"];
    batch = exact(args, batchKeys);
    const keys = batch ? batchKeys : ["Path", "Target", "Replacement"];
    if (call.kind !== "edit" || !collect(metadata) ||
        !exact(args, keys) || !exact(rawInput, keys) || args.Path !== rawInput.Path ||
        !Array.isArray(locations) || locations.length !== 1 || !exact(locations[0], ["path"])) return false;
    const path = args.Path;
    if (typeof path !== "string" || !isAbsolute(path) || resolve(path) !== path ||
        call.title !== "File " + relative(repoRoot, path) || locations[0].path !== path ||
        candidates.some(other => other !== path)) return false;
    const edits = batch ? args.Edits : [args];
    const copies = batch ? rawInput.Edits : [rawInput];
    if (!Array.isArray(edits) || !edits.length || edits.length > 64 ||
        !Array.isArray(copies) || copies.length !== edits.length ||
        !Array.isArray(content) || content.length !== edits.length) return false;
    const editKeys = batch ? ["Target", "Replacement"] : keys;
    for (const [i, edit] of edits.entries()) {
      const copy = copies[i], diff = content[i];
      if (!exact(edit, editKeys) || !exact(copy, editKeys) ||
          !exact(diff, ["type", "path", "oldText", "newText"]) ||
          typeof edit.Target !== "string" || typeof edit.Replacement !== "string" ||
          edit.Target !== copy.Target || edit.Replacement !== copy.Replacement ||
          diff.type !== "diff" || diff.path !== path ||
          diff.oldText !== edit.Target || diff.newText !== edit.Replacement) return false;
    }
    candidates.push(path);
  } else {
    if (!collect(call.locations) || !collect(call.args) || !collect(call.rawInput) || !candidates.length) return false;
    // A diff may name another target. It cannot by itself authorize a call.
    if (Array.isArray(call.content)) {
      for (const item of call.content) if (item?.type === "diff") candidates.push(item.path);
    }
  }
  if (candidates.length > 64) return false;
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
        const stat = lstatSync(part, {throwIfNoEntry:false});
        if (stat?.isSymbolicLink()) return false;
        if (batch && stat && part === abs && (!stat.isFile() || stat.nlink !== 1)) return false;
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
    let failure = "";
    const failed = new Map<string,string>();
    const edits = new Map<string,string>();
    function observeWrite(update: Record<string, unknown>, denied = false) {
      if (opts.images) return;
      const id = typeof update.toolCallId === "string" ? update.toolCallId.slice(0,128) : "";
      const args = (update.rawInput ?? update.args) as Record<string,unknown> | undefined;
      const target = (Array.isArray(update.locations) ? update.locations[0]?.path : undefined) ?? args?.Path ?? args?.TargetFile;
      let file = id ? edits.get(id) : undefined;
      if (update.kind === "edit" && typeof target === "string") {
        const name = relative(opts.cwd, resolve(opts.cwd, target));
        if (!/^[\w/-][\w./-]{0,160}$/.test(name) || name.startsWith("..")) return;
        file = name;
        if (id && edits.size < 512) edits.set(id,file);
      }
      if (!file) return;
      if (update.status === "completed") failed.delete(file);
      else if ((denied || update.status === "failed") && failed.size < 32) {
        // Record an allow-listed cause, never provider file contents or tool arguments.
        const code = JSON.stringify(update.rawOutput ?? update.content ?? "").match(/\b(EACCES|EPERM|ENOSPC|ENOENT|EEXIST|EROFS|EISDIR|ETIMEDOUT)\b/)?.[1];
        const reason = denied ? "permission rejected" : code ?? failed.get(file) ?? "provider reported failure";
        failed.set(file, reason);
      }
    }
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

    // Activity refreshes only the idle timer, never the fixed wall clock limit.
    // Wait for the process to exit before allowing any workspace checks or rollback.
    let stalled = false;
    const timer = setTimeout(() => {
      if (closed) return;
      stalled = true;
      killGroup(child);
    }, opts.idleMs ?? opts.timeoutMs ?? 120_000);
    const hardStop = setTimeout(() => {
      if (closed) return;
      stalled = true;
      failure = "ACP wall time exceeded";
      killGroup(child);
    }, 20 * 60_000);
    const overflow = () => {
      failure = "ACP output exceeded size limit";
      killGroup(child);
    };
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
      if (closed || shutdown || failure) return;
      keep(s);
      buffer += s;
      if (buffer.length > 2 * 1024 * 1024) return overflow();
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
              observeWrite(update);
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
                if (assistantText.length + text.length > 256 * 1024) return overflow();
                assistantText += text;
                opts.onUpdate?.({ kind: "message", text });
              }
            }
          } else if (msg.method === "session/request_permission" && (typeof msg.id === "number" || typeof msg.id === "string")) {
            // An unanswered permission RPC blocks the whole turn. Preserve the
            // server's request ID and only select an offered single-use option.
            activity({kind:"tool"});
            const options = (msg.params as { options?: unknown })?.options;
            // Reject just the disallowed operation when ACP offers that choice.
            // A cancelled permission response can terminate the entire agy turn.
            const offered = Array.isArray(options) && options.length <= 32 ? options : [];
            const uniqueId = (id: unknown) => typeof id === "string" && id.length > 0 &&
              offered.filter(o => o?.optionId === id).length === 1;
            const once = offered.find(o => o?.kind === "allow_once" && uniqueId(o.optionId) &&
              !/unsandboxed|bypass|always/i.test(o.optionId + " " + (typeof o.name === "string" ? o.name : "")));
            const reject = offered.find(o => o?.kind === "reject_once" && uniqueId(o.optionId));
            const choice = !opts.images && once && isAcpPermissionAllowed(msg.params, opts.cwd) ? once : reject;
            const call = (msg.params as {toolCall?: Record<string,unknown>})?.toolCall;
            if (call) observeWrite(call, !choice || choice !== once);
            child.stdin.write(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: choice
                  ? { outcome: { outcome: "selected", optionId: choice.optionId } }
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
      clearTimeout(hardStop);
      clearTimeout(timer);
      clearTimeout(shutdown);
      if (!closed) {
        closed = true;
        if (failure || stalled) return resolvePromise({exitCode:stalled ? 124 : 1,assistantText:failure || "ACP session timed out",rawLog});
        const failedWrites = [...failed].map(([file,reason]) => file + " (" + reason + ")");
        resolvePromise({ ...(failedWrites.length ? {failedWrites} : {}), exitCode: turnComplete ? (code ?? (shutdown ? 0 : 1)) : 1, assistantText, rawLog });
      }
    });

    child.on("error", (err) => {
      clearTimeout(hardStop);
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
          prompt: [{ type: "text", text: sessionPrompt(opts) }, ...images.map(data => ({ type: "image", mimeType: "image/jpeg", data }))]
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
