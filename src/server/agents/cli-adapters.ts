import { existsSync } from "node:fs";
import { join } from "node:path";
import { AI_ACCOUNTS, type AiAccount } from "../../shared/ai-accounts.js";
import type { AgentAdapterId, CliToolStatus } from "../../shared/types.js";
import type { RuntimeBackend } from "../runtime/launcher.js";

export interface CliToolDefinition {
  id: Exclude<AgentAdapterId, "acp" | "direct-llm" | "custom">;
  name: string;
  binaryName: string;
  npmPackage?: string;
  installMethod: "agy-script" | "npm";
  supportsSubscriptionLogin: boolean;
}

export const CLI_DEFINITIONS: CliToolDefinition[] = [
  {
    id: "antigravity",
    name: "Google Antigravity CLI (agy)",
    binaryName: "agy",
    installMethod: "agy-script",
    supportsSubscriptionLogin: true
  },
  {
    id: "opencode",
    name: "OpenCode",
    binaryName: "opencode",
    npmPackage: "opencode-ai",
    installMethod: "npm",
    supportsSubscriptionLogin: true
  },
  {
    id: "claude-code",
    name: "Claude Code",
    binaryName: "claude",
    npmPackage: "@anthropic-ai/claude-code",
    installMethod: "npm",
    supportsSubscriptionLogin: true
  },
  {
    id: "codex",
    name: "OpenAI Codex CLI",
    binaryName: "codex",
    npmPackage: "@openai/codex",
    installMethod: "npm",
    supportsSubscriptionLogin: true
  },
  {
    id: "gemini",
    name: "Google Gemini CLI",
    binaryName: "gemini",
    npmPackage: "@google/gemini-cli",
    installMethod: "npm",
    supportsSubscriptionLogin: true
  }
];

