import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EventsDb } from "../src/server/db/events-db.js";
import { StudioServer } from "../src/server/studio-server.js";
import { studioApi } from "../src/web/api.js";

test("Studio follows the submitting admin's publication through proxy failures without resubmitting", async t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-publish-"));
  const eventsDb = new EventsDb(":memory:");
  const config = { publishedCommitSha: "aaaaaaa", safeMode: true };
  const user = { id: "owner", role: "admin", authMode: "dev" };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const selections = { revision: "reviewed", selections: [{ table: "guests", keys: ["1"] }] };
  const calls: unknown[] = [];
  const studio = new StudioServer({
    host: "127.0.0.1", port: 0, toolsDir: dir, webDistDir: dir, eventsDb,
    getSiteConfig: () => config,
    studioAuth: { authenticateCookieHeader: () => user, detectHttps: () => false },
    orchestrator: { isBusy: () => false, withWorkspaceLock: (task: () => Promise<unknown>) => task() },
    selfHeal: { getHealthStatus: () => ({ state: "healthy" }) },
    timeMachine: {
      options: { appRepoDir: dir },
      listCheckpoints: () => [],
      publishCommit: async (sha: string, _safe: boolean, _hold: boolean, migration: unknown) => {
        calls.push(migration);
        await pending;
        if (sha === "badcafe") throw Error("Rehearsal rejected.");
        return config.publishedCommitSha = sha || "bbbbbbb";
      }
    }
  } as never);
  const { port } = await studio.start();
  t.after(async () => {
    release();
    await studio.stop();
    eventsDb.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + port;
  const url = base + "/api/publish";
  const http = globalThis.fetch;
  const id = "a".repeat(32);
  const post = (body: object, key?: string) => http(url, {
    method: "POST", body: JSON.stringify(body), headers: {
      "Content-Type": "application/json",
      ...(key ? { Prefer: "respond-async", "X-Aloha-Publish-Id": key } : {})
    }
  });
  const status = () => http(url + "/status/" + id);
  assert.equal((await post({}, "invalid")).status, 400);
  const start = await post({ migration: selections }, id);
  assert.equal(start.status, 202);
  assert.deepEqual(await start.json(), { publishId: id });
  const check = await status();
  assert.equal(check.status, 202);
  assert.equal(check.headers.get("cache-control"), "no-store");
  assert.equal((await post({}, "c".repeat(32))).status, 409);
  user.id = "other";
  assert.equal((await status()).status, 404);
  user.id = "owner";
  user.role = "editor";
  assert.equal((await status()).status, 403);
  user.role = "admin";
  release();
  const done = await status();
  assert.equal(done.status, 200);
  assert.equal((await done.json()).publishedCommitSha, "bbbbbbb");
  assert.equal((await post({}, id)).status, 409);
  assert.deepEqual(calls, [selections]);
  assert.equal((await post({ sha: "badcafe" })).status, 400);
  assert.equal((await post({})).status, 200);

  // Exercise the actual web client against the same server. Lose its POST
  // acknowledgement and one status read, then let the proxy recover.
  const methods: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    methods.push(init.method ?? "GET");
    const response = await http(base + path, init);
    if (methods.length === 1) {
      await response.text();
      throw TypeError("Connection interrupted");
    }
    if (methods.length === 2) return new Response("Gateway Timeout", { status: 504 });
    return response;
  });
  const result = await studioApi.publish("ccccccc", undefined, undefined, selections);
  assert.equal(result.publishedCommitSha, "ccccccc");
  assert.deepEqual(methods, ["POST", "GET", "GET"]);
  await assert.rejects(studioApi.publish("badcafe"), /Rehearsal rejected/);
  assert.deepEqual(methods.slice(3), ["POST", "GET"]);
  assert.deepEqual(calls, [selections, undefined, undefined, selections, undefined]);
});
