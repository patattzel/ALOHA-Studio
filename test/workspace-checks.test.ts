import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { WorkspaceChecks } from "../src/web/workspace-checks.js";

function workspace(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const bar = { dataset: { phase: "" }, innerHTML: "", querySelector: () => null };
  const summary = { ...bar, dataset: {} };
  const notice = { textContent: "" };
  const results = { dataset: {} };
  const button = { disabled: false };
  const panel = {
    querySelector: (selector: string) => selector === ".tests-summary" ? summary :
      selector === ".tests-notice" ? notice : results
  };
  const ids = new Map<string, unknown>([["quality-report", panel], ["tests-bar", bar]]);
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { getElementById: (id: string) => ids.get(id), querySelector: () => null, querySelectorAll: () => [button] }
  });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const checks = new WorkspaceChecks(String, () => {});
  async function tick(ms = 3000) {
    t.mock.timers.tick(ms);
    await setImmediate();
  }
  return { checks, bar, notice, button, tick, remove: () => ids.delete("quality-report") };
}

test("Terminal checks recover without a completion event, including a temporary connection drop", async t => {
  const { checks, bar, notice, button, tick } = workspace(t);
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "/api/quality/status");
    if (++reads === 2) throw new TypeError("offline");
    if (reads < 43) return Response.json({ phase: "running" });
    return Response.json({ phase: "failed", date: "new", detail: "Draft timeout", repairable: true });
  });
  await checks.refresh();
  await tick();
  assert.equal(bar.dataset.phase, "running");
  assert.equal(button.disabled, true);
  assert.match(notice.textContent, /Could not load/);
  for (let i = 0; i < 41; i++) await tick();
  assert.equal(bar.dataset.phase, "failed");
  assert.match(bar.innerHTML, /Draft timeout/);
  assert.match(bar.innerHTML, /Fix with AI/);
  assert.equal(button.disabled, false);
  assert.equal(notice.textContent, "");
  await tick(60_000);
  assert.equal(reads, 43);
});

test("Status reads coalesce changes during a slow response and stop after leaving the workspace", async t => {
  const { checks, bar, tick, remove } = workspace(t);
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++reads === 2) {
      await slow;
      return Response.json({ phase: "passed" });
    }
    return Response.json({ phase: "running" });
  });
  await checks.refresh();
  await tick();
  const updates = [checks.refresh(), checks.refresh()];
  await tick(20_000);
  assert.equal(reads, 2);
  release();
  await Promise.all(updates);
  assert.equal(reads, 3);
  assert.equal(bar.dataset.phase, "running");
  remove();
  await tick();
  await tick(60_000);
  assert.equal(reads, 3);
});

test("A timed-out repair follows status only and keeps the report version on the single POST", async t => {
  const { checks, bar, notice, tick } = workspace(t);
  const posts: unknown[] = [];
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/tests/run") {
      posts.push(JSON.parse(String(init.body)));
      return new Response("Timeout", { status: 524 });
    }
    if (++reads === 1) return Response.json({ phase: "failed", date: "old", repairable: true });
    return Response.json(reads === 2 ? { phase: "running" } : { phase: "passed", date: "new" });
  });
  await checks.refresh();
  await checks.run("repair");
  assert.equal(bar.dataset.phase, "running");
  assert.equal(notice.textContent, "");
  assert.equal(reads, 2);
  await checks.run("repair");
  await tick();
  assert.equal(bar.dataset.phase, "passed");
  assert.equal(notice.textContent, "");
  assert.deepEqual(posts, [{ repair: true, expectedReport: "old" }]);
});
