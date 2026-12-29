import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { createAlohaPlatform } from "../src/server/index.js";
import { installGuides, profilePaths } from "../src/server/agents/workspace-guide.js";

const execute = promisify(execFile);

test("Native CLI profiles preserve personal rules and linked files across updates", () => {
  const home = mkdtempSync(join(tmpdir(),"aloha-home-"));
  try {
    mkdirSync(join(home, ".claude"));
    const custom = join(home, ".claude/CLAUDE.md");
    writeFileSync(custom, "# Owner rules\nKeep the header.");
    installGuides(home);
    installGuides(home);
    for (const path of profilePaths) {
      const body = readFileSync(join(home, path), "utf8");
      assert.equal(body.match(/aloha-context/g)?.length, 1);
      assert.match(body, /ACP task use only native project file tools/);
      assert.match(body, /aloha-ui --quick/);
      assert.match(body, /aloha-ui --flow/);
      for (const tool of ["status","note","ack","remember","data"]) assert.ok(body.includes("aloha-agent " + tool));
    }
    assert.ok(readFileSync(custom, "utf8").endsWith("# Owner rules\nKeep the header."));
    rmSync(custom);
    writeFileSync(join(home, "other"), "Do not touch");
    symlinkSync(join(home, "other"), custom);
    installGuides(home);
    assert.equal(readFileSync(custom, "utf8"), "Do not touch");
  } finally { rmSync(home,{recursive:true,force:true}); }
});

test("Existing app keeps its own instructions and reads private context after a restart", async () => {
  const root = mkdtempSync(join(tmpdir(),"aloha-existing-"));
  const opts = {dataDir: root, runDir:join(root,"run"), devAuth:true, studioPort:0, livePort:0};
  let p = await createAlohaPlatform(opts);
  try {
    const cwd = p.timeMachine.options.appRepoDir;
    const config = p.eventsDb.getSiteConfig()!;
    const guide = join(cwd, "AGENTS.md");
    writeFileSync(guide, "Owner rules");
    const { Quality } = await import("../src/server/quality.js");
    const q = new Quality(p.eventsDb);
    const prefs = q.preferences();
    q.save({...prefs, notes:{...prefs.notes, DESIGN:"Use teal"}});
    await p.stop();
    p = await createAlohaPlatform(opts);
    assert.equal(p.eventsDb.getSiteConfig()?.publishedCommitSha,config.publishedCommitSha);
    assert.equal(readFileSync(guide, "utf8"), "Owner rules");
    const context = JSON.parse((await execute(join(root,"tools/bin/aloha-context"), [], {cwd})).stdout);
    assert.equal(context.owner.DESIGN, "Use teal");
    assert.match(context.privacy, /Studio Insights is off/);
    assert.ok(context.files.includes("app.lua"));
    assert.ok(context.observations.ARCHITECTURE.includes("Lapis"));
    assert.ok(!context.tools.some((s:string) => s.includes("Kernbox")));
    assert.doesNotMatch(readFileSync(join(root,"agent-home/.gemini/GEMINI.md"),"utf8"), /Use teal/);
  } finally {
    await p.stop();
    rmSync(root, {recursive:true,force:true});
  }
});

test("Preview refreshes between terminal writes, one check saves the completed batch", async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-batch-"));
  const p = await createAlohaPlatform({dataDir:root,runDir:join(root,"run"),devAuth:true,studioPort:0,livePort:0});
  try {
    const tm = p.timeMachine;
    const view = join(tm.options.appRepoDir, "views/index.etlua");
    const broadcast = p.studioServer.broadcast.bind(p.studioServer);
    let previews = 0, saves = 0, checks = 0;
    p.studioServer.broadcast = event => {
      if (event.type === "preview_reload") previews++;
      if (event.type === "checkpoint") saves++;
      broadcast(event);
    };
    tm.options.checkRelease = async dir => {
      checks++;
      assert.equal(readFileSync(join(dir,"views/index.etlua"),"utf8"), "<h1>Finished</h1>");
    };
    // An unfinished template must refresh too, otherwise the last good frame hides the error.
    writeFileSync(view, "<h1>Working<% if %>");
    for (let n=0; !previews && n<50; n++) await sleep(40);
    assert.equal(previews, 1);
    await sleep(1350);
    assert.equal(checks, 0);
    writeFileSync(view, "<h1>Finished</h1>");
    for (let n=0; !saves && n<160; n++) await sleep(70);
    assert.equal(checks, 1);
    assert.equal(saves, 1);
    assert.equal(previews, 2);
    assert.equal((await tm.listCheckpoints())[0].trigger, "terminal");
    await sleep(150);
  } finally {
    await p.stop();
    rmSync(root, {recursive:true,force:true});
  }
});

test("Focused preview modes check the selected page or journey at phone and desktop widths", async () => {
  const root = mkdtempSync(join(tmpdir(),"aloha-focused-"));
  const p = await createAlohaPlatform({dataDir:root,runDir:join(root,"run"),devAuth:true,studioPort:0,livePort:0});
  try {
    const cwd = p.timeMachine.options.appRepoDir;
    const check = (...args:string[]) => execute(join(root,"tools/bin/aloha-ui"), args, {cwd});
    await p.orchestrator.withWorkspaceLock(async () => {
      writeFileSync(join(cwd,"ui-checks.json"), JSON.stringify([{path:"/missing"},{path:"/",visible:"body"}]));
      await assert.rejects(check("--flow","3"), /Select a saved/);
      await assert.rejects(check("--quick","//example.invalid"), /Expected local/);
      for (const args of [["--quick","/"],["--flow","2"]]) {
        const {stdout} = await check(...args);
        assert.deepEqual(stdout.match(/PASS \d+/g), ["PASS 390","PASS 1366"]);
      }
    });
  } finally {
    await p.stop();
    rmSync(root,{recursive:true,force:true});
  }
});
