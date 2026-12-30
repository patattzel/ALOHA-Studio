import { guestAgents, type GuestAgent } from "../../shared/guest-agents.js";
import { prepareGuestTool } from "./guest-tools.js";
import { fork } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RuntimeTerminalSpec, TerminalHandle, TerminalSessionHandlers } from "./launcher.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const script = join(root, "scripts/guest.mjs");
const vendor = join(root, "vendor");
export const guestAvailable = () => existsSync(join(vendor, "alpine.erofs")) && existsSync(join(vendor, "kernbox-runtime.tar.gz"));
type Files = [string, Buffer][];
type Job = {kind:"release"; bundle:string; script:string} | {kind:"check"; files:Files; script:string};
type Result = {exitCode:number; stdout:string; stderr:string};
const maximum = 4 * 1024 * 1024;

export const sourceName = (name: string) => /^[a-z0-9_-][a-z0-9_. -]{0,119}$/i.test(name) &&
  !/^(data|uploads|vendor|node_modules|logs|secrets?|credentials?|backups?|cache|private|config\.local)(\.|$)/i.test(name);
// Imported SVGs are media, excluded from both source snapshots and model edits.
export const sourceType = (path: string) => !/^static\/migrated\//i.test(path) && (/\.(?:lua|etlua|css|js|mjs|html|sql|md|svg)$/i.test(path) ||
  ["project-notes.json", "ui-checks.json"].includes(path));

// Snapshot source only. On Cloudron, pin each parent directory while reading its
// children so a concurrent rename cannot redirect us into a different tree.
export function sourceFiles(directory: string): Files {
  let total = 0, entries = 0;
  const files: Files = [];
  const visit = (dir: string, relative: string, depth: number) => {
    if (depth > 12) throw Error("Source tree too deep for the sandbox");
    const descriptor = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const parent = process.platform === "linux" ? "/proc/self/fd/" + descriptor : dir;
      for (const entry of readdirSync(parent, {withFileTypes:true})) {
        if (++entries > 4096) throw Error("Too many sandbox entries");
        const name = entry.name;
        if (!sourceName(name)) continue;
        const path = relative + name;
        const full = join(parent, name);
        if (entry.isDirectory()) visit(full, path + "/", depth + 1);
        else if (entry.isFile() && sourceType(path)) {
          const fd = openSync(full, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
          try {
            const st = fstatSync(fd);
            if (!st.isFile() || st.nlink !== 1) continue;
            if ((total += st.size) > maximum || files.length >= 512) throw Error("Sandbox source limit exceeded (512 files / 4 MiB)");
            const bytes = Buffer.alloc(st.size);
            if (readSync(fd, bytes) !== st.size) throw Error("Draft changed while loading sandbox");
            files.push([path, bytes]);
          } finally { closeSync(fd); }
        }
      }
    } finally { closeSync(descriptor); }
  };
  visit(directory, "", 0);
  return files;
}

function launch(dir?: string) {
  if (!guestAvailable()) throw Error("Guest files missing. Build the Studio runtime first.");
  const child = fork(script, [], {
    cwd: root, serialization: "advanced", silent: true,
    env: {PATH:"/usr/bin:/bin", HOME:"/tmp"},
    execArgv: ["--max-old-space-size=128", "--permission",
      "--allow-fs-read=" + script,
      "--allow-fs-read=" + join(root,"scripts/guest-network.mjs"),
      ...(dir ? ["--allow-fs-read=" + join(root,"scripts/guest-edit.sh"), "--allow-fs-read=" + dir + "/"] : []),
      "--allow-fs-read=" + join(root,"node_modules") + "/",
      "--allow-fs-read=" + vendor + "/"]
  });
  // Protocol messages travel over IPC. Never let diagnostic pipes stall
  // the isolated worker, or retain raw guest diagnostics in Studio.
  child.stdout?.resume();
  child.stderr?.resume();
  return child;
}

let jobActive = false;
let terminalActive = false;
export async function runGuest(job: Job, timeout = 20_000): Promise<Result> {
  if (jobActive) throw Error("Another sandbox check is running. Retry shortly.");
  jobActive = true;
  try {
    const child = launch();
    return await new Promise<Result>((resolve, reject) => {
      let result: Result | undefined;
      let error = "Sandbox stopped before completing the check";
      const timer = setTimeout(() => {
        error = "Sandbox timed out";
        child.kill("SIGKILL");
      }, timeout);
      child.on("error", err => { error = err.message; });
      child.on("message", (msg: Result & {type:string; message:string}) => {
        if (msg.type === "result") result = {stdout:msg.stdout, stderr:msg.stderr, exitCode:msg.exitCode};
        if (msg.type === "failure") error = msg.message;
      });
      child.on("close", code => {
        clearTimeout(timer);
        if (result && code === 0) resolve(result);
        else reject(Error(error));
      });
      const failed = () => { error = "Sandbox input failed"; child.kill("SIGKILL"); };
      try { child.send(job, err => { if (err) failed(); }); }
      catch { failed(); }
    });
  } finally { jobActive = false; }
}

