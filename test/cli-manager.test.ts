import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliManager } from "../src/server/agents/cli-manager.js";
import { LocalDirectRuntimeBackend } from "../src/server/runtime/launcher.js";
import { preparePackage, verifiedArchive } from "../src/server/agents/cli-packages.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "aloha-update-"));
  const tools = join(root, "tools");
  const home = join(root, "home");
  const runtime = new LocalDirectRuntimeBackend(home);
  const flags = { version: "1.0.0", busy: false, fail: false, failAfter: false, race: false, checks: 0 };
  const manager = () => new CliManager({ tools, cwd: root, runtime, busy: () => flags.busy,
    latest: async () => { flags.checks++; return {version: flags.version}; },
    prepare: async (tool, release, dir) => {
      const file = join(dir, tool.binaryName);
      if (flags.race) flags.busy = true;
      writeFileSync(file, `#!/bin/sh
if [ "${flags.failAfter}" = "true" ] && [ "$(basename "$0")" = "${tool.binaryName}" ]; then exit 5; fi
if [ "$1" = --help ]; then echo Usage; exit ${flags.fail ? 1 : 0}; fi
echo "CLI ${release.version}"
`, { mode: 0o755 });
      return file;
    }
  });
  return { root, tools, home, manager, flags, runtime };
}

test("Daily checks only upgrade opted-in CLIs, preserve account home and respect pins across restarts", async () => {
  const {root, tools, home, manager, flags} = fixture();
  const id = "antigravity";
  try {
    let mgr = manager();
    const current = () => mgr.list().find(t => t.id === id)!;
    writeFileSync(join(home, "oauth-fixture"), "account");
    const bin = join(tools, "bin/agy");
    writeFileSync(bin, '#!/bin/sh\necho "0.9.0"\n', { mode: 0o755 });
    await mgr.daily();
    assert.equal(current().version, "0.9.0");
    assert.equal(current().latest, "1.0.0");
    const n = flags.checks;
    await mgr.daily();
    assert.equal(flags.checks, n);
    await mgr.act(id, "auto", true);
    await mgr.daily(Date.now() + 90000000);
    assert.equal(current().version, "1.0.0");
    assert.equal(current().previous, "0.9.0");
    await mgr.act(id, "rollback");
    mgr = manager();
    assert.equal(current().pinned, "0.9.0");
    assert.equal(current().automatic, true);
    await mgr.daily(Date.now() + 90000000);
    assert.equal(current().version, "0.9.0");
    await assert.rejects(mgr.act(id, "update"), /Unpin/);
    await mgr.act(id, "unpin");
    await mgr.act(id, "select", "1.0.0");
    assert.equal(current().pinned, "1.0.0");
    assert.ok(current().history.length >= 4);
    assert.equal(readFileSync(join(home, "oauth-fixture"), "utf8"), "account");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Failed startup, invalid versions, running jobs and mid-download activity leave the active binary intact", async () => {
  const {root, tools, manager, flags} = fixture();
  try {
    const mgr = manager();
    const id = "gemini";
    await mgr.act(id, "install");
    const bin = join(tools, "bin/gemini");
    const old = realpathSync(bin);
    flags.version = "1.1.0";
    flags.fail = true;
    await assert.rejects(mgr.act(id, "update"), /startup/);
    assert.equal(realpathSync(bin), old);
    flags.fail = false;
    flags.failAfter = true;
    await assert.rejects(mgr.act(id, "update"), /startup/);
    assert.equal(realpathSync(bin), old);
    flags.failAfter = false;
    flags.busy = true;
    await assert.rejects(mgr.act(id, "update"), /deferred/);
    flags.busy = false;
    flags.race = true;
    await assert.rejects(mgr.act(id, "update"), /deferred/);
    assert.equal(realpathSync(bin), old);
    flags.busy = flags.race = false;
    await assert.rejects(mgr.act(id, "select", "file:../x"), /stable version/);
    await mgr.act(id, "select", "1.0.9");
    assert.equal(mgr.list().find(t => t.id === id)?.pinned, "1.0.9");
    await mgr.act(id, "unpin");
    await mgr.act(id, "update");
    assert.equal(mgr.list().find(t => t.id === id)?.version, "1.1.0");
    assert.ok(existsSync(old));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Checksum mismatch rejects the downloaded agy archive before extraction", async () => {
  const {root} = fixture();
  try {
    // The installer rejects unsupported hosts before fetching. Exercise the
    // same download verification directly there, and the whole path on x64.
    if (process.platform !== "linux" || process.arch !== "x64") {
      await assert.rejects(verifiedArchive("data:text/plain,invalid", "0".repeat(128), root), /checksum mismatch/);
      assert.equal(existsSync(join(root, "antigravity")), false);
      return;
    }
    await assert.rejects(preparePackage({ id: "antigravity", name: "agy", binaryName: "agy",
      installMethod: "agy-script", supportsSubscriptionLogin: true },
      {version: "1.0.0", sha512: "0".repeat(128), url: "data:text/plain,invalid"}, root), /checksum mismatch/);
    assert.equal(existsSync(join(root, "antigravity")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("An idle persistent shell permits an update, an active terminal command delays it", async () => {
  const {root, runtime} = fixture();
  try {
    let exited = false;
    let output = "";
    const terminal = await runtime.openTerminal({command:"/bin/bash",args:["--norc","-i"],cwd:root,env:{PS1:"READY>" }},
      {onData: data => {output += data;}, onExit() { exited = true; }, onError() {}});
    const until = async (condition: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 100; i++) {
        if (await condition()) return;
        await new Promise(done => setTimeout(done, 40));
      }
      assert.fail("Terminal did not reach expected state");
    };
    await until(() => output.includes("READY>"));
    assert.equal(await runtime.terminalBusy(), false);
    terminal.write("sleep 20\r");
    await until(() => runtime.terminalBusy());
    terminal.write("\x03");
    await until(async () => !(await runtime.terminalBusy()));
    terminal.write("exit\r");
    await until(() => exited);
    terminal.close();
  } finally { await runtime.shutdown(); rmSync(root, { recursive: true, force: true }); }
});
