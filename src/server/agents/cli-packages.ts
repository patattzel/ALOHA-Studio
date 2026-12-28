import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, createWriteStream, existsSync, lstatSync, realpathSync, unlinkSync } from "node:fs";
import { join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { CliToolDefinition } from "./cli-adapters.js";

const exec = promisify(execFile);
export const stableVersion = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
export interface Release { version: string; url?: string; sha512?: string }

export async function latestRelease(tool: CliToolDefinition): Promise<Release> {
  const agy = tool.installMethod === "agy-script";
  const url = agy
    ? "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json"
    : "https://registry.npmjs.org/" + tool.npmPackage!.replace("/", "%2f") + "/latest";
  const result = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!result.ok) throw Error("Version check failed (HTTP " + result.status + ").");
  const data = await result.json() as Release;
  if (typeof data.version !== "string" || !stableVersion.test(data.version)) throw Error("Invalid stable version.");
  if (!agy) return { version: data.version };
  if (!data.url || !data.sha512 || !/^[a-f0-9]{128}$/.test(data.sha512) ||
      new URL(data.url).origin !== "https://storage.googleapis.com" ||
      !new URL(data.url).pathname.startsWith("/antigravity-public/antigravity-cli/")) {
    throw Error("Invalid Antigravity manifest.");
  }
  return { version: data.version, url: data.url, sha512: data.sha512 };
}

// Build into a fresh, Studio-owned prefix. No existing package is unlinked or
// modified and the install process never sees account credentials or app code.
export async function preparePackage(tool: CliToolDefinition, release: Release, dir: string): Promise<string> {
  if (!stableVersion.test(release.version)) throw Error("Expected an exact stable version.");
  const env = {
    PATH: process.env.PATH, HOME: dir, TMPDIR: dir, NPM_CONFIG_CACHE: join(dir, ".cache"),
    HTTPS_PROXY: process.env.HTTPS_PROXY, HTTP_PROXY: process.env.HTTP_PROXY,
    NO_PROXY: process.env.NO_PROXY, NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS
  };
  if (tool.installMethod === "agy-script") {
    if (process.platform !== "linux" || process.arch !== "x64" || !release.url || !release.sha512)
      throw Error("Use the latest Linux x64 build or a saved Antigravity version.");
    const archive = await verifiedArchive(release.url, release.sha512, dir);
    await exec("tar", ["-xzf", archive, "--no-same-owner", "antigravity"], { cwd: dir, env, timeout: 60000 });
    unlinkSync(archive);
    const binary = join(dir, "antigravity");
    if (!lstatSync(binary).isFile()) throw Error("Invalid Antigravity archive.");
    chmodSync(binary, 0o755);
    return binary;
  }
  // npm checks registry integrity. Do not allow package lifecycle scripts.
  await exec("/bin/sh", ["-c", 'umask 022 && exec npm "$@"', "npm", "install", "--ignore-scripts",
    "--no-audit", "--no-fund", "--prefix", dir, tool.npmPackage + "@" + release.version],
    { cwd: dir, env, timeout: 180000 });
  const native = tool.id === "opencode"
    ? join(dir, "node_modules", "opencode-linux-" + process.arch + (process.arch === "x64" ? "-baseline" : ""), "bin/opencode")
    : join(dir, "node_modules", "@anthropic-ai", "claude-code-linux-" + process.arch, "claude");
  const path = realpathSync((tool.id === "claude-code" || tool.id === "opencode") && existsSync(native)
    ? native : join(dir, "node_modules", ".bin", tool.binaryName));
  if (!path.startsWith(realpathSync(dir) + sep) || !lstatSync(path).isFile()) throw Error("Invalid CLI executable.");
  return path;
}

export async function verifiedArchive(url: string, sha512: string, dir: string) {
  const resp = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(180000) });
  if (!resp.ok || !resp.body) throw Error("CLI download failed.");
  const archive = join(dir, "download.tgz");
  const hash = createHash("sha512");
  let bytes = 0;
  async function* verify() {
    const reader = resp.body!.getReader();
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      bytes += chunk.length;
      if (bytes > 512 * 1024 * 1024) throw Error("CLI download too large.");
      hash.update(chunk);
      yield chunk;
    }
  }
  await pipeline(verify(), createWriteStream(archive, { flags: "wx", mode: 0o600 }));
  if (hash.digest("hex") !== sha512) throw Error("CLI checksum mismatch.");
  return archive;
}
