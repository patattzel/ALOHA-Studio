import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firefox } from "playwright-core";
import { createAlohaPlatform } from "../src/server/index.js";
import { Quality, difference } from "../src/server/quality.js";
import { EventsDb } from "../src/server/db/events-db.js";

test("A separate project policy protects owner decisions, limits and MCP credentials", () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-policy-"));
  const db = new EventsDb(join(root, "studio.db"));
  try {
    const q = new Quality(db);
    const original = q.preferences();
    assert.throws(() => q.save({ ...original, repairLimit: 9 }));
    q.save({ ...original, dailyCalls: 1, notes: { ...original.notes, DECISIONS: "One seat per person" } });
    assert.throws(() => q.save(original), /Reload/);
    writeFileSync(
      join(root, "project-notes.json"),
      JSON.stringify({ DECISIONS: "Replace the rule", PROJECT: "Astronomy" })
    );
    q.remember(root, "0123456", "Add registration");
    assert.equal(q.state().preferences.notes.DECISIONS, "One seat per person");
    assert.match(q.memory(), /Astronomy/);
    q.reserveCall();
    assert.throws(() => new Quality(db).reserveCall(), /limit/);
    const key = q.rotate(true);
    assert(key && q.authorized("Bearer " + key));
    assert.doesNotMatch(JSON.stringify(q.state()), new RegExp(key));
    q.rotate(true);
    assert(!q.authorized("Bearer " + key));
    const dark = Buffer.alloc(3072).toString("base64");
    assert.equal(difference(dark, dark), 0);
    assert.equal(difference(dark, Buffer.alloc(3072, 255).toString("base64")), 100);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Existing site replays live code offline, compares the draft and exposes only scoped MCP tools", async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-q-"));
  const opts = { dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0 };
  let platform = await createAlohaPlatform(opts);
  const browser = await firefox.launch();
  try {
    const cfg = platform.eventsDb.getSiteConfig()!;
    platform.eventsDb.saveSiteConfig({ ...cfg, onboarded: true, publishMode: "turbo" });
    const ignored = await platform.selfHeal.reportError({
      source: "nginx", route: "/favicon.ico", statusCode: 500, errorClass: "HTTP_500", message: "No icon"
    });
    assert.equal(ignored.event.id, "ignored");
    const repo = platform.timeMachine.options.appRepoDir;
    const view = join(repo, "views/index.etlua");
    const old = readFileSync(view, "utf8");
    const page = await browser.newPage({ viewport: { width: 375, height: 810 }, hasTouch: true });
    const url = platform.studioUrl;
    const mcp = url + "/_studio/mcp";
    const api = page.request;
    assert.equal((await api.get(url + "/api/quality")).status(), 401);
    assert.equal((await api.post(mcp, { data: {} })).status(), 401);
    assert.equal((await api.post(url + "/auth/dev-login", { data: { username: "owner" } })).status(), 200);
    assert.equal((await api.post(mcp, { data: {} })).status(), 401);
    const token = (
      await (await api.post(url + "/api/quality/mcp", { data: { enable: true, allowRepair: true } })).json()
    ).token;
    const headers = { Authorization: "Bearer " + token };
    assert.equal(
      (await api.post(mcp, { headers: { ...headers, Origin: "https://other.invalid" }, data: {} })).status(),
      403
    );
    const rpc = async (method: string, params: object = {}) =>
      (
        await api.post(mcp, { headers, timeout: 150000, data: { jsonrpc: "2.0", id: 1, method, params } })
      ).json();
    assert.equal(
      (await rpc("initialize", { protocolVersion: "2025-06-18" })).result.protocolVersion,
      "2025-06-18"
    );
    assert((await rpc("tools/list")).result.tools.some((t: { name: string }) => t.name === "test_draft"));
    const call = (name: string) => rpc("tools/call", { name, arguments: {} });
    assert.equal((await call("publish")).error.code, -32602);
    assert.equal((await call("repair_draft")).result.isError, true);
    if (existsSync("dist/web/index.html")) {
      await page.goto(url + "/_studio/");
      await page.tap('[data-nav-tab="settings"]');
      await page.tap("#settings-tab-tools");
      await page.tap("#project-memory > summary");
      await page.fill('[name="PROJECT"]', "Night watch");
      await page.click("#project-memory button[type=submit]");
      await page.waitForSelector("#project-memory output:has-text('Saved')");
      assert.match((await call("project_memory")).result.content[0].text, /Night watch/);
    }
    // A blocked terminal save must never reach the live server.
    platform.eventsDb.saveSiteConfig({ ...platform.eventsDb.getSiteConfig()!, liveHeld: true });
    writeFileSync(
      view,
      '<main style="background:#082030;color:white;min-height:500px"><h1>Night watch</h1><input aria-label="Name"></main>'
    );
    const tested = await call("test_draft");
    assert.equal(tested.result.isError, false, JSON.stringify(tested));
    const qa = new Quality(platform.eventsDb);
    const report = qa.latest()!;
    assert(report.passed);
    assert.equal(report.comparedTo, cfg.publishedCommitSha);
    assert.equal(report.before.length, 6);
    assert.equal(report.images.length, 6);
    assert(report.visual.some((v) => v.changed > 0));
    assert(!JSON.stringify(await call("quality_report")).includes("/9j/"));
    if (existsSync("dist/web/index.html")) {
      await page.tap('[data-nav-tab="design"]');
      await page.tap("#mob-btn-tests");
      await page.waitForSelector(".qa-images figure:last-child img");
      await page.tap(".qa-toggle button:first-child");
      assert(await page.locator(".qa-images figure:first-child").isVisible());
      assert(!await page.locator(".qa-images figure:last-child").isVisible());
      assert.equal(await page.locator(".qa-images img").count(), 2);
      await page.tap('#quality-report [data-width="320"]');
      assert.equal(await page.locator(".tests-scroll").evaluate((el) => el.scrollWidth - el.clientWidth), 0);
    }
    assert.doesNotMatch(await (await fetch(platform.liveUrl)).text(), /Night watch/);
    const baseline = qa.baseline()!;
    qa.save({ ...qa.preferences(), protectFlows: true });
    assert.throws(() => qa.compare(qa.begin("example"), { pages: [], images: [] }), /Protected workflows/);
    assert.deepEqual(qa.baseline(), baseline);
    const editorHeaders: Record<string,string> = {};
    if (existsSync("dist/web/index.html")) {
      assert.equal((await api.post(url + "/api/quality/mcp", { data: { enable: false } })).status(), 403);
      editorHeaders["x-aloha-tab"] = (await page.locator('meta[name="aloha-tab"]').getAttribute("content"))!;
    }
    assert.equal((await api.post(url + "/api/quality/mcp", { headers: editorHeaders, data: { enable: false } })).status(), 200);
    assert.equal((await api.post(mcp, { headers, data: {} })).status(), 401);
    writeFileSync(view, old);
    await platform.stop();
    platform = await createAlohaPlatform(opts);
    const restored = new Quality(platform.eventsDb);
    assert.equal(restored.latest()?.tree, report.tree);
    assert.equal(restored.preferences().protectFlows, true);
    assert(!restored.authorized(headers.Authorization));
    assert.equal(platform.eventsDb.getSiteConfig()?.publishedCommitSha, cfg.publishedCommitSha);
  } finally {
    await browser.close();
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
