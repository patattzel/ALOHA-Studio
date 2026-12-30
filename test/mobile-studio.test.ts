import test from "node:test";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { guestAgents } from "../src/shared/guest-agents.js";
import { existsSync, mkdtempSync, rmSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firefox } from "playwright-core";
import { createAlohaPlatform } from "../src/server/index.js";

test("Studio touch navigation keeps workspace, settings, status and editor inside the screen", {
  skip: !existsSync("dist/web/index.html")
}, async t => {
  const root = mkdtempSync(join(tmpdir(), "aloha-mobile-"));
  // Guest imports must also reach History on a filesystem without recursive events.
  const watcher = t.mock.method(fs, "watch", () => { throw Error("No filesystem events"); });
  syncBuiltinESMExports();
  const platform = await createAlohaPlatform({
    dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0
  }).finally(() => {
    watcher.mock.restore();
    syncBuiltinESMExports();
  });
  const browser = await firefox.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true });
    page.setDefaultTimeout(10000);
    const inside = async (selector: string) => {
      // Query and measure in one browser task so a re-render cannot detach the nodes.
      const issues = await page.evaluate(selectors => selectors.split(", ").flatMap(part => {
        const nodes = Array.from(document.querySelectorAll(part));
        if (!nodes.length) return [part + " missing"];
        return nodes.flatMap(node => {
          const { x, y, width, height, right, bottom } = node.getBoundingClientRect();
          if (width && height && x >= -1 && y >= -1 && right <= innerWidth + 1 && bottom <= innerHeight + 1) return [];
          return [JSON.stringify({ part, x, y, width, height })];
        });
      }), selector);
      assert.deepEqual(issues, [], selector);
    };
    const login = await page.request.post(platform.studioUrl + "/auth/dev-login", { data: { username: "owner" } });
    assert.equal(login.status(), 200);
    await page.goto(platform.studioUrl + "/_studio/");
    await page.waitForSelector("#chat-input");
    assert.equal(await page.locator("#workbench-xterm .xterm").count(),0);
    await page.tap("#btn-setup");
    await page.waitForSelector("#ob-skip-btn");
    await inside(".modal-dialog, #ob-skip-btn, #ob-next-btn");
    await page.tap("#ob-skip-btn");
    for (const [width, height] of [[320, 568], [390, 844], [430, 390], [844, 390], [932, 430]]) {
      await page.setViewportSize({ width, height });
      await page.tap("#mob-btn-chat");
      await inside("#chat-input, #toggle-terminal, #chat-send-btn");
      await page.tap("#toggle-terminal");
      if (await page.isVisible("#btn-wb-connect")) {
        await inside("#btn-wb-isolate, #btn-wb-sandbox, #btn-wb-connect");
        await page.tap("#btn-wb-connect");
      }
      await inside(".nav-tab, .wb-key-btn, .wb-chip, #workbench-xterm, #btn-publish");
      assert.equal(await page.locator("#workbench-pane").evaluate(el => el.clientWidth), width);
      await page.tap("#mob-btn-preview");
      await inside(".preview-toolbar, #preview-iframe, #btn-open-appearance");
      assert.equal(await page.locator("#preview-iframe").evaluate(el => el.clientWidth), width);
      assert.equal(await page.locator("#workbench-pane").isVisible(), false);
      await page.tap("#mob-btn-tests");
      await inside("#quality-report, .tests-head [data-check=test], #mob-btn-tests, #mob-btn-chat, #mob-btn-preview");
      assert.equal(await page.locator("#preview-iframe").isVisible(), false);
      assert(await page.locator("#mobile-pane-switch").evaluate(el => innerHeight - el.getBoundingClientRect().bottom < 2));
    }
    await page.tap("#mob-btn-chat");
    await page.setViewportSize({ width: 320, height: 568 });
    await page.tap("#toggle-terminal");
    await page.tap("#btn-wb-isolate");
    await page.selectOption(".guest-dialog select","codex");
    await inside(".guest-dialog, .guest-dialog select, .guest-dialog button");
    assert.equal(await page.locator(".guest-dialog option").count(),6);
    assert.match(await page.innerText(".guest-budget"),/codex login/);
    await page.click(".guest-dialog footer button:first-child");
    for (const tab of ["data", "history", "settings"]) {
      await page.tap(`[data-nav-tab="${tab}"]`);
      if (tab === "data") {
        await page.waitForSelector("#btn-refresh-data:enabled");
        await inside("#btn-refresh-data, .data-controls .subtab");
      }
      await inside(".nav-tab, .page-title");
      assert.equal(await page.locator(".scroll-page").evaluate(el => el.scrollWidth - el.clientWidth), 0, tab);
    }
    await page.tap("#btn-health-pill");
    await inside(".health-popover, #btn-health-close");
    await page.tap("#btn-site-tools");
    await page.tap("#btn-expert-toggle");
    await page.waitForSelector("#expert-file-picker:enabled");
    await inside("#expert-file-picker, #btn-save-file, #expert-code-editor, #btn-close-expert");
    await page.selectOption("#expert-file-picker", "config.lua");
    await page.waitForFunction(() => document.querySelector(".expert-editor-bar")?.textContent?.includes("config.lua"));
    await page.tap("#btn-close-expert");
    await page.tap('[data-nav-tab="design"]');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForSelector("#btn-test-draft:visible");
    if (await page.isHidden("#terminal-panel")) await page.click("#toggle-terminal");
    await inside("#workbench-pane, #preview-iframe, .nav-tab, #btn-expert-toggle, #btn-test-draft");
    if (existsSync("vendor/alpine.erofs")) {
      await page.click("#btn-wb-sandbox");
      await page.waitForFunction(() => document.querySelector("#workbench-xterm")?.textContent?.includes("Temporary draft copy"));
      await page.waitForSelector("#btn-wb-upload-img", {state:"hidden"});
      assert.equal((await page.innerText("#workbench-xterm")).split("Temporary draft copy").length,2);
      await page.locator("#workbench-xterm").click();
      await page.keyboard.type("uname -m");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector("#workbench-xterm")?.textContent?.includes("aarch64"));
      await page.click("#btn-wb-sandbox");
      await page.waitForSelector("#btn-wb-upload-img", {state:"visible"});
      await page.click('[data-wb-close="sandbox"]');
      await page.click('.studio-confirm [value="confirm"]');
      await page.waitForSelector('[data-wb-session="sandbox"]', {state:"detached"});
    }
    await page.click("#btn-wb-guide");
    await page.waitForSelector("#btn-close-side-drawer");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#btn-close-side-drawer", {state:"detached"});
    assert.equal(await page.evaluate(() => document.activeElement?.id), "btn-wb-guide");
    await page.route("**/health", route => route.fulfill({ json: { ok: true, openrestyPreview: false } }));
    await page.click("#btn-reload-preview");
    await page.waitForSelector("#preview-status:visible");
    assert.match(await page.innerText("#preview-status"), /Reload preview/);
    await page.unroute("**/health");
    await page.click("#btn-reload-preview");
    await page.waitForSelector("#preview-status", { state: "hidden" });
    await page.click("#btn-test-draft");
    await inside("#workbench-pane, #quality-report, #close-tests");
    await page.waitForSelector("#quality-report .qa-pass", {timeout: 90000});
    await page.click("#close-tests");
    await inside("#view-report, #preview-iframe");
    assert.equal(await page.locator("#mobile-pane-switch").isVisible(), false);
    // Applying guest edits deliberately triggers a second, automatic check.
    // Finish the manual report assertions before changing the draft.
    if (existsSync("vendor/debian.erofs")) {
      // Exercise the actual guest and approval protocol without downloading a vendor CLI.
      mkdirSync(join(root,"studio/guest-tools","agy-"+guestAgents.agy.version), {recursive:true});
      await page.click("#btn-wb-isolate");
      await page.selectOption(".guest-dialog select","agy");
      await page.click(".guest-dialog .btn-primary");
      await page.waitForFunction(() => document.querySelector("#workbench-xterm")?.textContent?.includes("isolated /work"));
      await page.locator("#workbench-xterm").click();
      // A URL in an earlier command must not take over the sign-in banner.
      await page.keyboard.type("echo https://oauth2.googleapis.com/ && echo PR'OBED'");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector("#workbench-xterm")?.textContent?.includes("PROBED"));
      const banner = page.locator("#wb-url-slot a");
      assert.equal(await banner.count(),0);
      const login = "https://accounts.google.com/o/oauth2/auth?client_id=demo&response_type=code";
      await page.keyboard.type("echo '" + login + "' && read -r");
      await page.keyboard.press("Enter");
      await banner.waitFor();
      assert.equal(await banner.getAttribute("href"),login);
      await page.keyboard.press("Enter");
      await banner.waitFor({state:"detached"});
      const liveBefore = platform.eventsDb.getSiteConfig()!.publishedCommitSha;
      await page.keyboard.type("echo 'p{}' >review.css && echo RE'ADY'");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector("#workbench-xterm")?.textContent?.includes("READY"));
      await page.click("#btn-wb-isolate");
      await page.waitForSelector(".guest-review pre");
      assert.match(await page.innerText(".guest-review pre"),/p\{\}/);
      const target = join(root,"app/repo/review.css");
      assert.equal(existsSync(target),false);
      await page.click(".guest-review .btn-primary");
      await page.getByText(/file\(s\) applied/).first().waitFor();
      assert.equal(readFileSync(target,"utf8"),"p{}\n");
      // Keeping the guest is the default. A second import can reclaim it immediately.
      await page.locator("#workbench-xterm").click();
      await page.keyboard.type("echo 'b{}' >review.css && echo SE'COND'");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector("#workbench-xterm")?.textContent?.includes("SECOND"));
      await page.click("#btn-wb-isolate");
      const closeGuest = page.getByRole("checkbox",{name:/Close guest after applying/});
      assert.equal(await closeGuest.isChecked(),false);
      await closeGuest.check();
      await page.click(".guest-review .btn-primary");
      await page.waitForSelector('[data-wb-session="guest-agy"]', {state:"detached"});
      assert.equal(readFileSync(target,"utf8"),"b{}\n");
      for (let n=0; n<180 && await platform.timeMachine.hasWorkspaceChanges(); n++) await sleep(250);
      assert.equal(await platform.timeMachine.hasWorkspaceChanges(), false, "guest edit missing from history");
      assert.equal((await platform.timeMachine.listCheckpoints(1))[0].trigger, "terminal");
      assert.equal(platform.eventsDb.getSiteConfig()!.publishedCommitSha,liveBefore);
    }
  } finally {
    await browser.close();
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
