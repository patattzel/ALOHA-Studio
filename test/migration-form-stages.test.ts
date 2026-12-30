import assert from "node:assert/strict";
import test from "node:test";
import type { MigrationCheck } from "../src/shared/migration.js";
import { migrationStages } from "../src/server/agents/migration-plan.js";

const routes: MigrationCheck[] = ["/", "/catalog", "/request", "/help"].map(path => ({ path, schemas: [] }));
const withForm = [...routes, { ...routes[2], form: true }];

test("Detected forms isolate backend, browser, each database test and journeys in sequential turns", () => {
  const plan = migrationStages(withForm);
  assert.deepEqual(plan.filter(step => step.page).map(step => step.page), routes.map(c => c.path));
  assert.equal(plan.length, routes.length + 6);
  for (const [index, step] of plan.entries()) {
    assert.ok(step.instruction.includes("step "+(index + 1)+" of "+plan.length+"."));
    assert.match(step.instruction, /one native edit at a time.*one file per call.*Never batch or parallelize/);
    assert.match(step.instruction, /Wait for each result.*read back the file before the next edit/);
    assert.match(step.instruction, /If denied.*report.*continue independent work/);
    assert.match(step.instruction, /Preserve all existing tests/);
  }
  const finish = plan.slice(routes.length + 1);
  assert.ok(finish.every(step => !step.page));
  assert.equal(new Set(finish.map(step => step.label)).size, finish.length);
  const [backend, browser, lua, sql, journeys] = finish.map(step => step.instruction);
  assert.match(backend, /Edit only app\.lua and required Lua modules.*\["\/request"\]/);
  assert.match(backend, /pure lib\/contact\.lua.*standalone LuaJIT/);
  assert.match(lua, /require.*lib\.contact.*package\.path.*package\.preload/);
  assert.match(backend, /_csrf.*consent.*before any write or notification/);
  assert.match(backend, /SQLite and PostgreSQL.*SQL NULL/);
  assert.ok(backend.includes("!%Y-%m-%dT%H:%M:%SZ"));
  assert.match(backend, /TIMESTAMPTZ/);
  assert.match(browser, /Edit only the form views and local JavaScript for \["\/request"\].*POST handler/);
  assert.doesNotMatch(backend + browser, /kernbox|ui-checks/);
  assert.match(lua, /Edit only tests\/kernbox\.lua.*with and without optional values.*UTC suffix.*both database dialects/);
  assert.doesNotMatch(lua, /kernbox\.sql|ui-checks/);
  assert.match(sql, /Edit only tests\/kernbox\.sql.*Browser rows already exist.*only your own synthetic row/);
  assert.doesNotMatch(sql, /kernbox\.lua|ui-checks/);
  assert.match(journeys, /Edit only ui-checks\.json.*one visible target.*field error.*valid synthetic data/);
  assert.doesNotMatch(journeys, /kernbox|Complete missing routes/);
});

test("Only timed forms add a submission delay and a two-step success check", () => {
  const plan = migrationStages([...withForm, { ...routes[1], trap: true, trapTiming: true }]);
  const pages = plan.filter(step => step.page);
  assert.deepEqual(pages.filter(step => step.instruction.includes("form_start")).map(step => step.page), ["/catalog"]);
  assert.match(pages[1].instruction, /after the empty offscreen trap.*hidden form_start.*epoch milliseconds/i);
  const [backend, browser, lua, sql, checks] = plan.slice(-5).map(step => step.instruction);
  assert.match(backend, /form_start on \["\/catalog"\].*reject premature posts server-side.*4 seconds/);
  assert.doesNotMatch(backend, /FormData/);
  assert.match(browser, /On \["\/catalog"\].*FormData first.*prevent duplicates.*remaining time.*sending once.*650 ms/);
  assert.match(lua, /immediate rejection.*acceptance after the minimum/);
  assert.doesNotMatch(sql, /form_start/);
  const steps = Array.from(checks.matchAll(/\{"visible":"[^"]+"\}/g), match => JSON.parse(match[0]));
  assert.deepEqual(steps, [{ visible: "#form-progress, #form-success" }, { visible: "#form-success" }]);
  for (const hint of [{trap: true}, {trapLabel: "Leave empty"}, {form: true}]) {
    const untimed = migrationStages([...routes, { ...routes[2], ...hint }]);
    assert.equal(untimed.length, routes.length + 6);
    for (const step of untimed) assert.doesNotMatch(step.instruction, /form_start|remaining time|form-progress/);
  }
});

test("Keep compact plans without form signals and skip staged migration for small or gated sites", () => {
  const compact = migrationStages(routes);
  assert.equal(compact.length, routes.length + 3);
  assert.match(compact.at(-2)!.instruction, /TIMESTAMPTZ.*kernbox\.lua.*kernbox\.sql/);
  assert.deepEqual(migrationStages(withForm.filter(c => c.path !== "/help")), []);
  assert.deepEqual(migrationStages([...withForm, { ...routes[0], gate: true }]), []);
  for (const plan of [compact, migrationStages(withForm)]) {
    assert.match(plan[0].instruction, /normal flow.*no sticky or fixed.*breadcrumbs/);
    assert.match(plan[0].instruction, /collapsed mobile navigation with display:none.*keyboard navigation/);
  }
});

test("Route coverage fits the browser budget without losing pages beyond ten", () => {
  const many = Array.from({ length: 11 }, (_, i) => ({ path: i ? "/item-" + i : "/", schemas: [], form: i === 1 }));
  const ten = migrationStages(many.slice(0, 10)).at(-1)!.instruction;
  assert.match(ten, /each listed path its own ui-checks.json entry/);
  assert.match(ten, /top-level path, visible and page-specific text/);
  const eleven = migrationStages(many).at(-1)!.instruction;
  assert.ok(eleven.includes('"/item-10"'));
  assert.match(eleven, /remaining paths via local links.*at most 10 journeys/);
});

test("A different timing name never adds a trap or delays another form", () => {
  const plan = migrationStages([...withForm, {...routes[1], form:true, trapTiming:true, formProtection:[{timing:"formStartTime"}]}]);
  const instructions = plan.map(s=>s.instruction).join(" ");
  assert.doesNotMatch(instructions,/form_start|offscreen trap|website/);
  assert.match(plan.find(s=>s.page==="/catalog")!.instruction,/hidden formStartTime/);
  assert.doesNotMatch(plan.find(s=>s.page==="/request")!.instruction,/formStartTime/);
  assert.match(plan.at(-5)!.instruction,/formStartTime on \["\/catalog"\]/);
  assert.match(plan.at(-3)!.instruction,/immediate rejection for formStartTime/);
  const trap = migrationStages([...routes, {...routes[1],form:true,trap:true,formProtection:[{trap:"botcheck"}]}]);
  assert.match(trap.find(s=>s.page==="/catalog")!.instruction,/offscreen trap botcheck/);
  assert.doesNotMatch(trap.map(s=>s.instruction).join(" "),/remaining time|form_start|website/);
});
