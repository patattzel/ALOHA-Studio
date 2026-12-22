import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAlohaPlatform } from "../src/server/index.js";
import { matchesCronSchedule } from "../src/server/loops/cron-scheduler.js";

test("matchesCronSchedule parses standard 5-field expressions, macros, ranges, steps and Vixie DOM/DOW rules", () => {
  const monday0800 = new Date("2026-12-21T08:00:00.000Z"); // Monday (DOW=1), Dec 21
  assert.equal(matchesCronSchedule("0 8 * * *", monday0800), true);
  assert.equal(matchesCronSchedule("0 8 * * 1", monday0800), true);
  assert.equal(matchesCronSchedule("0 8 * * 2", monday0800), false);
  assert.equal(matchesCronSchedule("*/15 8-10 * 12 *", monday0800), true);
  assert.equal(matchesCronSchedule("5 8 * * *", monday0800), false);
  assert.equal(matchesCronSchedule("@hourly", monday0800), true);
  assert.equal(matchesCronSchedule("@daily", new Date("2026-12-21T00:00:00.000Z")), true);
  assert.equal(matchesCronSchedule("@daily", monday0800), false);
  assert.equal(matchesCronSchedule("@weekly", new Date("2026-12-20T00:00:00.000Z")), true); // Sunday
  assert.equal(matchesCronSchedule("0 0 * * 7", new Date("2026-12-20T00:00:00.000Z")), true); // Sunday as 7
  // Vixie OR semantics when both DOM and DOW are restricted
  assert.equal(matchesCronSchedule("0 8 21 * 5", monday0800), true); // DOM 21 matches even though DOW 5 doesn't
  assert.equal(matchesCronSchedule("invalid cron", monday0800), false);
});

test("CronScheduler executes live /_cron/* routes on schedule and manually, and OwnerAlertService alerts on failure with cooldown", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-cron-alerts-"));
  const platform = await createAlohaPlatform({
    dataDir: join(dir, "data"),
    runDir: join(dir, "run"),
    studioPort: 0,
    livePort: 0,
    host: "127.0.0.1",
    devAuth: true
  });

  try {
    // Login to Studio
    const loginRes = await fetch(`${platform.studioUrl}/auth/dev-login`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1" },
      body: JSON.stringify({ username: "owner", name: "Owner" })
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0];

    // Write a tiny app with working + failing /_cron/* routes protected by aloha.cron.verify_request
    const appLua = `
local lapis = require("lapis")
local aloha = require("aloha")
local app = lapis.Application()

app:get("/", function()
  return "<!doctype html><html><body><h1>Cron App</h1></body></html>"
end)

app:post("/_cron/ping", function(self)
  if not aloha.cron.verify_request(self) then
    return { status = 401, json = { ok = false } }
  end
  return { status = 200, json = { ok = true, ran = "ping" } }
end)

app:post("/_cron/boom", function(self)
  if not aloha.cron.verify_request(self) then
    return { status = 401, json = { ok = false } }
  end
  return { status = 500, json = { ok = false, error = "simulated cron crash" } }
end)

return app
`;
    const saveRes = await fetch(`${platform.studioUrl}/api/files/content`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie },
      body: JSON.stringify({ path: "app.lua", content: appLua })
    });
    assert.equal(saveRes.status, 200);

    const pubRes = await fetch(`${platform.studioUrl}/api/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie },
      body: JSON.stringify({})
    });
    assert.equal(pubRes.status, 200);

    // Enable owner alerts
    const alertCfgRes = await fetch(`${platform.studioUrl}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie },
      body: JSON.stringify({
        ownerAlerts: {
          enabled: true,
          email: "owner@example.com",
          onRollback: true,
          onBudgetCap: true,
          onCronFailure: true,
          onMailHookFailure: true
        }
      })
    });
    assert.equal(alertCfgRes.status, 200);

    // Register two cron jobs in EventsDb
    platform.eventsDb.upsertCronJob("ping-job", "0 8 * * *", "/_cron/ping");
    platform.eventsDb.upsertCronJob("boom-job", "15 8 * * *", "/_cron/boom");

    // 1. Scheduled tick at 08:00 runs ping-job and succeeds
    const tick1 = await platform.cronScheduler.tick(new Date("2026-12-21T08:00:00.000Z"));
    assert.equal(tick1.length, 1);
    assert.equal(tick1[0].jobName, "ping-job");
    assert.equal(tick1[0].ok, true);
    assert.equal(tick1[0].statusCode, 200);
    assert.match(tick1[0].responsePreview, /"ran":"ping"/);

    // 2. Second tick in the same minute is deduplicated
    const tickDup = await platform.cronScheduler.tick(new Date("2026-12-21T08:00:30.000Z"));
    assert.equal(tickDup.length, 0);

    // 3. Manual run via Studio API succeeds
    const manualRes = await fetch(`${platform.studioUrl}/api/cron/ping-job/run`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie },
      body: "{}"
    });
    assert.equal(manualRes.status, 200);
    const manualJson = (await manualRes.json()) as { ok: boolean; result: { ok: boolean; trigger: string } };
    assert.equal(manualJson.ok, true);
    assert.equal(manualJson.result.ok, true);
    assert.equal(manualJson.result.trigger, "manual");

    // 4. Failing cron job triggers OwnerAlertService (logged in mail_logs) and respects cooldown
    const mailBefore = platform.eventsDb.listMailLogs(50).length;
    const failTick = await platform.cronScheduler.tick(new Date("2026-12-21T08:15:00.000Z"));
    assert.equal(failTick.length, 1);
    assert.equal(failTick[0].ok, false);
    assert.equal(failTick[0].statusCode, 500);

    const mailAfter1 = platform.eventsDb.listMailLogs(50);
    assert.equal(mailAfter1.length, mailBefore + 1);
    assert.match(mailAfter1[0].subject, /Scheduled job 'boom-job' failed/);

    // Immediate manual retry failure should be suppressed by cooldown (no duplicate spam email)
    await platform.cronScheduler.runJobNow("boom-job");
    const mailAfter2 = platform.eventsDb.listMailLogs(50);
    assert.equal(mailAfter2.length, mailAfter1.length);

    // 5. Test alert endpoint bypasses cooldown
    const testAlertRes = await fetch(`${platform.studioUrl}/api/alerts/test`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie },
      body: "{}"
    });
    assert.equal(testAlertRes.status, 200);
    assert.equal(platform.eventsDb.listMailLogs(50).length, mailAfter2.length + 1);

    // 6. Delete cron job persists cleanly
    const delRes = await fetch(`${platform.studioUrl}/api/cron/boom-job`, {
      method: "DELETE",
      headers: { "x-aloha-studio": "1", cookie }
    });
    assert.equal(delRes.status, 200);
    assert.equal(platform.eventsDb.listCronJobs().some((j) => j.name === "boom-job"), false);
  } finally {
    await platform.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