function checkBinaryOnSystem(binary: string): string | null {
  const dirs = (process.env.PATH || "/usr/local/bin:/usr/bin:/bin").split(":");
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = join(dir, binary);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function resolveCliBinary(
  id: Exclude<AgentAdapterId, "acp" | "direct-llm" | "custom">,
  toolsDir: string
): { path: string | null; source: CliToolStatus["source"] } {
  const def = CLI_DEFINITIONS.find((d) => d.id === id);
  if (!def) return { path: null, source: "missing" };

  const localCandidate = join(toolsDir, "bin", def.binaryName);
  if (existsSync(localCandidate)) {
    return { path: localCandidate, source: "studio-tools" };
  }

  const agentHome = process.env.ALOHA_AGENT_HOME;
  if (agentHome) {
    const agentBin = join(agentHome, ".local", "bin", def.binaryName);
    if (existsSync(agentBin)) {
      return { path: agentBin, source: "studio-tools" };
    }
  }

  const sysCandidate = checkBinaryOnSystem(def.binaryName);
  if (sysCandidate) {
    return { path: sysCandidate, source: "system" };
  }

  return { path: null, source: "missing" };
}

export function listCliToolStatuses(toolsDir: string): CliToolStatus[] {
  return CLI_DEFINITIONS.map((def) => {
    const resolved = resolveCliBinary(def.id, toolsDir);
    return {
      id: def.id,
      name: def.name,
      installed: resolved.path !== null,
      path: resolved.path,
      source: resolved.source,
      supportsSubscriptionLogin: def.supportsSubscriptionLogin,
      installMethod: def.installMethod,
      authStatus: "unknown"
    };
  });
}

export const ACCOUNT_LOGIN_ARGS: Record<AiAccount, string[]> = {
  codex: ["login", "--device-auth"],
  "claude-code": ["auth", "login", "--claudeai"],
  antigravity: ["login", "--no-browser"]
};

// Do not return provider output. Status may include an email address or a partial key.
export async function accountStatus(id: AiAccount, toolsDir: string, cwd: string, backend: RuntimeBackend) {
  const binary = resolveCliBinary(id, toolsDir);
  if (!binary.path) return { installed: false, authenticated: false };
  const args = id === "codex" ? ["login", "status"] :
    id === "claude-code" ? ["auth", "status", "--json"] : ["login", "--status"];
  const res = await backend.runShortTask({
    command: binary.path, args, cwd, env: { NO_COLOR: "1" }, timeoutMs: 15000
  });
  if (res.timedOut || res.exitCode !== 0) return { installed: true, authenticated: false };
  let authenticated = false;
  if (id === "codex") {
    authenticated = /(?:^|\n)\s*Logged in (?:using|with) ChatGPT\b/i.test(res.stdout + "\n" + res.stderr);
  } else if (id === "claude-code") {
    try {
      const login = JSON.parse(res.stdout);
      authenticated = login.loggedIn === true && login.authMethod === "claude.ai";
    } catch {
      // An unknown response must never silently enable API billing.
    }
  } else {
    authenticated = !/not (?:logged|signed) in|unauthenticated/i.test(res.stdout + res.stderr);
  }
  return { installed: true, authenticated };
}

export async function requireAiAccount(id: AiAccount, toolsDir: string, cwd: string, backend: RuntimeBackend) {
  const status = await accountStatus(id, toolsDir, cwd, backend);
  if (!status.authenticated) throw Error("Sign in to " + AI_ACCOUNTS[id].label + " under Site & Access. No API fallback was used.");
}

export async function checkAgyAuthStatus(
  toolsDir: string,
  appRepoDir: string,
  runtimeBackend: RuntimeBackend
): Promise<{ installed: boolean; authenticated: boolean; version: string | null; detail: string }> {
  const resolved = resolveCliBinary("antigravity", toolsDir);
  if (!resolved.path) {
    return { installed: false, authenticated: false, version: null, detail: "Antigravity CLI (agy) is not installed." };
  }
  const [statusRes, verRes] = await Promise.all([
    runtimeBackend.runShortTask({
      command: resolved.path,
      args: ["login", "--status"],
      cwd: appRepoDir,
      env: { NO_COLOR: "1" },
      timeoutMs: 12_000
    }),
    runtimeBackend.runShortTask({
      command: resolved.path,
      args: ["--version"],
      cwd: appRepoDir,
      env: { NO_COLOR: "1" },
      timeoutMs: 8_000
    })
  ]);
  const version = (verRes.stdout || verRes.stderr || "").trim().split(/\r?\n/)[0] || null;
  const detail = (statusRes.stdout || statusRes.stderr || "").trim();
  return {
    installed: true,
    authenticated: statusRes.exitCode === 0,
    version,
    detail: detail || (statusRes.exitCode === 0 ? "Signed in to Antigravity" : "Not signed in")
  };
}

export async function logoutAgy(
  toolsDir: string,
  appRepoDir: string,
  runtimeBackend: RuntimeBackend
): Promise<{ ok: boolean; output: string }> {
  const resolved = resolveCliBinary("antigravity", toolsDir);
  if (!resolved.path) {
    return { ok: false, output: "Antigravity CLI (agy) is not installed." };
  }
  const res = await runtimeBackend.runShortTask({
    command: resolved.path,
    args: ["logout"],
    cwd: appRepoDir,
    env: { NO_COLOR: "1" },
    timeoutMs: 15_000
  });
  return { ok: res.exitCode === 0, output: (res.stdout + "\n" + res.stderr).trim() };
}

export function buildCliInvocation(opts: {
  adapter: AgentAdapterId;
  binaryPath: string;
  prompt: string;
  model: string;
  provider: string;
  customCommand?: string;
  account?: boolean;
}): { command: string; args: string[] } {
  switch (opts.adapter) {
    case "antigravity":
      return {
        command: opts.binaryPath,
        args: ["--mode", "accept-edits", "--disable-slash-commands", "-p", opts.prompt, "--output-format", "stream-json"]
      };
    case "opencode": {
      const modelArg = opts.model.includes("/") ? opts.model : `${opts.provider}/${opts.model}`;
      return {
        command: opts.binaryPath,
        args: ["run", "--format", "json", "-m", modelArg, "--", opts.prompt]
      };
    }
    case "claude-code":
      return {
        command: opts.binaryPath,
        args: ["-p", "--output-format", "stream-json", "--verbose",
          "--permission-mode", "acceptEdits", ...(opts.account ? [] : ["--model", opts.model]), "--", opts.prompt]
      };
    case "codex":
      return {
        command: opts.binaryPath,
        args: ["exec", "--json", "--skip-git-repo-check", "--sandbox", "workspace-write",
          ...(opts.account ? ["-c", 'forced_login_method="chatgpt"'] : ["--model", opts.model]), "--", opts.prompt]
      };
    case "gemini":
      return {
        command: opts.binaryPath,
        args: ["--approval-mode", "auto_edit", "--output-format", "stream-json", "--model", opts.model, "--prompt=" + opts.prompt]
      };
    case "custom": {
      if (!opts.customCommand?.trim()) {
        throw new Error("Custom CLI adapter requires a customCommand template");
      }
      const tokens = opts.customCommand
        .trim()
        .split(/\s+/)
        .map((t) =>
          t
            .replace(/\{prompt\}/g, opts.prompt)
            .replace(/\{model\}/g, opts.model)
            .replace(/\{provider\}/g, opts.provider)
        );
      if (!opts.customCommand.includes("{prompt}")) {
        tokens.push(opts.prompt);
      }
      return { command: tokens[0], args: tokens.slice(1) };
    }
    default:
      throw new Error(`Adapter ${opts.adapter} does not use headless CLI invocation`);
  }
}

export function parseNdjsonAgentLine(line: string): {
  cardTitle?: string;
  cardDetail?: string;
  assistantText?: string;
  costUsd?: number;
} {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return {};
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    if (obj.type === "item.completed" && obj.item && typeof obj.item === "object") {
      const item = obj.item as { type?: string; text?: string };
      if (item.type === "agent_message" && typeof item.text === "string") return { assistantText: item.text };
    }
    if (typeof obj.total_cost_usd === "number") {
      return { costUsd: obj.total_cost_usd, assistantText: typeof obj.result === "string" ? obj.result : undefined };
    }
    if (obj.type === "tool_use" || obj.type === "tool_call") {
      const name = String(obj.name ?? obj.tool ?? "tool");
      return { cardTitle: `Used tool: ${name}` };
    }
    if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { content?: Array<{ type?: string; text?: string; name?: string }> };
      const textParts = (msg.content ?? []).filter((c) => c.type === "text" && c.text).map((c) => c.text!);
      const toolParts = (msg.content ?? []).filter((c) => c.type === "tool_use" && c.name).map((c) => c.name!);
      if (toolParts.length > 0) {
        return { cardTitle: `Updated workspace (${toolParts.join(", ")})` };
      }
      if (textParts.length > 0) {
        return { assistantText: textParts.join("\n") };
      }
    }
    if (typeof obj.text === "string" && obj.text.trim()) {
      return { assistantText: obj.text };
    }
  } catch {
    // ignore non-json line
  }
  return {};
}
