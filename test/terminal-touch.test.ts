import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devices, firefox, webkit } from "playwright-core";
import { createAlohaPlatform } from "../src/server/index.js";

for (const browserType of [firefox, webkit]) {
  const ios = browserType === webkit;
  test("Terminal swipe, text selection and copy in " + browserType.name(), {
    skip: !existsSync("dist/web/index.html") || (ios && !process.env.ALOHA_TEST_WEBKIT)
  }, async () => {
    const root = mkdtempSync(join(tmpdir(), "aloha-swipe-"));
    const platform = await createAlohaPlatform({ dataDir: root, runDir: join(root, "run"),
      devAuth: true, studioPort: 0, livePort: 0 });
    const browser = await browserType.launch();
    try {
      const page = await browser.newPage(ios ? devices["iPhone 13"] : { viewport: { width: 375, height: 812 }, hasTouch: true });
      page.setDefaultTimeout(8000);
      await page.addInitScript(`Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async s => document.body.dataset.copied = s }
      })`);
      await page.request.post(platform.studioUrl + "/auth/dev-login", { data: { username: "owner" } });
      await page.goto(platform.studioUrl + "/_studio/");
      await page.tap("#toggle-terminal");
      await page.tap("#btn-wb-connect");
      const area = page.locator("#workbench-xterm");
      await area.getByText("aloha", {exact:false}).first().waitFor({state:"attached"});
      await area.tap();
      await page.keyboard.type("seq 1001 1200");
      await page.keyboard.press("Enter");
      // The shell echoes "seq 1001 1200" before the scrollback exists.
      // Wait for the final output row itself, even if the PTY is slow.
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#workbench-xterm .xterm-rows > div"))
        .some(row => row.textContent?.trim() === "1200"));
      await area.evaluate(el => {
        for (const [type, y] of [["touchstart", 10], ["touchmove", 350], ["touchend", 0]] as const) {
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperty(event, "touches", { value: y ? [{clientX: 60, clientY: y}] : [] });
          el.dispatchEvent(event);
        }
      });
      await page.waitForFunction(() => !document.querySelector(".xterm-rows")?.textContent?.includes("1200"));
      await page.tap("#btn-wb-copy");
      const reader = page.locator(".terminal-reader pre");
      assert.match(await reader.innerText(), /1001\s+1002/);
      assert.ok(await reader.evaluate(el => el.scrollHeight > el.clientHeight));
      await reader.evaluate(el => {
        const range = document.createRange();
        const start = el.textContent!.indexOf("1123");
        range.setStart(el.firstChild!, start);
        range.setEnd(el.firstChild!, start + 4);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
      });
      await page.tap(".terminal-reader [data-copy]");
      assert.equal(await page.locator("body").getAttribute("data-copied"), "1123");
      await page.tap(".terminal-reader [data-all]");
      assert.match(await page.locator("body").getAttribute("data-copied") || "", /1199\s+1200/);
      await page.tap(".terminal-reader [data-done]");
      // dialog.close() queues a close event. WebKit can finish the tap before
      // that handler removes the dialog and its selection listener.
      await reader.waitFor({ state: "detached" });
    } finally {
      await browser.close();
      await platform.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
