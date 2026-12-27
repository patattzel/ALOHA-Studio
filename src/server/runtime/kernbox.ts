import { runGuest } from "./guest.js";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, constants, copyFileSync, mkdirSync, mkdtempSync, openSync, closeSync, fstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ssrfSafeFetch } from "../security/ssrf.js";

export class CheckFailure extends Error {}

const exec = promisify(execFile);
const guest = `set -eu
cd /work
mkdir /tmp/check
base64 -d bundle.b64 > /tmp/bundle.tar.gz
echo 'DIGEST  /tmp/bundle.tar.gz' | sha256sum -c -
cd /tmp/check
tar xzf /tmp/bundle.tar.gz
tar xzf runtime.tar.gz
mkdir -p /lib
cp -a tools/lib/. /lib/
export PATH=/tmp/check/tools/usr/bin:/bin:/usr/bin
export LD_LIBRARY_PATH=/tmp/check/tools/usr/lib
export LUA_PATH='/tmp/check/tools/?.lua;/tmp/check/src/?.lua;/tmp/check/src/?/init.lua;;'
export ALOHA_DB_PATH=/tmp/check/test.db
sqlite3 -version
luajit -v
echo ALOHA_READY
luajit tools/aloha-check.lua
verify() {
  [ "$(sqlite3 -bail test.db 'PRAGMA integrity_check; PRAGMA foreign_key_check;')" = ok ] || { echo 'SQLite integrity or foreign key failure'; exit 1; }
}
verify
if [ -f kernbox.sql ]; then sqlite3 -bail test.db < kernbox.sql; fi
if [ -f src/tests/kernbox.lua ]; then luajit src/tests/kernbox.lua; fi
verify
echo ALOHA_PASS`;

async function bundle(root: string, db: string, runtime: string) {
  const dir = mkdtempSync(join(tmpdir(), "aloha-vm-"));
  try {
    let remaining = 16 * 1024 * 1024;
    function copy(source: string, dest: string) {
      const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || (remaining -= st.size) < 0) throw Error("Invalid or oversized test bundle");
        writeFileSync(dest, readFileSync(fd));
      } finally { closeSync(fd); }
    }
    function collect(relative = "") {
      mkdirSync(join(dir, "src", relative), { recursive: true });
      for (const file of readdirSync(join(root, relative), { withFileTypes: true })) {
        if (file.name.startsWith(".") || ["data", "uploads", "static", "logs"].includes(file.name)) continue;
        const path = join(relative, file.name);
        if (file.isDirectory()) collect(path);
        else if (file.isFile() && /\.(?:et)?lua$/.test(path)) copy(join(root, path), join(dir, "src", path));
        else if (path === "tests/kernbox.sql" && file.isFile()) copy(join(root, path), join(dir, "kernbox.sql"));
      }
    }
    collect();
    copy(db, join(dir, "test.db"));
    const wal = db + "-wal";
    if (existsSync(wal)) copy(wal, join(dir, "test.db-wal"));
    copyFileSync(runtime, join(dir, "runtime.tar.gz"));
    return (await exec("tar", ["-czf", "-", "src", "runtime.tar.gz", "test.db",
      ...readdirSync(dir).filter(name => ["kernbox.sql", "test.db-wal"].includes(name))],
    { cwd: dir, env: { PATH: process.env.PATH, COPYFILE_DISABLE: "1" }, encoding: "buffer", maxBuffer: 20 * 1024 * 1024, timeout: 15000 })).stdout;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Only the Studio process owns the PAT. Neither the app nor the model chooses the endpoint.
export class Kernbox {
  private pending: string;

  constructor(private env: NodeJS.ProcessEnv, private runtime: string, private dev: boolean, studio: string) {
    this.pending = join(studio, ".kernbox-pending.json");
    const config = join(studio, "kernbox.json");
    // Cloudron can supply the pair in its private data directory. Never mix two credential sources.
    if (!env.ALOHA_KERNBOX_URL && !env.ALOHA_KERNBOX_TOKEN && existsSync(config)) {
      this.env = { ALOHA_KERNBOX_REQUIRED: "1" };
      try {
        const { url, token } = JSON.parse(readFileSync(config, "utf8"));
        if (typeof url === "string" && typeof token === "string") {
          this.env.ALOHA_KERNBOX_URL = url;
          this.env.ALOHA_KERNBOX_TOKEN = token;
        }
      } catch {
        // Keep live recovery available. The next attempted release will fail closed.
      }
    }
  }

  get enabled() {
    return Boolean(this.env.ALOHA_KERNBOX_URL || this.env.ALOHA_KERNBOX_TOKEN || this.env.ALOHA_KERNBOX_REQUIRED === "1");
  }

