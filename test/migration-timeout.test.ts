import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EventsDb } from "../src/server/db/events-db.js";
import { StudioServer, type StudioServerOptions } from "../src/server/studio-server.js";
import { startMigration, migrationStatus } from "../src/web/migration-build.js";

test("Migration acknowledges a pending draft, deduplicates the brief and restricts status to admins", async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-job-"));
  const eventsDb = new EventsDb(":memory:");
  let calls = 0;
  let role = "admin";
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const server = new StudioServer({
    host: "127.0.0.1", port: 0, toolsDir: root, webDistDir: root, eventsDb,
    studioAuth: { authenticateCookieHeader: () => ({ authMode: "dev", role }) },
    timeMachine: { options: { appRepoDir: root } },
    orchestrator: {
      getProgress(id:string) { return id.startsWith("migration:") ? {stage:"Checking draft"} : undefined; },
      async enqueueRun(input: { requestId: string; trigger: "user-prompt"; prompt: string; draftOnly: boolean }) {
        calls++;
        assert.equal(input.draftOnly, true);
        const { job } = eventsDb.enqueueAgentJob({ ...input, promptPreview: input.prompt });
        eventsDb.updateAgentJobStatus(job.id, "running");
        await gate;
        eventsDb.updateAgentJobStatus(job.id, "completed");
        return { ok: true, summary: "Done", runId: job.id, costUsd: 0 };
      }
    }
  } as unknown as StudioServerOptions);
  try {
    const { port } = await server.start();
    const url = "http://127.0.0.1:" + port + "/api/migration/build";
    const requestId = randomUUID();
    const submit = () => fetch(url, {
      method: "POST", headers: { Prefer: "respond-async", "Content-Type": "application/json" },
      body: JSON.stringify({ requestId, message: "Private sample" }), signal: AbortSignal.timeout(4000)
    });
    const status = () => fetch(url + "/" + requestId);
    // An ordinary chat job must not count as a migration with the same client ID.
    eventsDb.enqueueAgentJob({ requestId, trigger: "user-prompt", promptPreview: "Unrelated conversation" });
    assert.equal((await status()).status, 404);
    assert.equal((await submit()).status, 202);
    assert.equal((await submit()).status, 202);
    assert.equal(calls, 1);
    const running = await (await status()).json();
    assert.equal(running.status, "running");
    assert.ok(running.startedAt);
    assert.equal(running.progress.stage, "Checking draft");
    role = "editor";
    assert.equal((await status()).status, 403);
    role = "admin";
    release();
    const result = await status();
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.deepEqual(await result.json(), { status: "completed", error: null });
  } finally {
    release();
    await server.stop();
    eventsDb.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Private trial codes accompany both URL briefs and ZIPs with no selected assets", async t=>{
  const submissions:RequestInit[]=[];
  t.mock.method(globalThis,"fetch",async (_url:string,init:RequestInit)=>{
    submissions.push(init);
    return Response.json({ok:true});
  });
  await startMigration("Brief",randomUUID(),undefined,[],false,"5678");
  await startMigration("Brief",randomUUID(),new File(["fixture"],"site.zip"),[],false,"5678");
  assert.equal(JSON.parse(String(submissions[0].body)).rehearsal,"5678");
  const archive=submissions[1].body as FormData;
  const manifest=JSON.parse(String(archive.get("manifest")));
  assert.equal(manifest.rehearsal,"5678");
  assert.deepEqual(manifest.selected,[]);
  assert.ok(archive.has("archive"));
});

test("A lost acknowledgement or status check never resubmits a migration", async t => {
  const id = randomUUID();
  const calls: string[] = [];
  const responses = [
    new Response("Origin time-out", { status: 524 }),
    new Response("", { status: 502 }),
    Response.json({ status: "completed" }),
    Response.json({ status: "failed", error: "Checks failed" })
  ];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push((init.method ?? "GET") + " " + url);
    return responses.shift()!;
  });
  assert.equal(await startMigration("Sample", id), "pending");
  assert.equal(await migrationStatus(id), undefined);
  assert.equal((await migrationStatus(id))?.status, "completed");
  assert.equal((await migrationStatus(id))?.error, "Checks failed");
  const get = "GET /api/migration/build/" + id;
  assert.deepEqual(calls, ["POST /api/migration/build", get, get, get]);
});

test("A long migration keeps reporting progress past 100 polls and reconnects without a second POST", async t => {
  let polls = 0, updates = 0, reconnects = 0;
  t.mock.method(globalThis, "setTimeout", (resolve: () => void) => queueMicrotask(resolve));
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.equal(init.method ?? "GET", "GET");
    if (++polls === 101) return new Response("", {status:524});
    return Response.json({status: polls > 104 ? "completed" : "running"});
  });
  const result = await migrationStatus(randomUUID(), state => state ? updates++ : reconnects++);
  assert.equal(updates, 103);
  assert.equal(reconnects, 1);
  assert.equal(result?.status, "completed");
  const stop = new AbortController();
  stop.abort();
  assert.equal(await migrationStatus(randomUUID(), undefined, stop.signal), undefined);
  assert.equal(polls, 105);
});
