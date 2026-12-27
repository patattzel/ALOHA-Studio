// A separate process per kernel lets the OS reclaim Wasm memory immediately.
// Only Studio supplies the seed. Never attach a native directory or a network.
import { createKernel, MemoryFs } from "unkernel/node";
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

async function run(job) {
  const vm = await createKernel({
    distro: vendor("alpine.erofs"), worker: false,
    memoryMiB: job.kind === "release" ? 128 : 64, memoryFallbackMiB: []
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
      await vm.mount("/seed", seed, { readOnly: true });
      const init = await vm.exec("/bin/sh", ["-c", setup], { user: 0, timeout: 10000 });
      if (init.exitCode !== 0) throw Error("Guest initialization failed: " + init.stderr.slice(-200));
    }

    if (job.kind === "terminal") {
      const tty = await vm.spawn("/bin/sh", ["-i"], {
        user: 0, cwd: "/work", env, cols: job.cols, rows: job.rows
      });
      process.on("message", msg => {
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
