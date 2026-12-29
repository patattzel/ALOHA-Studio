// A separate process per kernel lets the OS reclaim Wasm memory immediately.
// Offline jobs have no network. Agent shells mount only one read-only CLI package.
import { createKernel, MemoryFs, nodeFs } from "unkernel/node";
import { agentNetwork } from "./guest-network.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const vendor = name => fileURLToPath(new URL("../vendor/" + name, import.meta.url));
const send = data => new Promise((resolve, reject) =>
  process.send(data, err => err ? reject(err) : resolve()));
process.on("disconnect", () => process.exit(1));

const setup = `set -eu
mkdir -p /work
cp -R /seed/src/. /work/
tar xzf /seed/runtime.tgz -C /tmp
cd /work`;
const env = {
  PATH: "/tmp/tools/usr/bin:/bin:/usr/bin:/usr/local/bin:/sbin:/usr/sbin",
  LD_LIBRARY_PATH: "/tmp/tools/usr/lib",
  LUA_PATH: "/tmp/tools/?.lua;/work/?.lua;/work/?/init.lua;;",
  HOME: "/home/user",
  PS1: "\\033[36moffline\\033[0m \\w $ ",
  TERM: "xterm-256color"
};

// Collect from a separate process, independent of the PTY. Treat all bytes as
// untrusted, including filenames. The parent validates the snapshot again.
async function review(vm) {
  const script = `set -e
cd /work
find . -xdev -maxdepth 13 -name '.*' ! -name . -prune -o -type f -links 1 \\( -iname '*.lua' -o -iname '*.etlua' -o -iname '*.css' -o -iname '*.html' -o -iname '*.js' -o -iname '*.mjs' \\) -exec /tmp/tools/usr/bin/luajit -E /seed/review.lua {} +`;
  const task = await vm.spawn("/bin/bash", ["-c", script], {user:1000,pty:false,cwd:"/work"});
  await task.stdin.close();
  let remaining = 5 * 1024 * 1024; // 4 MiB source + bounded headers
  async function read(stream) {
    const chunks = [];
    for await (const chunk of stream) {
      if ((remaining -= chunk.length) < 0) throw Error("Review exceeds 4 MiB");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  const [data, err, end] = await Promise.all([read(task.stdout), read(task.stderr), task.ended]);
  if (err.length || end.type !== "exit" || end.code) throw Error("Could not read the guest copy.");
  return data;
}

const agentSetup = `
cp /tmp/tools/lib/ld-musl-aarch64.so.1 /lib/
echo /tmp/tools/usr/lib >/etc/ld-musl-aarch64.path
chown -R user:user /work
agent=$(cat /seed/guest-name)
case "$agent" in agy|codex|claude|gemini|opencode) ;; *) exit 1;; esac
install -m 755 /seed/guest-edit "/usr/local/bin/$agent-quick"
ln -s "$agent-quick" "/usr/local/bin/$agent-auto"
if test -x /opt/cli/node; then
  printf '%s\\n' '#!/bin/sh' 'exec /opt/cli/node /opt/cli/package/bundle/gemini.js "$@"' >/usr/local/bin/gemini
  chmod +x /usr/local/bin/gemini
fi`;
const agentEnv = {
  ...env, LD_LIBRARY_PATH:"", PATH: "/opt/cli:" + env.PATH, PS1: "isolated \\w $ ", HISTFILE: "/dev/null",
  GODEBUG:"asyncpreemptoff=1", GOMAXPROCS:"1", GOMEMLIMIT:"125MiB",
  JSC_useJIT:"false", JSC_useConcurrentGC:"false", UV_THREADPOOL_SIZE:"1",
  NODE_OPTIONS:"--max-old-space-size=200", NO_BROWSER:"true", BROWSER:"false",
  DISABLE_AUTOUPDATER:"1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1",
  OPENCODE_DISABLE_AUTOUPDATE:"true", OPENCODE_DISABLE_MODELS_FETCH:"true"
};

async function run(job) {
  const agent = job.kind === "terminal" && job.agent;
  const vm = await createKernel({
    distro: vendor(agent ? "debian.erofs" : "alpine.erofs"), worker: false,
    ...(agent ? {net:agentNetwork(agent.hosts)} : {}),
    ...(agent?.name === "agy" ? {zram:64} : {}),
    memoryMiB: agent ? agent.memory : job.kind === "release" ? 128 : 64, memoryFallbackMiB: []
  });
  try {
    const seed = new MemoryFs();
    seed.mkdirp("/src");
    if (job.kind === "release") {
      seed.writeFile("/bundle.b64", job.bundle);
      await vm.mount("/work", seed, { readOnly: true });
    } else {
      for (const [path, bytes] of job.files) {
        seed.mkdirp("/src/" + path.split("/").slice(0, -1).join("/"));
        seed.writeFile("/src/" + path, bytes);
      }
      seed.writeFile("/runtime.tgz", readFileSync(vendor("kernbox-runtime.tar.gz")));
      if (agent) {
        seed.writeFile("/guest-name",Buffer.from(agent.name));
        if (job.privacy) seed.writeFile("/studio-privacy.txt",Buffer.from(job.privacy));
        seed.writeFile("/guest-edit",readFileSync(new URL("./guest-edit.sh",import.meta.url)));
        // One LuaJIT reader per find batch. Keep raw bytes until the server
        // validates lengths, paths and UTF-8, including embedded newlines.
        seed.writeFile("/review.lua", Buffer.from(`for _, path in ipairs(arg) do
  local file = assert(io.open(path, "rb"))
  local length = assert(file:seek("end"))
  assert(length <= 4194304)
  assert(file:seek("set"))
  local bytes, err = file:read(length + 1)
  assert(not err, err)
  bytes = bytes or ""
  assert(file:close())
  assert(#bytes == length)
  assert(io.write(path, string.char(0), #bytes, string.char(0), bytes))
end`));
      }
      await vm.mount("/seed", seed, { readOnly: true });
      if (agent) await vm.mount("/opt/cli", nodeFs(agent.dir), {readOnly:true});
      const init = await vm.exec("/bin/sh", ["-c", setup + (agent ? agentSetup : "")], { user: 0, timeout: 10000 });
      if (init.exitCode !== 0) throw Error("Guest initialization failed: " + init.stderr.slice(-200));
    }

    if (job.kind === "terminal") {
      const tty = await vm.spawn(agent ? "/bin/bash" : "/bin/sh", agent ? ["--norc","-i"] : ["-i"], {
        user: agent ? 1000 : 0, cwd: "/work", env: agent ? agentEnv : env, cols: job.cols, rows: job.rows
      });
      process.on("message", msg => {
        if (msg.type === "review" && agent) {
          void review(vm).then(data => send({type:"review",data}), err => send({type:"review",message:err.message}));
        }
        if (msg.type === "write") void tty.write(msg.data).catch(() => {});
        if (msg.type === "resize") tty.resize(msg.cols, msg.rows);
      });
      await send({ type: "ready" });
      const decoder = new TextDecoder();
      for await (const bytes of tty.output) await send({ type: "output", data: decoder.decode(bytes, {stream:true}) });
      return tty.exitCode ?? 0;
    }

    const task = await vm.spawn("/bin/sh", ["-c", job.script], {
      user: 0, pty: false, env: job.kind === "release" ? { PATH: "/bin:/usr/bin" } : env,
      cwd: "/work"
    });
    await task.stdin.close();
    let remaining = 65536;
    async function read(stream) {
      const chunks = [];
      for await (const bytes of stream) {
        if ((remaining -= bytes.length) < 0) throw Error("Guest output exceeds 64 KiB");
        chunks.push(bytes);
      }
      return Buffer.concat(chunks).toString("utf8");
    }
    const [stdout, stderr, end] = await Promise.all([read(task.stdout), read(task.stderr), task.ended]);
    await send({ type: "result", stdout, stderr, exitCode: end.type === "exit" ? end.code : 1 });
    return 0;
  } finally {
    await vm.stop();
  }
}
process.once("message", job => {
  run(job).then(code => process.exit(code), async error => {
    await send({ type: "failure", message: String(error.message).slice(-400) });
    process.exit(1);
  });
});