export function checkInGuest(directory: string, command: string) {
  if (!command.trim() || command.length > 4096 || command.includes("\0")) throw Error("Invalid sandbox command");
  return runGuest({kind:"check", files:sourceFiles(directory), script:command});
}

// Node accounts for the current process's memory constraints, including
// Linux cgroups. Reserve space for the worker's JS heap and host overhead.
export function assertGuestCapacity(memoryMiB: number, available = process.availableMemory()) {
  const minimum = memoryMiB + 160;
  if (available < minimum * 1024 * 1024)
    throw Error("Not enough memory for this guest. Free at least " + minimum + " MiB or raise the app memory limit.");
}

export async function openGuest(spec: RuntimeTerminalSpec, handlers: TerminalSessionHandlers,
    idleMs = 300_000, tool?: {name:GuestAgent; cache:string; privacy?:string}): Promise<TerminalHandle> {
  if (terminalActive) throw Error("A guest is already running. Close the other guest tab first.");
  terminalActive = true;
  let agent: (typeof guestAgents)[GuestAgent] & {name:GuestAgent;dir:string} | undefined;
  let child, files;
  try {
    if (tool) {
      assertGuestCapacity(guestAgents[tool.name].memory);
      const dir = await prepareGuestTool(tool.cache,tool.name);
      agent = {...guestAgents[tool.name], name:tool.name, dir};
    }
    files = sourceFiles(spec.cwd);
    if (agent) assertGuestCapacity(agent.memory);
    child = launch(agent?.dir);
  } catch (error) {
    terminalActive = false;
    throw error;
  }
  return new Promise((resolve, reject) => {
    let pending: ((data:Buffer, error?:string) => void) | undefined;
    let ready = false, closing = false, failure = "Could not start Linux guest";
    let quota = 0;
    const interval = setInterval(() => { quota = 0; }, 1000);
    const stop = (reason?: string) => {
      if (closing) return;
      closing = true;
      if (reason) failure = reason;
      if (reason) handlers.onData("\r\n[" + reason + "]\r\n");
      child.kill("SIGKILL");
    };
    const boot = setTimeout(() => stop("Startup timed out"), 30000);
    let idle: NodeJS.Timeout | undefined;
    const send = (message: object) => {
      if (closing) return;
      if (!child.connected) return stop();
      try { child.send(message, err => { if (err) stop(); }); }
      catch { stop("Sandbox input failed"); }
    };
    child.on("error", err => { failure = err.message; stop(); });
    child.on("close", code => {
      terminalActive = false;
      pending?.(Buffer.alloc(0), "Session closed");
      clearInterval(interval);
      clearTimeout(boot);
      clearTimeout(idle);
      if (ready) handlers.onExit(code ?? (closing ? 0 : 1));
      else reject(Error(failure));
    });
    child.on("message", (msg: {type:"review"; message?:string; data:Buffer} | {type:"failure"|"output"|"ready"; message:string; data:string}) => {
      if (msg.type === "failure") failure = msg.message;
      if (msg.type === "review" && !closing) pending?.(msg.data,msg.message);
      if (msg.type === "ready") {
        ready = true;
        clearTimeout(boot);
        idle = setTimeout(() => stop("Session expired. Temporary files discarded."), idleMs);
        if (agent) handlers.onData(agent.label + ", Debian, " + agent.memory + " MiB, temporary home and draft copy\r\n" +
          "Sign in here: " + agent.login + "\r\n" +
          "Run " + agent.name + "-auto and describe your task. The agent chooses focused or full editing.\r\n" +
          "Run: " + agent.name + ". Review changes before leaving. 15 min input timeout.\r\n");
        else handlers.onData("Offline, Alpine Linux, 64 MiB, LuaJIT + SQLite\r\nTemporary draft copy. No network. Changes disappear on exit or after 5 min without input.\r\n");
        resolve({
          baseline: agent ? new Map(files) : undefined,
          review: !agent ? undefined : () => new Promise<Buffer>((accept,fail) => {
            if (closing || pending) return fail(Error("Guest is busy or closing"));
            idle?.refresh();
            const timer = setTimeout(() => stop("Review timed out"), 20000);
            pending = (data,error) => {
              pending = undefined;
              clearTimeout(timer);
              if (error) fail(Error(error)); else accept(data);
            };
            send({type:"review"});
          }),
          write(data) {
            if (data.length > 65536) return;
            idle?.refresh();
            send({type:"write",data});
          },
          resize(cols, rows) { send({type:"resize",cols,rows}); },
          close() { stop(); }
        });
      }
      if (msg.type === "output" && !closing) {
        if ((quota += msg.data.length) > 262144) stop("Output limit exceeded");
        else handlers.onData(msg.data);
      }
    });
    send({ kind:"terminal", agent, privacy:tool?.privacy, files, cols:spec.cols, rows:spec.rows });
  });
}
