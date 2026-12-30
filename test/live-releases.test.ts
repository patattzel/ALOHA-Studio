import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { createAlohaPlatform } from "../src/server/index.js";

test("Turbo isolates partial writes, checks a real UI before switching and recovers the published SHA", async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-release-"));
  const options = { dataDir: join(root, "data"), runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0 };
  let platform = await createAlohaPlatform(options);
  const repo = platform.timeMachine.options.appRepoDir;
  const home = async () => {
    const res = await fetch(platform.liveUrl);
    assert.equal(res.status, 200);
    return (await res.text()).split("<main")[1]?.split("<\/main>")[0] ?? "";
  };
  try {
    const config = platform.eventsDb.getSiteConfig()!;
    config.publishMode = "turbo";
    platform.eventsDb.saveSiteConfig(config);
    const orig = await home();
    assert.match(orig, /Coming <em>soon/);
    assert.doesNotMatch(orig, /Ready to Build|aloha-hero|Built with ALOHA/);
    const appPath = join(repo, "app.lua");
    const app = readFileSync(appPath, "utf8");
    writeFileSync(appPath, "local app = ");
    assert.equal(await home(), orig);
    const publish = async () => platform.timeMachine.createCheckpoint({
      subject: "test", trigger: "manual-edit", agent: "test", model: "test", costUsd: 0,
      safeMode: true, publishMode: "turbo"
    });
    writeFileSync(appPath, 'error("load failure")');
    await assert.rejects(publish(), /homepage failed/);
    assert.equal(await home(), orig);

    writeFileSync(appPath, app);
    writeFileSync(join(repo, "views/index.etlua"), '<button id="show" onclick="document.querySelector(\'#result\').hidden=false">Show</button><p hidden id="result">Ready</p>');
    const checks = join(repo, "ui-checks.json");
    writeFileSync(checks, JSON.stringify([{ path: "/", click: "#show", visible: "#result", text: "Ready" }]));
    const release = publish();
    let done = false;
    void release.then(() => done = true, () => done = true);
    let samples = 0;
    while (!done) {
      const body = await home();
      assert.ok(body === orig || body.includes('id="show"'));
      samples++;
      await sleep(30);
    }
    const cp = await release;
    assert.ok(samples > 1);
    const updated = await home();
    assert.match(updated, /id="show"/);
    assert.equal(platform.eventsDb.getSiteConfig()?.publishedCommitSha, cp.sha);

    writeFileSync(join(repo, "views/index.etlua"), '<button id="show">Broken interaction</button>');
    await assert.rejects(publish(), /UI checks failed/);
    assert.equal(await home(), updated);
    await platform.stop();
    platform = await createAlohaPlatform(options);
    assert.equal(await home(), updated);
    assert.match(readFileSync(join(repo, "views/index.etlua"), "utf8"), /Broken interaction/);
  } finally {
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("terminal writes reach Turbo only after candidate checks succeed", async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-terminal-"));
  const platform = await createAlohaPlatform({
    dataDir: join(root, "data"), runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0
  });
  try {
    const config = platform.eventsDb.getSiteConfig()!;
    platform.eventsDb.saveSiteConfig({ ...config, publishMode: "turbo" });
    const view = join(platform.timeMachine.options.appRepoDir, "views/index.etlua");
    writeFileSync(view, "<h1>Incomplete<% if %>");
    await sleep(1700);
    const response = await fetch(platform.liveUrl);
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /Incomplete/);
    writeFileSync(view, "<h1>Terminal version</h1>");
    // Six-width checks can take longer than 30s with concurrent browser suites.
    // Wait for the actual switch and report a rejected release immediately.
    const deadline = Date.now() + 90_000;
    while (platform.eventsDb.getSiteConfig()?.publishedCommitSha === config.publishedCommitSha) {
      const failed = platform.eventsDb.listActivityCards().find(c => c.runId === "terminal" && c.kind === "error");
      if (failed) assert.fail(failed.detail || failed.title);
      assert.ok(Date.now() < deadline, "Timed out waiting for the checked terminal draft to go live");
      await sleep(100);
    }
    assert.match(await (await fetch(platform.liveUrl)).text(), /Terminal version/);
    assert.equal(platform.eventsDb.getSiteConfig()?.lastGoodCommitSha, config.publishedCommitSha);
    assert.equal((await platform.timeMachine.listCheckpoints())[0].trigger, "terminal");
    await sleep(200);
  } finally {
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
