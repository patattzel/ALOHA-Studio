import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { firefox } from "playwright-core";
import { createAlohaPlatform } from "../src/server/index.js";

test("Playwright UX Audit: all new features across desktop, tablet, and mobile viewports (0 overflow, touch targets, live WS approvals, Viewer role UX)", {
  skip: !existsSync("dist/web/index.html")
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-ux-audit-"));
  const platform = await createAlohaPlatform({
    dataDir: root,
    runDir: join(root, "run"),
    devAuth: true,
    studioPort: 0,
    livePort: 0
  });

  const browser = await firefox.launch();
  try {
    // Seed a cron job & an agent job so Ops subtab renders realistic populated tables
    for (const environment of ["live","preview"] as const) {
      platform.eventsDb.addMailLog({environment, direction:"outbound", status:"logged_local",
        subject:"[Preview] Same subject", bodyPreview:"Test", fromAddress:"test@example.test", toAddress:"qa@example.test"});
    }
    platform.eventsDb.upsertCronJob("nightly-cleanup", "0 3 * * *", "/_cron/cleanup");
    platform.eventsDb.enqueueAgentJob({
      requestId: "ux-seed-job-1",
      trigger: "chat",
      promptPreview: "Build invoice tracker"
    });

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true });
    page.setDefaultTimeout(12000);

    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const assertNoHorizontalOverflow = async (label: string) => {
      const diff = await page.evaluate(() => {
        const sp = document.querySelector(".scroll-page") as HTMLElement | null;
        const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
        const pageOverflow = sp ? sp.scrollWidth - sp.clientWidth : 0;
        return { docOverflow, pageOverflow };
      });
      assert.ok(
        diff.docOverflow <= 1 && diff.pageOverflow <= 1,
        `Horizontal overflow detected (${label}): ${JSON.stringify(diff)}`
      );
    };

    const login = await page.request.post(`${platform.studioUrl}/auth/dev-login`, {
      data: { username: "owner", name: "Owner" }
    });
    assert.equal(login.status(), 200);

    await page.goto(`${platform.studioUrl}/_studio/`);
    await page.waitForSelector("#chat-input");

    // 1. Preview Persona selector in Workspace chrome
    await page.waitForSelector("#preview-persona-select");
    await page.selectOption("#preview-persona-select", "member");
    await page.waitForFunction(() => {
      const iframe = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
      return Boolean(iframe && iframe.src.includes("__aloha_preview_token="));
    });
    await page.selectOption("#preview-persona-select", "guest");

    // 2. Data & Mail -> Ops subtab: Cron table, Live->Preview sync, Durable Agent Jobs
    await page.click('[data-nav-tab="data"]');
    await page.waitForSelector('[data-data-sub="ops"]');
    await page.click('[data-data-sub="mail"]');
    await page.waitForSelector("#mail-filter");
    for (const environment of ["live","preview"]) {
      await page.selectOption("#mail-filter",environment);
      assert.equal(await page.locator(".mail-row:visible").count(),1);
      assert.equal(await page.locator(".mail-row:visible").getAttribute("data-mail-environment"),environment);
    }
    await page.selectOption("#mail-filter","all");
    assert.equal(await page.locator(".mail-row:visible").count(),2);
    await page.click('[data-data-sub="ops"]');
    await page.waitForSelector("#ops-cron-card");
    await page.waitForSelector("#ops-jobs-card");
    const opsText = await page.locator("#ops-subtab-host").innerText();
    assert.match(opsText, /nightly-cleanup/);
    assert.match(opsText, /Build invoice tracker/);

    // Trigger Live -> Preview Schema Sync
    await page.click("#btn-sync-preview-schema");
    await page.waitForSelector(".toast");

    // Trigger Cron manual run button
    await page.click('[data-cron-run="nightly-cleanup"]');
    await page.waitForFunction(() => {
      const body = document.getElementById("ops-cron-card")?.innerText ?? "";
      return body.includes("Recent runs");
    });

    // 3. Site & Access -> Expand ALL new accordions & test interactive flows
    await page.click('[data-nav-tab="settings"]');

    // Verify Invite-only access card exists
    await page.waitForSelector('[data-access-mode="invite"]');

    // Expand Invites accordion and create a Studio Viewer invite
    await page.click("#settings-tab-access");
    await page.waitForSelector("#site-ops-panels");
    await page.click("#invites-panel > summary");
    await page.waitForSelector("#invite-create-form");
    await page.selectOption("#invite-scope", "studio");
    // Verify role options synced to Studio roles (viewer/editor)
    const studioRoles = await page.locator("#invite-role option").evaluateAll((opts) =>
      opts.map((o) => (o as HTMLOptionElement).value)
    );
    assert.deepEqual(studioRoles, ["viewer", "editor"]);
    await page.selectOption("#invite-role", "viewer");
    await page.fill("#invite-label", "UX Audit Viewer");
    await page.click('#invite-create-form button[type="submit"]');
    await page.waitForSelector("#invite-created-url");
    const createdInviteUrl = await page.inputValue("#invite-created-url");
    assert.ok(createdInviteUrl.includes("/auth/invite/"));

    // Expand Team Roles & Origin Security accordion and assign a role
    await page.click("#team-roles-panel > summary");
    await page.waitForSelector("#studio-role-form");
    await page.fill("#role-subject", "designer@example.com");
    await page.selectOption("#role-level", "editor");
    await page.click('#studio-role-form button[type="submit"]');
    await page.waitForFunction(() =>
      (document.getElementById("roles-body")?.innerText ?? "").includes("designer@example.com")
    );

    // Expand Host-Scoped App API Secrets accordion and save a secret
    await page.click("#app-secrets-panel > summary");
    await page.waitForSelector("#app-secret-form");
    await page.fill("#app-secret-name", "STRIPE_API");
    await page.fill("#app-secret-hosts", "api.stripe.com");
    await page.fill("#app-secret-value", "sk_test_ux_audit_12345");
    await page.click('#app-secret-form button[type="submit"]');
    await page.waitForFunction(() =>
      (document.getElementById("app-secrets-body")?.innerText ?? "").includes("{{SECRET:STRIPE_API}}")
    );

    // Expand Owner Alerts accordion and save settings
    await page.click("#owner-alerts-panel > summary");
    await page.waitForSelector("#owner-alerts-form");
    await page.check("#alert-enabled");
    await page.fill("#alert-email", "alerts@example.com");
    await page.click('#owner-alerts-form button[type="submit"]');
    await page.waitForSelector(".toast");

    // Expand Git Remote accordion
    await page.click("#git-remote-panel > summary");
    await page.waitForSelector("#git-remote-form");

    // 4. Multi-viewport responsive audit with all accordions open + Ops tab + Live Approval Banner
    const pendingReq = platform.orchestrator.requestApproval({
      kind: "custom",
      title: "Run production migration",
      detail: "Applies v2 schema to live database"
    });
    await page.waitForSelector("#approval-banner");

    for (const [width, height, label] of [
      [1280, 800, "desktop-1280"],
      [768, 1024, "tablet-768"],
      [390, 844, "mobile-390"],
      [320, 568, "mobile-320"],
      [844, 390, "landscape-844"]
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(120);

      // Check Settings with all 5 accordions expanded + Approval Banner visible
      await assertNoHorizontalOverflow(`${label}-settings-expanded`);

      // On mobile viewports, verify Approval Banner buttons meet 44px touch target height
      if (width <= 390) {
        const approveRect = await page
          .locator('[data-approval-decide="approved"]')
          .first()
          .boundingBox();
        assert.ok(approveRect && approveRect.height >= 43, `Approve button too small on ${label}: ${JSON.stringify(approveRect)}`);
      }
    }

    // Approve directly from the mobile 320px/landscape Approval Banner!
    await page.setViewportSize({ width: 320, height: 568 });
    await page.click('[data-approval-decide="approved"]');
    assert.equal(await pendingReq.decision, "approved");
    await page.waitForFunction(() => !document.getElementById("approval-banner"));

    // Check Data -> Ops subtab at 320px and 390px for zero overflow and visible subtabs
    await page.tap('[data-nav-tab="data"]');
    await page.waitForSelector('[data-data-sub="ops"]');
    await page.tap('[data-data-sub="ops"]');
    await page.waitForSelector("#ops-cron-card");
    for (const [width, height, label] of [
      [320, 568, "mobile-320-ops"],
      [390, 844, "mobile-390-ops"],
      [768, 1024, "tablet-768-ops"]
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(100);
      await assertNoHorizontalOverflow(label);
    }

    // 5. Redeem the Studio Viewer invite in a brand-new isolated browser context
    // Verify clean read-only UX: role pill shown, calm workbench role notice (no xterm 403 error), Publish disabled
    const viewerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const viewerPage = await viewerCtx.newPage();
    const viewerErrors: string[] = [];
    viewerPage.on("pageerror", (err) => viewerErrors.push(err.message));

    await viewerPage.goto(createdInviteUrl);
    await viewerPage.waitForSelector("#workbench-role-notice");
    const rolePillText = await viewerPage.locator("#topbar-role-pill").innerText();
    assert.match(rolePillText, /viewer/i);
    const publishDisabled = await viewerPage.locator("#btn-publish").isDisabled();
    assert.equal(publishDisabled, true);
    // Ensure zero danger toasts appeared from terminal:attach on page load
    await viewerPage.waitForTimeout(400);
    const dangerToasts = await viewerPage.locator(".toast-danger").count();
    assert.equal(dangerToasts, 0, "Viewer should not receive a 403 danger toast on load");
    assert.deepEqual(viewerErrors, []);
    await viewerCtx.close();

    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join("; ")}`);
  } finally {
    await browser.close();
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
