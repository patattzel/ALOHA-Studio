import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { mkdirSync, unlinkSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAlohaPlatform } from "../src/server/index.js";

class CookieJar {
  private readonly cookies = new Map<string, string>();

  ingest(headers: Headers): void {
    const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
    const rawList = typeof getSetCookie === "function"
      ? getSetCookie.call(headers)
      : headers.get("set-cookie")
        ? [headers.get("set-cookie")!]
        : [];

    for (const raw of rawList) {
      const firstSemi = raw.indexOf(";");
      const pair = firstSemi === -1 ? raw : raw.slice(0, firstSemi);
      const eq = pair.indexOf("=");
      if (eq === -1) continue;
      const name = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      if (!val || /Max-Age=0/i.test(raw)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  header(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  has(name: string): boolean {
    return this.cookies.has(name);
  }
}

async function reqWithJar(
  url: string,
  jar: CookieJar,
  init: RequestInit = {}
): Promise<{ status: number; headers: Headers; text: string }> {
  const headers = new Headers(init.headers);
  const cookieHeader = jar.header();
  if (cookieHeader) headers.set("cookie", cookieHeader);
  const res = await fetch(url, {
    ...init,
    headers,
    redirect: "manual"
  });
  jar.ingest(res.headers);
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

function extractHiddenCsrf(html: string): string {
  const m = html.match(/name="_csrf"\s+value="([^"]+)"/) || html.match(/X-CSRF-Token":\s*"([^"]+)"/);
  assert.ok(m?.[1], "Expected hidden _csrf token in HTML");
  return m[1];
}

test("Full ALOHA Studio E2E with real OpenResty, Lapis portal-auth login/RBAC, mail, Time Machine & Circuit Breaker", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "aloha-e2e-"));
  const dataDir = join(tempRoot, "data");
  const runDir = join(tempRoot, "run");

