import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { firefoxTimeoutMs } from "../src/server/index.js";
import { planFor } from "../src/server/quality.js";

test("Firefox budgets the saved journeys for each SQLite and PostgreSQL run", t => {
  const root = mkdtempSync(join(tmpdir(), "aloha-journeys-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(firefoxTimeoutMs(planFor(root)), 120_000);
  for (const [count, budget] of [[1, 120_000], [3, 120_000], [4, 140_000], [9, 240_000], [10, 260_000]]) {
    const journeys = Array.from({ length: count }, (_, i) => ({ path: i ? "/page-" + i : "/" }));
    writeFileSync(join(root, "ui-checks.json"), JSON.stringify(journeys));
    assert.equal(firefoxTimeoutMs(planFor(root)), budget, count + " journeys");
  }
});

test("Firefox never requests more time than the launcher allows", () => {
  assert.equal(firefoxTimeoutMs({ flows: Array(100).fill("flow") }), 300_000);
});