  private connection() {
    const token = this.env.ALOHA_KERNBOX_TOKEN;
    if (!token || !this.env.ALOHA_KERNBOX_URL) throw Error("Missing Kernbox URL or token");
    const url = new URL(this.env.ALOHA_KERNBOX_URL);
    const local = this.dev && url.hostname === "127.0.0.1" && url.protocol === "http:";
    if ((!local && url.protocol !== "https:") || url.href !== url.origin + "/") throw Error("Invalid Kernbox origin");
    return { token, url, local };
  }

  private async request(method: string, path: string, payload?: object | string) {
    const { url, token, local } = this.connection();
    const raw = typeof payload === "string";
    const res = await ssrfSafeFetch(url.origin + "/api/instances" + path, {
      method, redirect: "error", timeoutMs: 60000, maxBytes: 512 * 1024,
      headers: { authorization: "Bearer " + token, "content-type": raw ? "application/octet-stream" : "application/json" },
      body: raw ? payload : JSON.stringify(payload)
    }, local ? [url.host] : []);
    if (method === "DELETE" && res.status === 404) return {};
    if (res.status < 200 || res.status >= 300) throw Error("Kernbox " + method + " failed (HTTP " + res.status + ")");
    return res.body ? JSON.parse(res.body) : {};
  }

  // Same test contract as remote Kernbox. Only the UI fixture database is bundled.
  async runLocal(root: string, db: string) {
    if (this.enabled) throw Error("Remote Kernbox is required");
    const data = await bundle(root, db, this.runtime);
    const digest = createHash("sha256").update(data).digest("hex");
    const result = await runGuest({
      kind: "release", bundle: data.toString("base64"), script: guest.replace("DIGEST", digest)
    }, 45000);
    const log = result.stdout + "\n" + result.stderr;
    if (result.exitCode !== 0 || !result.stdout.trim().endsWith("ALOHA_PASS")) {
      const Failure = result.stdout.includes("ALOHA_READY") ? CheckFailure : Error;
      throw new Failure("Offline checks failed. " + log.slice(-1400));
    }
    return "Unkernel · LuaJIT and SQLite passed";
  }

  async run(root: string, db: string) {
    const origin = this.connection().url.origin;
    // Recover a guest left by a process restart or an interrupted DELETE.
    if (existsSync(this.pending)) {
      const last = JSON.parse(readFileSync(this.pending, "utf8"));
      if (last.origin !== origin || !/^aloha-[a-z0-9-]+$/.test(last.id)) throw Error("Check the pending Kernbox guest in Studio storage");
      await this.request("DELETE", "/" + last.id);
      rmSync(this.pending);
    }
    const data = await bundle(root, db, this.runtime);
    const digest = createHash("sha256").update(data).digest("hex");
    const name = "aloha-" + randomUUID().slice(0, 12);
    const { instance } = await this.request("POST", "", {
      name, distro: "base", computeMode: "server", network: false, sharedMount: "off",
      allowGuestShare: false, autoStart: true, keepAlive: false, autoStartOnBoot: false
    });
    if (instance?.name !== name || !/^aloha-[a-z0-9-]+$/.test(instance.id) || !instance.id.startsWith(name)) throw Error("Invalid Kernbox instance");
    const path = "/" + instance.id;
    try {
      writeFileSync(this.pending, JSON.stringify({ origin, id: instance.id }), { mode: 0o600 });
      if (instance.network !== false || instance.sharedMount !== "off" || instance.allowGuestShare !== false) {
        throw Error("Kernbox refused isolation settings");
      }
      const run = (command: string) => this.request("POST", path + "/exec", { command, shell: true, timeoutMs: 45000, autoStart: true });
      const probe = await run('test -d /run/kernbox/secrets && test -z "$(ls -A /run/kernbox/secrets)"');
      if (probe.exitCode !== 0 || probe.timedOut || probe.stderr) throw Error("Use a dedicated Kernbox account without secrets");
      await this.request("PUT", path + "/files/upload?path=bundle.b64", data.toString("base64"));
      const result = await run("env -i PATH=/bin:/usr/bin /bin/sh <<'ALOHA_END'\n" + guest.replace("DIGEST", digest) + "\nALOHA_END");
      const log = String(result.stdout || "") + "\n" + String(result.stderr || "");
      if (result.exitCode !== 0 || result.timedOut || result.truncated || !result.stdout?.trim().endsWith("ALOHA_PASS")) {
        const Failure = log.includes("ALOHA_READY") ? CheckFailure : Error;
        throw new Failure("Kernbox checks failed. " + log.slice(-1400));
      }
      return log.trim().slice(-1000);
    } finally {
      await this.request("DELETE", path);
      rmSync(this.pending, { force: true });
    }
  }
}
