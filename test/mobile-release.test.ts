import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firefox } from "playwright-core";
import { createAlohaPlatform } from "../src/server/index.js";

test("Unconfigured existing sites block mobile defects with no test plan, VM or model", async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-small-"));
  const platform = await createAlohaPlatform({
    dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0
  });
  try {
    const tm = platform.timeMachine;
    const view = join(tm.options.appRepoDir, "views/index.etlua");
    const sha = platform.eventsDb.getSiteConfig()!.publishedCommitSha;
    assert.equal(existsSync(join(tm.options.appRepoDir, "ui-checks.json")), false);
    for (const [html, reason] of [
      ['<label class="aloha-sr-only" style="position:static;display:block;width:20px;height:20px;overflow:hidden;white-space:nowrap">An actually clipped label</label>', /text clipped/],
      ['<div style="width:360px">Too wide</div>', /320px .*Horizontal overflow/],
      ['<button style="width:12px;height:12px;padding:0">x</button>', /Touch target too small/],
      ['<div style="width:40px;overflow:hidden"><button style="width:130px">clip</button></div>', /clipped/],
      ['<button style="position:fixed;inset:0;width:80px;height:50px">hidden</button><div style="position:fixed;inset:0"></div>', /covered by/],
      ['<h2 style="position:absolute;top:2px">A title</h2><h2 style="position:absolute;top:2px">Other title</h2>', /text overlaps/],
      ['<nav><a href="/missing">Missing</a></nav>', /320px .*missing/]
    ] as const) {
      await platform.orchestrator.withWorkspaceLock(async () => {
        writeFileSync(view, html);
        await assert.rejects(tm.createCheckpoint({ subject: "bad", safeMode: true, publishMode: "turbo",
          trigger: "manual-edit", agent: "test", model: "", costUsd: 0 }), reason);
      });
      assert.equal(platform.eventsDb.getSiteConfig()!.publishedCommitSha, sha);
      assert.equal((await fetch(platform.liveUrl)).status, 200);
    }
  } finally {
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("History holds a live version across Turbo edits, manual selection, restart and release", {
  skip: !existsSync("dist/web/index.html")
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-hold-"));
  const opts = { dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0 };
  let platform = await createAlohaPlatform(opts);
  const browser = await firefox.launch();
  const view = join(platform.timeMachine.options.appRepoDir, "views/index.etlua");
  const cfg = () => platform.eventsDb.getSiteConfig()!;
  const edit = (text: string) => platform.orchestrator.withWorkspaceLock(() =>
    platform.timeMachine.writeRepoFileChecked({
      relPath: "views/index.etlua", content: "<h1>" + text + "</h1>", safeMode: true, publishMode: "turbo"
    }));
  const live = async () => (await fetch(platform.liveUrl)).text();
  try {
    platform.eventsDb.saveSiteConfig({ ...cfg(), onboarded: true, publishMode: "turbo" });
    const first = cfg().publishedCommitSha!;
    const second = await edit("Version two");
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true });
    page.setDefaultTimeout(40000);
    const login = async () => {
      const auth = await page.request.post(platform.studioUrl + "/auth/dev-login", { data: { username: "owner" } });
      assert.equal(auth.status(), 200);
      await page.goto(platform.studioUrl + "/_studio/");
      await page.tap('[data-nav-tab="history"]');
    };
    await login();
    await page.tap('[data-restore-sha="' + second.sha + '"]');
    const prompt = page.waitForEvent("dialog");
    const click = page.tap("#btn-restore-full");
    const dialog = await prompt;
    const warning = dialog.message();
    await dialog.dismiss();
    await click;
    assert.match(warning, /database.*Later changes will be lost/);
    assert.equal(await page.locator("#btn-restore-full").isEnabled(), true);
    await page.tap("#btn-modal-cancel");
    page.on("dialog", dialog => void dialog.accept());
    await page.tap("#btn-hold");
    await page.waitForSelector("#btn-held");
    assert.equal(cfg().liveHeld, true);
    assert.equal(cfg().publishedCommitSha, second.sha);
    const third = await edit("Still a draft");
    assert.equal(third.isPublished, false);
    assert.match(await live(), /Version two/);
    assert.equal((await page.request.post(platform.studioUrl + "/api/publish", { headers:{"x-aloha-tab":(await page.locator('meta[name="aloha-tab"]').getAttribute("content"))!}, data: {} })).status(), 400);
    assert.equal((await page.request.post(platform.studioUrl + "/api/restore", {
      headers:{"x-aloha-tab":(await page.locator('meta[name="aloha-tab"]').getAttribute("content"))!}, data: { mode: "code_and_data", sha: first }
    })).status(), 400);
    const db = new DatabaseSync(platform.timeMachine.options.appDbPath);
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec("CREATE TABLE intact(v TEXT); INSERT INTO intact VALUES ('kept')");
    } finally {
      db.close();
    }
    await page.tap('[data-live-sha="' + first + '"]');
    await page.waitForFunction(sha => document.querySelector(".live-control")?.textContent?.includes(sha), first.slice(0, 7));
    assert.equal(cfg().publishedCommitSha, first);
    assert.doesNotMatch(await live(), /Version two|Still a draft/);
    assert.match(readFileSync(view, "utf8"), /Still a draft/);
    assert.equal((await platform.timeMachine.listCheckpoints())[0].sha, third.sha);
    assert.equal(await page.locator(".scroll-page").evaluate(el => el.scrollWidth - el.clientWidth), 0);
    await page.close();
    await platform.stop();
    platform = await createAlohaPlatform(opts);
    assert.equal(cfg().liveHeld, true);
    assert.equal(cfg().publishedCommitSha, first);
    assert.doesNotMatch(await live(), /Still a draft/);
    const check = new DatabaseSync(platform.timeMachine.options.appDbPath);
    try {
      // Match the application's wait for a transient lock during restart.
      check.exec("PRAGMA busy_timeout = 5000");
      assert.equal(check.prepare("SELECT v FROM intact").get()?.v, "kept");
    } finally {
      check.close();
    }
    const api = await browser.newContext();
    await api.request.post(platform.studioUrl + "/auth/dev-login", { data: { username: "owner" } });
    const release = (expectedLiveSha: string) => api.request.post(platform.studioUrl + "/api/publish", {
      data: { sha: first, hold: false, expectedLiveSha }
    });
    assert.equal((await release(second.sha)).status(), 400);
    assert.equal((await release(first)).status(), 200);
    assert.equal(cfg().liveHeld, false);
    assert.equal(cfg().publishedCommitSha, first);
    assert.equal((await edit("After release")).isPublished, true);
    assert.match(await live(), /After release/);
  } finally {
    await browser.close();
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("A CLI edit during preflight is checked again even when the preview stops loading", async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-recheck-"));
  const platform = await createAlohaPlatform({
    dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0
  });
  const tm = platform.timeMachine;
  const current = platform.eventsDb.getSiteConfig()!;
  const app = join(tm.options.appRepoDir, "app.lua");
  const original = readFileSync(app, "utf8");
  const check = tm.options.checkRelease!;
  let runs = 0;
  const { Quality } = await import("../src/server/quality.js");
  const qa = new Quality(platform.eventsDb);
  try {
    tm.options.checkRelease = async (dir, tree) => {
      if (++runs === 1) {
        writeFileSync(app, 'error("Draft is not ready")');
        await new Promise(resolve => setTimeout(resolve, 1800));
        return;
      }
      await check(dir, tree);
    };
    writeFileSync(app, original + "\n-- first edit\n");
    const end = Date.now() + 90000;
    while (Date.now() < end && !qa.latest()?.summary.includes("homepage failed")) {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.equal(runs, 2);
    assert.match(qa.latest()!.summary, /homepage failed/);
    assert.equal(platform.eventsDb.getSiteConfig()?.publishedCommitSha, current.publishedCommitSha);
    assert.equal((await fetch(platform.liveUrl)).status, 200);
  } finally {
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
