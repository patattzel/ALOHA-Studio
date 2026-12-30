import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import crypto from "node:crypto";
import { validateOutboundUrl } from "../security/ssrf.js";

const execFileAsync = promisify(execFile);

export interface GitRemoteConfig {
  url: string;
  branch: string;
  enabled: boolean;
  lastSyncAt?: string | null;
  lastSyncStatus?: "ok" | "error" | null;
  lastSyncMessage?: string | null;
}

export interface GitRemoteSyncResult {
  ok: boolean;
  action: "push" | "pull";
  branch: string;
  summary: string;
  headSha?: string;
}

export function validateGitRemoteUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Git remote URL must be a valid https:// URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Git remote URL must use https://");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Do not embed credentials in the Git remote URL; store the access token separately.");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    /^(fc|fd|fe[89ab])[0-9a-f]{2}:/i.test(host)
  ) {
    throw new Error(`Git remote URL cannot target private or local host '${host}'`);
  }
  return trimmed;
}

export class GitRemoteManager {
  constructor(
    private readonly options: {
      gitDir: string;
      workTree: string;
      tempDir: string;
      getAllowedInternalHosts?: () => string[];
      allowLocalPathForTests?: boolean;
    }
  ) {}

  private async assertSafeRemote(remoteUrl: string): Promise<void> {
    if (this.options.allowLocalPathForTests && (remoteUrl.startsWith("/") || remoteUrl.startsWith("file://"))) {
      return;
    }
    const clean = validateGitRemoteUrl(remoteUrl);
    await validateOutboundUrl(clean, this.options.getAllowedInternalHosts?.() ?? []);
  }

  private async runGitWithToken(args: string[], token?: string | null): Promise<{ stdout: string; stderr: string }> {
    mkdirSync(this.options.tempDir, { recursive: true, mode: 0o700 });
    let askpassPath: string | null = null;
    try {
      const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
        HOME: this.options.gitDir,
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1"
      };
      if (token && token.trim().length > 0) {
        askpassPath = join(this.options.tempDir, `.git-askpass-${crypto.randomBytes(8).toString("hex")}.sh`);
        writeFileSync(
          askpassPath,
          `#!/bin/sh\ncase "$1" in\n  *Username*|*username*) printf '%s\\n' "git" ;;\n  *) printf '%s\\n' "$ALOHA_GIT_TOKEN" ;;\nesac\n`,
          { encoding: "utf8", mode: 0o700 }
        );
        chmodSync(askpassPath, 0o700);
        env.GIT_ASKPASS = askpassPath;
        env.ALOHA_GIT_TOKEN = token.trim();
      }
      const res = await execFileAsync(
        "git",
        [
          "--git-dir",
          this.options.gitDir,
          "--work-tree",
          this.options.workTree,
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "core.fsmonitor=false",
          "-c", "http.followRedirects=false",
          "-c", "protocol.allow=never",
          "-c", "protocol.https.allow=always",
          ...(this.options.allowLocalPathForTests && ["push","fetch"].includes(args[0]) &&
            /^(?:\/|file:\/\/)/.test(args[1]) ? ["-c","protocol.file.allow=always"] : []),
          ...args
        ],
        {
          cwd: this.options.workTree,
          timeout: 60_000,
          maxBuffer: 8 * 1024 * 1024,
          env
        }
      );
      return {
        stdout: res.stdout.trim(),
        stderr: res.stderr.trim()
      };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const scrubbed = token && token.trim() ? raw.replaceAll(token.trim(), "[REDACTED]") : raw;
      throw new Error(scrubbed);
    } finally {
      if (askpassPath && existsSync(askpassPath)) {
        rmSync(askpassPath, { force: true });
      }
    }
  }

  async push(remoteUrl: string, branch = "main", token?: string | null): Promise<GitRemoteSyncResult> {
    const cleanBranch = branch.trim() || "main";
    if (!/^[a-zA-Z0-9._/-]{1,80}$/.test(cleanBranch) || cleanBranch.includes("..")) {
      throw new Error("Invalid branch name");
    }
    await this.assertSafeRemote(remoteUrl);
    const { stdout: headSha } = await this.runGitWithToken(["rev-parse", "HEAD"]);
    const res = await this.runGitWithToken(["push", remoteUrl, `HEAD:refs/heads/${cleanBranch}`], token);
    const detail = (res.stderr || res.stdout || "Pushed successfully").slice(0, 240);
    return {
      ok: true,
      action: "push",
      branch: cleanBranch,
      summary: detail,
      headSha
    };
  }

  async fetchToWorktree(remoteUrl: string, branch = "main", token?: string | null): Promise<{
    fetchedSha: string;
    changed: boolean;
  }> {
    const cleanBranch = branch.trim() || "main";
    if (!/^[a-zA-Z0-9._/-]{1,80}$/.test(cleanBranch) || cleanBranch.includes("..")) {
      throw new Error("Invalid branch name");
    }
    await this.assertSafeRemote(remoteUrl);
    const { stdout: beforeSha } = await this.runGitWithToken(["rev-parse", "HEAD"]);
    await this.runGitWithToken(["fetch", remoteUrl, `refs/heads/${cleanBranch}:refs/remotes/aloha_sync/${cleanBranch}`], token);
    const { stdout: fetchedSha } = await this.runGitWithToken(["rev-parse", `refs/remotes/aloha_sync/${cleanBranch}`]);
    if (fetchedSha === beforeSha) {
      return { fetchedSha, changed: false };
    }
    // Restore files from fetched commit into worktree (preserving data/, uploads/, .aloha-agents.log)
    // Caller must run LuaGate + TimeMachine checkpoint before publishing.
    await this.runGitWithToken(["clean", "-fd", "-e", "data/", "-e", "uploads/", "-e", ".aloha-agents.log"]);
    await this.runGitWithToken(["restore", "--source", fetchedSha, "--worktree", "--", "."]);
    return { fetchedSha, changed: true };
  }
}