  // Local mock OpenAI server so direct-llm builds execute without real internet keys
  const reviews: string[] = [];
  const mockLlm = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (body.includes("Review commit ")) {
        reviews.push(body);
        const files = reviews.length === 1 ? [{ path: "views/index.etlua", content: "<h1>Reviewed</h1>" }] : [];
        res.end(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ summary: "Checked", files }) } }]
        }));
        return;
      }
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "Added welcome highlight banner to home page",
                  files: [
                    {
                      path: "views/index.etlua",
                      content:
                        `<section class="aloha-hero" data-aloha="Hero Banner">\n` +
                        `  <h1>Agent Updated Heading · <%= site_name %></h1>\n` +
                        `  <p class="aloha-muted">Zero-build portal with authentication & roles.</p>\n` +
                        `  <div class="aloha-row"><a href="/register" class="aloha-btn aloha-btn-primary">Create Account</a> <a href="/login" class="aloha-btn aloha-btn-ghost">Sign In</a></div>\n` +
                        `</section>\n`
                    }
                  ]
                })
              }
            }
          ],
          usage: { prompt_tokens: 500, completion_tokens: 200 }
        })
      );
    });
  });
  await new Promise<void>((resolve) => mockLlm.listen(0, "127.0.0.1", resolve));
  const mockLlmPort = (mockLlm.address() as { port: number }).port;

  let stopPlatform: (() => Promise<void>) | null = null;
  try {
    const previewSocket = join(runDir, "sockets", "preview.sock");
    mkdirSync(join(runDir, "sockets"), { recursive: true });
    execFileSync(process.execPath, ["-e",
      "require('node:net').createServer().listen(process.argv[1],()=>process.exit(0))", previewSocket]);
    const platform = await createAlohaPlatform({
      dataDir,
      runDir,
      studioPort: 0,
      livePort: 0,
      host: "127.0.0.1",
      devAuth: true,
      safeMode: true,
      llmUpstreamUrls: {
        openai: `http://127.0.0.1:${mockLlmPort}`
      },
      env: {
        ...process.env,
        ALOHA_DEV_AUTH: "1"
      }
    });
    stopPlatform = platform.stop;
    // 1. Verify Health & Studio Authentication
    const healthRes = await fetch(`${platform.studioUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.version, JSON.parse(readFileSync("CloudronManifest.json", "utf8")).version);
    assert.equal(healthJson.openrestyPreview, true);
    assert.equal(healthJson.openrestyLive, true);

    // Lost pathname while the master is still alive. Concurrent probes must converge.
    unlinkSync(previewSocket);
    await Promise.all(Array.from({ length: 5 }, async () => {
      const health = await (await fetch(platform.studioUrl + "/health")).json();
      assert.equal(health.openrestyPreview, true);
      assert.equal(health.openrestyLive, true);
    }));

    const unauthBootstrap = await fetch(`${platform.studioUrl}/api/bootstrap`);
    assert.equal(unauthBootstrap.status, 401);

    const studioJar = new CookieJar();
    const loginRes = await reqWithJar(`${platform.studioUrl}/auth/dev-login`, studioJar, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "owner" })
    });
    assert.equal(loginRes.status, 200);

    const bootRes = await reqWithJar(`${platform.studioUrl}/api/bootstrap`, studioJar);
    assert.equal(bootRes.status, 200);
    const boot = JSON.parse(bootRes.text) as {
      config: { publishedCommitSha: string | null; starterId: string };
      checkpoints: Array<{ sha: string }>;
    };
    assert.equal(boot.config.starterId, "blank");
    const setup = await reqWithJar(`${platform.studioUrl}/api/onboarding`, studioJar, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ starterId: "portal-auth", accessMode: "public" })
    });
    assert.equal(setup.status, 200, setup.text.slice(0, 200));
    assert.ok(boot.config.publishedCommitSha);
    assert.equal(existsSync(join(dataDir, "app", "repo", ".git")), false);
    assert.equal(existsSync(join(dataDir, "studio", "app-repo.git", "HEAD")), true);

    const crossOriginPublish = await reqWithJar(`${platform.studioUrl}/api/publish`, studioJar, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example.com"
      },
      body: JSON.stringify({})
    });
    assert.equal(crossOriginPublish.status, 403);

    const unauthErrReport = await fetch(`${platform.liveUrl}/__errors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ route: "/", errorClass: "Probe", message: "test" })
    });
    assert.equal(unauthErrReport.status, 403);

    // 2. Live App Public Landing Page + Vendored Zero-CDN Assets
    const anonJar = new CookieJar();
    const homeRes = await reqWithJar(`${platform.liveUrl}/`, anonJar);
    if (homeRes.status !== 200) {
      const liveErr = readFileSync(join(runDir, "nginx-live", "logs", "error.log"), "utf8").slice(-2000);
      assert.equal(homeRes.status, 200, `Expected 200 for GET /, got ${homeRes.status}. OpenResty live error.log:\n${liveErr}`);
    }
    assert.match(homeRes.text, /\/static\/vendor\/htmx\.min\.js/);
    assert.match(homeRes.text, /\/static\/vendor\/alpine\.min\.js/);
    assert.match(homeRes.text, /\/static\/css\/theme\.css/);
    assert.doesNotMatch(homeRes.text, /data-aloha-runtime|aloha:toggle-picker|__aloha_draft/);

    for (const staticPath of [
      "/static/vendor/htmx.min.js",
      "/static/vendor/alpine.min.js",
      "/static/css/theme.css",
      "/static/css/base.css",
      "/static/css/components.css"
    ]) {
      const asset = await fetch(`${platform.liveUrl}${staticPath}`);
      assert.equal(asset.status, 200, `Expected ${staticPath} to return 200`);
    }

    // Unauthenticated access to protected route redirects to /login
    const unauthDash = await reqWithJar(`${platform.liveUrl}/dashboard`, new CookieJar());
    assert.equal(unauthDash.status, 302);
    assert.match(unauthDash.headers.get("location") ?? "", /\/login/);

    // 3. First User Registration -> Automatically Admin + scrypt$ Password Hash
    const adminJar = new CookieJar();
    const regPage = await reqWithJar(`${platform.liveUrl}/register`, adminJar);
    assert.equal(regPage.status, 200);
    const regCsrf = extractHiddenCsrf(regPage.text);

    const regSubmit = await reqWithJar(`${platform.liveUrl}/register`, adminJar, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        _csrf: regCsrf,
        display_name: "Alice Admin",
        email: "alice@club.example",
        password: "AliceStrongPassword123!"
      }).toString()
    });
    assert.equal(regSubmit.status, 302);
    assert.equal(adminJar.has("aloha_app_sid"), true);
    assert.match(regSubmit.headers.get("location") ?? "", /\/dashboard$/);

    // Verify SQLite DB stored scrypt hash & admin role
    const appDb = new DatabaseSync(join(dataDir, "app", "data", "app.db"));
    appDb.exec("PRAGMA busy_timeout = 5000");
    const aliceRow = appDb
      .prepare("SELECT id, email, role, password_hash FROM _aloha_users WHERE email = ?")
      .get("alice@club.example") as { id: number; email: string; role: string; password_hash: string };
    assert.equal(aliceRow.role, "admin");
    assert.match(aliceRow.password_hash, /^scrypt\$/);
    appDb.close();

    // Verify wrong password is strictly rejected!
    const wrongJar = new CookieJar();
    const loginPage = await reqWithJar(`${platform.liveUrl}/login`, wrongJar);
    const loginCsrf = extractHiddenCsrf(loginPage.text);
    const wrongLogin = await reqWithJar(`${platform.liveUrl}/login`, wrongJar, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        _csrf: loginCsrf,
        email: "alice@club.example",
        password: "TotallyWrongPassword!"
      }).toString()
    });
    assert.equal(wrongLogin.status, 401);
    assert.equal(wrongJar.has("aloha_app_sid"), false);

    // 4. CSRF Protection + HTMX Interactive Projects & Tasks
    const csrfFail = await reqWithJar(`${platform.liveUrl}/projects`, adminJar, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "Blocked Project" }).toString()
    });
    assert.equal(csrfFail.status, 403);

    const dashPage = await reqWithJar(`${platform.liveUrl}/projects`, adminJar);
    assert.equal(dashPage.status, 200);
    const aliceCsrf = extractHiddenCsrf(dashPage.text);

    const htmxCreate = await reqWithJar(`${platform.liveUrl}/projects`, adminJar, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "hx-request": "true",
        "x-csrf-token": aliceCsrf
      },
      body: new URLSearchParams({
        name: "Summer Festival",
        description: "Community planning board"
      }).toString()
    });
    assert.equal(htmxCreate.status, 200);
    assert.match(htmxCreate.text, /Summer Festival/);

    // 5. Second User Registration (Member) + Admin RBAC Enforcement
    const memberJar = new CookieJar();
    const memRegPage = await reqWithJar(`${platform.liveUrl}/register`, memberJar);
    const memRegCsrf = extractHiddenCsrf(memRegPage.text);
    const memRegSubmit = await reqWithJar(`${platform.liveUrl}/register`, memberJar, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        _csrf: memRegCsrf,
        display_name: "Bob Member",
        email: "bob@club.example",
        password: "BobInitialPassword123!"
      }).toString()
    });
    assert.equal(memRegSubmit.status, 302);

    const bobAdminDenied = await reqWithJar(`${platform.liveUrl}/admin`, memberJar);
    assert.equal(bobAdminDenied.status, 403);

    const aliceAdminOk = await reqWithJar(`${platform.liveUrl}/admin`, adminJar);
    assert.equal(aliceAdminOk.status, 200);
    assert.match(aliceAdminOk.text, /bob@club\.example/);

    // 6. Password Reset via aloha.mail.send + Studio Mail Feed + Inbound Webhook
    const bobForgotJar = new CookieJar();
    const forgotGet = await reqWithJar(`${platform.liveUrl}/forgot-password`, bobForgotJar);
    assert.equal(forgotGet.status, 200);
    const forgotCsrf = extractHiddenCsrf(forgotGet.text);
    const forgotPost = await reqWithJar(`${platform.liveUrl}/forgot-password`, bobForgotJar, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        _csrf: forgotCsrf,
        email: "bob@club.example"
      }).toString()
    });
    assert.equal(forgotPost.status, 200);

    const mailFeedRes = await reqWithJar(`${platform.studioUrl}/api/mail`, studioJar);
    const mailFeed = JSON.parse(mailFeedRes.text) as { logs: Array<{ subject: string; bodyPreview: string }> };
    const resetMail = mailFeed.logs.find((m) => m.bodyPreview.includes("/reset-password?token="));
    assert.ok(resetMail, "Expected password reset email with token URL in Studio mail log");
    const resetTokenMatch = resetMail.bodyPreview.match(/\/reset-password\?token=([A-Za-z0-9_-]+)/);
    assert.ok(resetTokenMatch?.[1], "Expected extractable reset token");
    const resetToken = resetTokenMatch[1];

    // Complete password reset flow & verify single-use invalidation
    const resetGetJar = new CookieJar();
    const resetFormGet = await reqWithJar(`${platform.liveUrl}/reset-password?token=${encodeURIComponent(resetToken)}`, resetGetJar);
    assert.equal(resetFormGet.status, 200);
    const resetCsrf = extractHiddenCsrf(resetFormGet.text);
    const resetSubmit = await reqWithJar(`${platform.liveUrl}/reset-password`, resetGetJar, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        _csrf: resetCsrf,
        token: resetToken,
        password: "BobNewPassword456!",
        password_confirm: "BobNewPassword456!"
      }).toString()
    });
    assert.equal(resetSubmit.status, 302);
    assert.match(resetSubmit.headers.get("location") ?? "", /\/login\?reset=1/);

    // Reuse of consumed token must fail
    const reuseRes = await reqWithJar(`${platform.liveUrl}/reset-password?token=${encodeURIComponent(resetToken)}`, new CookieJar());
    assert.equal(reuseRes.status, 400);

    // Log Bob in with updated password
    const bobNewJar = new CookieJar();
    const bobLoginGet = await reqWithJar(`${platform.liveUrl}/login`, bobNewJar);
    const bobNewLogin = await reqWithJar(`${platform.liveUrl}/login`, bobNewJar, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        _csrf: extractHiddenCsrf(bobLoginGet.text),
        email: "bob@club.example",
        password: "BobNewPassword456!"
      }).toString()
    });
    assert.equal(bobNewLogin.status, 302);
    assert.equal(bobNewJar.has("aloha_app_sid"), true);

    const inboundSim = await reqWithJar(`${platform.studioUrl}/api/mail/simulate-inbound`, studioJar, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        from: "stage@vendor.example",
        subject: "Soundcheck Time Confirmed",
        text: "Soundcheck starts at 15:00 sharp."
      })
    });
    assert.equal(inboundSim.status, 200);
    const captured = JSON.parse(inboundSim.text).log;
    assert.equal(captured.environment, "preview");
    assert.equal(captured.subject, "Soundcheck Time Confirmed");
    const adminAfterMail = await reqWithJar(`${platform.liveUrl}/admin`, adminJar);
    assert.doesNotMatch(adminAfterMail.text, /Soundcheck Time Confirmed/);
    const previewDb = new DatabaseSync(join(dataDir, "app", "preview", "test.db"), { readOnly: true });
    try {
      // The preview worker can still be closing a WAL writer after mail delivery.
      previewDb.exec("PRAGMA busy_timeout=5000");
      assert.equal(previewDb.prepare("SELECT count(*) AS n FROM announcements WHERE title LIKE '%Soundcheck Time Confirmed%'").get()?.n, 1);
    } finally { previewDb.close(); }

    // 7. Data Inspector & Zero-Cost Appearance Update
    const usersApi = await reqWithJar(`${platform.studioUrl}/api/data/users`, studioJar);
    const usersJson = JSON.parse(usersApi.text) as { hasAuthTables: boolean; users: Array<{ email: string }> };
    assert.equal(usersJson.hasAuthTables, true);
    assert.equal(usersJson.users.length, 2);

    const csvApi = await reqWithJar(`${platform.studioUrl}/api/data/tables/projects/csv`, studioJar);
    assert.equal(csvApi.status, 200);
    assert.match(csvApi.text, /Summer Festival/);

    const appAppearance = await reqWithJar(`${platform.studioUrl}/api/appearance`, studioJar, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ preset: "verein", accent: "#1d4ed8", radiusPx: 14 })
    });
    assert.equal(appAppearance.status, 200);
    const baselineSha = JSON.parse(appAppearance.text).checkpoint.sha as string;
    const bootAfterAppear = JSON.parse((await reqWithJar(`${platform.studioUrl}/api/bootstrap`, studioJar)).text) as {
      previewToken: string;
    };

    const updatedCss = await fetch(
      `${platform.liveUrl}/static/css/theme.css?__aloha_preview_token=${encodeURIComponent(bootAfterAppear.previewToken)}`
    ).then((r) => r.text());
    assert.match(updatedCss, /--aloha-accent:\s*#1d4ed8/);

    // 8. Time Machine 2-Way Restore (code_only vs code_and_data)
    // Edit views/index.etlua and simultaneously add a new project row in DB
    const origIndexRes = await reqWithJar(`${platform.studioUrl}/api/files/content?path=views/index.etlua`, studioJar);
    const origIndex = JSON.parse(origIndexRes.text).content as string;
    const editedSave = await reqWithJar(`${platform.studioUrl}/api/files/content`, studioJar, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "views/index.etlua",
        content: `<div class="aloha-alert aloha-alert-info">CUSTOM_TIMEMACHINE_MARKER</div>\n` + origIndex
      })
    });
    assert.equal(editedSave.status, 200);

    // Insert DB row that exists ONLY after baselineSha
    const createRowRes = await reqWithJar(`${platform.studioUrl}/api/data/tables/projects/rows`, studioJar, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        values: {
          name: "Post-Baseline DB Project",
          description: "Must survive code_only restore",
          status: "active",
          owner_id: aliceRow.id,
          created_at: new Date().toISOString()
        }
      })
    });
    assert.equal(createRowRes.status, 200);

    // Verify marker visible on preview origin
    const previewHome = await reqWithJar(
      `${platform.liveUrl}/?__aloha_preview_token=${encodeURIComponent(
        (JSON.parse((await reqWithJar(`${platform.studioUrl}/api/bootstrap`, studioJar)).text) as { previewToken: string }).previewToken
      )}`,
      new CookieJar()
    );
    assert.match(previewHome.text, /CUSTOM_TIMEMACHINE_MARKER/);

    // Code-Only Restore -> removes marker, keeps Post-Baseline DB Project!
    const restoreCodeOnly = await reqWithJar(`${platform.studioUrl}/api/restore`, studioJar, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sha: baselineSha, mode: "code_only" })
    });
    assert.equal(restoreCodeOnly.status, 200);

    const previewAfterCodeOnly = await reqWithJar(
      `${platform.liveUrl}/?__aloha_preview_token=${encodeURIComponent(
        (JSON.parse((await reqWithJar(`${platform.studioUrl}/api/bootstrap`, studioJar)).text) as { previewToken: string }).previewToken
      )}`,
      new CookieJar()
    );
    assert.doesNotMatch(previewAfterCodeOnly.text, /CUSTOM_TIMEMACHINE_MARKER/);
    const rowsAfterCodeOnly = JSON.parse(
      (await reqWithJar(`${platform.studioUrl}/api/data/tables/projects/rows`, studioJar)).text
    ) as { rows: Array<{ name: string }> };
    assert.ok(rowsAfterCodeOnly.rows.some((r) => r.name === "Post-Baseline DB Project"));

    platform.eventsDb.saveSiteConfig({ ...platform.eventsDb.getSiteConfig()!, publishMode: "turbo" });
    // Full Restore (code_and_data) -> reverts database back to baselineSha snapshot cleanly!
    const restoreFull = await reqWithJar(`${platform.studioUrl}/api/restore`, studioJar, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sha: baselineSha, mode: "code_and_data" })
    });
    assert.equal(restoreFull.status, 200);

    const rowsAfterFull = JSON.parse(
      (await reqWithJar(`${platform.studioUrl}/api/data/tables/projects/rows`, studioJar)).text
    ) as { rows: Array<{ name: string }> };
    assert.ok(!rowsAfterFull.rows.some((r) => r.name === "Post-Baseline DB Project"));
    assert.ok(rowsAfterFull.rows.some((r) => r.name === "Summer Festival"));

    platform.eventsDb.saveSiteConfig({ ...platform.eventsDb.getSiteConfig()!, publishMode: "safe" });
    // 9. Credential-Injecting Mock LLM Agent Build + Safe Mode Publish
    await reqWithJar(`${platform.studioUrl}/api/secrets`, studioJar, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "OPENAI_API_KEY", value: "sk-e2e-mock" })
    });
    const chatRes = await reqWithJar(`${platform.studioUrl}/api/chat`, studioJar, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "Update the home hero heading" })
    });
    assert.equal(chatRes.status, 200);

    // Safe Mode: liveUrl does not yet have Agent Updated Heading until Publish is clicked!
    const liveBeforePublish = await reqWithJar(`${platform.liveUrl}/`, new CookieJar());
    assert.doesNotMatch(liveBeforePublish.text, /Agent Updated Heading/);

    const pubRes = await reqWithJar(`${platform.studioUrl}/api/publish`, studioJar, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({})
    });
    assert.equal(pubRes.status, 200);

    const liveAfterPublish = await reqWithJar(`${platform.liveUrl}/`, new CookieJar());
    assert.match(liveAfterPublish.text, /Agent Updated Heading/);

    // 10. Self-Healing Circuit Breaker (3 failed attempts -> auto rollback without DB loss)
    for (let i = 1; i <= 3; i++) {
      const drillRes = await reqWithJar(`${platform.studioUrl}/api/self-heal/drill`, studioJar, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({})
      });
      assert.equal(drillRes.status, 200);
      const drillJson = JSON.parse(drillRes.text) as { health: { state: string } };
      if (i === 3) {
        assert.equal(drillJson.health.state, "rolled_back");
      }
    }
    const usersAfterRollback = JSON.parse((await reqWithJar(`${platform.studioUrl}/api/data/users`, studioJar)).text) as {
      users: Array<{ email: string }>;
    };
    assert.equal(usersAfterRollback.users.length, 2);

    // 11. Standalone Zero-Lock-In Export (.tar.gz)
    const exportRes = await fetch(`${platform.studioUrl}/api/export`, {
      headers: { cookie: studioJar.header() }
    });
    assert.equal(exportRes.status, 200);
    const exportBuf = Buffer.from(await exportRes.arrayBuffer());
    assert.equal(exportBuf[0], 0x1f);
    assert.equal(exportBuf[1], 0x8b);
    assert.ok(exportBuf.length > 5000);
    const bundle = await fetch(`${platform.studioUrl}/api/export?mode=check`, {
      headers: { cookie: studioJar.header() }
    });
    assert.equal(bundle.status, 200);
    const entries = execFileSync("tar", ["tzf", "-"], { input: Buffer.from(await bundle.arrayBuffer()), encoding: "utf8" });
    assert.match(entries, /src\/app\.lua/);
    assert.match(entries, /aloha-check\.lua/);
    assert.doesNotMatch(entries, /\.db|uploads|\.git|\.env|\.log|static/);

    // AI review is opt-in, scoped to the actual change and cannot trigger itself.
    assert.equal(reviews.length, 0);
    const settings = platform.eventsDb.getSiteConfig()!;
    settings.agentConfig.agentReviewEnabled = true;
    platform.eventsDb.saveSiteConfig(settings);
    const edit = (text: string) => platform.timeMachine.writeRepoFileChecked({
      relPath: "views/index.etlua", content: text, safeMode: true, publishMode: "safe"
    });
    const saved = await edit("<h1>Needs review</h1>");
    await platform.selfHeal.runPostCommitAutoReview(saved);
    assert.equal(reviews.length, 1);
    assert.ok(reviews[0].includes(saved.sha));
    assert.match(reviews[0], /diff --git a\/views\/index.etlua/);
    assert.ok(reviews[0].includes(settings.agentConfig.guardModel));
    const [fix] = await platform.timeMachine.listCheckpoints();
    assert.equal(fix.trigger, "auto-review");
    assert.match(fix.subject, /^\[auto-review\]/);
    assert.equal(platform.timeMachine.readRepoFile("views/index.etlua"), "<h1>Reviewed</h1>");
    await platform.selfHeal.runPostCommitAutoReview(fix);
    await platform.selfHeal.runPostCommitAutoReview(saved);
    assert.equal(reviews.length, 1);
    const clean = await edit("<h1>Fine</h1>");
    await platform.selfHeal.runPostCommitAutoReview(clean);
    assert.equal(reviews.length, 2);
    assert.equal((await platform.timeMachine.listCheckpoints())[0].sha, clean.sha);
    assert.match((await reqWithJar(platform.liveUrl, new CookieJar())).text, /Agent Updated Heading/);
  } finally {
    if (stopPlatform) await stopPlatform();
    await new Promise<void>((resolve) => mockLlm.close(() => resolve()));
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
