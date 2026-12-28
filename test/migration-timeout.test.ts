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
    assert.deepEqual(await (await status()).json(), { status: "running", error: null });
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
