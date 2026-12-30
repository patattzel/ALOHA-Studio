import assert from "node:assert/strict";
import test from "node:test";
import type { MigrationCheck } from "../src/shared/migration.js";
import { migrationStages } from "../src/server/agents/migration-plan.js";

const routes: MigrationCheck[] = ["/", "/catalog", "/request", "/help"].map(path => ({ path, schemas: [] }));

test("Only a detected timing field adds a submission delay and a two-step success check", () => {
  const plan = migrationStages([...routes, { ...routes[2], trap: true, trapTiming: true }]);
  assert.equal(plan.length, routes.length + 3);
  const pages = plan.filter(step => step.page);
  assert.deepEqual(pages.filter(step => step.instruction.includes("form_start")).map(step => step.page), ["/request"]);
  assert.match(pages[2].instruction, /after the empty offscreen trap.*hidden form_start.*epoch milliseconds/i);
  const storage = plan.at(-2)!.instruction;
  assert.match(storage, /reject premature posts server-side/i);
  assert.match(storage, /FormData first.*prevent duplicates.*remaining time.*sending once/);
  assert.match(storage, /immediate rejection/i);
  const checks = plan.at(-1)!.instruction;
  const steps = Array.from(checks.matchAll(/\{"visible":"[^"]+"\}/g), match => JSON.parse(match[0]));
  assert.deepEqual(steps, [{ visible: "#form-progress, #form-success" }, { visible: "#form-success" }]);
  const untimed = migrationStages(routes.map(route => ({ ...route, trap: true })));
  for (const step of untimed) assert.doesNotMatch(step.instruction, /form_start|remaining time|form-progress/);
});

test("Form stages cover server validation and transferable data before the browser checks", () => {
  const plan = migrationStages(routes);
  const storage = plan.at(-2)!.instruction;
  assert.match(storage, /_csrf.*consent.*before any write or notification/);
  assert.match(storage, /SQLite and PostgreSQL.*SQL NULL/);
  assert.ok(storage.includes("!%Y-%m-%dT%H:%M:%SZ"));
  assert.match(storage, /TIMESTAMPTZ.*with and without optional values.*kernbox\.lua.*kernbox\.sql/);
  assert.match(plan.at(-1)!.instruction, /one visible target.*field error.*valid synthetic data/);
});

test("Route coverage fits the browser budget without losing pages beyond ten", () => {
  const many = Array.from({ length: 11 }, (_, i) => ({ path: i ? "/item-" + i : "/", schemas: [] }));
  const ten = migrationStages(many.slice(0, 10)).at(-1)!.instruction;
  assert.match(ten, /each listed path its own ui-checks.json entry/);
  assert.match(ten, /top-level path, visible and page-specific text/);
  const eleven = migrationStages(many).at(-1)!.instruction;
  assert.ok(eleven.includes('"/item-10"'));
  assert.match(eleven, /remaining paths via local links.*at most 10 journeys/);
});
