import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { createAlohaPlatform } from "../src/server/index.js";
import { validateGitRemoteUrl } from "../src/server/versioning/git-remote.js";
import { validateSingleFileContent } from "../src/server/security/lua-gate.js";

function extractCookie(setCookie: string | null): string {
  return (setCookie ?? "").split(";")[0];
}

test("Studio RBAC, Invite Links (Studio & Live), Origin Security, Approvals, Durable Jobs, Preview Persona & Git Remote Sync", async () => {
  const prevAllowLocalGit = process.env.ALOHA_ALLOW_LOCAL_GIT_REMOTE;
  process.env.ALOHA_ALLOW_LOCAL_GIT_REMOTE = "1";

  const dir = mkdtempSync(join(tmpdir(), "aloha-rbac-git-"));
  const bareRepo = join(dir, "remote.git");
  execFileSync("git", ["init", "--bare", "--initial-branch=main", bareRepo]);

  const platform = await createAlohaPlatform({
    dataDir: join(dir, "data"),
    runDir: join(dir, "run"),
    studioPort: 0,
    livePort: 0,
    host: "127.0.0.1",
    devAuth: true
  });

  try {
    // 1. Admin login + Sec-Fetch-Site cross-site guard
    const loginRes = await fetch(`${platform.studioUrl}/auth/dev-login`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1" },
      body: JSON.stringify({ username: "owner", name: "Owner" })
    });
    assert.equal(loginRes.status, 200);
    const adminCookie = extractCookie(loginRes.headers.get("set-cookie"));

    const crossSiteRes = await fetch(`${platform.studioUrl}/api/bootstrap`, {
      headers: {
        cookie: adminCookie,
        "sec-fetch-site": "cross-site"
      }
    });
    assert.equal(crossSiteRes.status, 403);

    // 2. Lua Gate emits non-blocking STUDIO_PATH_REF warning (does not block valid app)
    const gateRes = await validateSingleFileContent(
      "views/index.etlua",
      `<a href="/_studio/">Studio</a>`,
      { safeMode: true }
    );
    assert.equal(gateRes.passed, true);
    assert.ok(gateRes.warnings.some((w) => w.code === "STUDIO_PATH_REF"));

    // 3. Create Studio Viewer invite (maxUses=1) & Studio Editor invite (maxUses=2)
    const viewerInvRes = await fetch(`${platform.studioUrl}/api/invites`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: adminCookie },
      body: JSON.stringify({
        scope: "studio",
        role: "viewer",
        label: "External Reviewer",
        maxUses: 1,
        ttlSeconds: 3600
      })
    });
    assert.equal(viewerInvRes.status, 200);
    const viewerInvData = (await viewerInvRes.json()) as {
      invite: { id: string; role: string; maxUses: number };
      token: string;
      url: string;
    };
    assert.equal(viewerInvData.invite.role, "viewer");

    const editorInvRes = await fetch(`${platform.studioUrl}/api/invites`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: adminCookie },
      body: JSON.stringify({
        scope: "studio",
        role: "editor",
        label: "Collaborator",
        maxUses: 2,
        ttlSeconds: 3600
      })
    });
    assert.equal(editorInvRes.status, 200);
    const editorInvData = (await editorInvRes.json()) as { invite: { id: string }; token: string };

    // Redeem viewer invite
    const redeemViewer = await fetch(`${platform.studioUrl}/auth/invite/${encodeURIComponent(viewerInvData.token)}`, {
      redirect: "manual"
    });
    assert.equal(redeemViewer.status, 302);
    const viewerCookie = extractCookie(redeemViewer.headers.get("set-cookie"));
    assert.ok(viewerCookie.startsWith("aloha_studio_sid="));

    // Second redemption of maxUses=1 invite must fail (403/410)
    const redeemViewerAgain = await fetch(
      `${platform.studioUrl}/auth/invite/${encodeURIComponent(viewerInvData.token)}`,
      { redirect: "manual" }
    );
    assert.equal(redeemViewerAgain.status, 403);

    // Viewer can read bootstrap, gets role="viewer", cannot edit files or publish or read admin secrets
    const viewerBoot = await fetch(`${platform.studioUrl}/api/bootstrap`, {
      headers: { cookie: viewerCookie }
    });
    assert.equal(viewerBoot.status, 200);
    const viewerBootJson = (await viewerBoot.json()) as { user: { role: string }; secrets: unknown[] };
    assert.equal(viewerBootJson.user.role, "viewer");
    assert.deepEqual(viewerBootJson.secrets, []);

    const viewerWrite = await fetch(`${platform.studioUrl}/api/files/content`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: viewerCookie },
      body: JSON.stringify({ path: "README.txt", content: "denied" })
    });
    assert.equal(viewerWrite.status, 403);

    const viewerPublish = await fetch(`${platform.studioUrl}/api/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: viewerCookie },
      body: JSON.stringify({})
    });
    assert.equal(viewerPublish.status, 403);

    // Redeem editor invite: editor CAN edit files, CANNOT publish or manage settings or use WS terminal
    const redeemEditor = await fetch(`${platform.studioUrl}/auth/invite/${encodeURIComponent(editorInvData.token)}`, {
      redirect: "manual"
    });
    assert.equal(redeemEditor.status, 302);
    const editorCookie = extractCookie(redeemEditor.headers.get("set-cookie"));

    const editorWrite = await fetch(`${platform.studioUrl}/api/files/content`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: editorCookie },
      body: JSON.stringify({ path: "notes.txt", content: "editor allowed\n" })
    });
    assert.equal(editorWrite.status, 200);

    const editorPublish = await fetch(`${platform.studioUrl}/api/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: editorCookie },
      body: JSON.stringify({})
    });
    assert.equal(editorPublish.status, 403);

    // Editor WebSocket terminal:attach must be rejected with terminal:error
    const wsUrl = platform.studioUrl.replace(/^http/, "ws") + "/ws";
    const wsErr = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { headers: { cookie: editorCookie, origin: platform.studioUrl } });
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("Timed out waiting for WS error"));
      }, 5000);
      ws.on("open", () => {
        ws.send(JSON.stringify({ type: "terminal:attach", sessionId: "shell-1" }));
      });
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type?: string; error?: string; message?: string };
        if (msg.type === "terminal:error" || msg.type === "error") {
          clearTimeout(timer);
          ws.close();
          resolve(msg.error ?? msg.message ?? "");
        }
      });
      ws.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    assert.match(wsErr, /admin/i);

    // Revoking viewer invite immediately invalidates viewer session
    const revokeViewer = await fetch(`${platform.studioUrl}/api/invites/${encodeURIComponent(viewerInvData.invite.id)}`, {
      method: "DELETE",
      headers: { "x-aloha-studio": "1", cookie: adminCookie }
    });
    assert.equal(revokeViewer.status, 200);

    const viewerAfterRevoke = await fetch(`${platform.studioUrl}/api/bootstrap`, {
      headers: { cookie: viewerCookie }
    });
    assert.equal(viewerAfterRevoke.status, 403);

    // 4. Studio role assignments CRUD
    const assignRoleRes = await fetch(`${platform.studioUrl}/api/roles`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: adminCookie },
      body: JSON.stringify({ subject: "alice@example.com", kind: "user", role: "editor" })
    });
    assert.equal(assignRoleRes.status, 200);
    const rolesJson = (await assignRoleRes.json()) as { roles: Array<{ subject: string; role: string }> };
    assert.ok(rolesJson.roles.some((r) => r.subject === "alice@example.com" && r.role === "editor"));

    // 5. Live Site accessMode="invite" + Live Invite link + revocation
    const setInviteMode = await fetch(`${platform.studioUrl}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: adminCookie },
      body: JSON.stringify({ accessMode: "invite" })
    });
    assert.equal(setInviteMode.status, 200);

    // Unauthenticated live request should be gated (403 invite-only page)
    const blockedLive = await fetch(`${platform.liveUrl}/`, { redirect: "manual" });
    assert.equal(blockedLive.status, 403);

    const liveInvRes = await fetch(`${platform.studioUrl}/api/invites`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: adminCookie },
      body: JSON.stringify({
        scope: "live",
        role: "member",
        label: "VIP Tester",
        maxUses: 2,
        ttlSeconds: 3600
      })
    });
    assert.equal(liveInvRes.status, 200);
    const liveInvData = (await liveInvRes.json()) as { invite: { id: string }; token: string };

    const redeemLive = await fetch(
      `${platform.liveUrl}/__aloha_access/invite/${encodeURIComponent(liveInvData.token)}`,
      { redirect: "manual" }
    );
    assert.equal(redeemLive.status, 302);
    const visitorCookie = extractCookie(redeemLive.headers.get("set-cookie"));
    assert.ok(visitorCookie.startsWith("aloha_visitor_sid="));

    const allowedLive = await fetch(`${platform.liveUrl}/`, { headers: { cookie: visitorCookie } });
    assert.equal(allowedLive.status, 200);

    // Revoke live invite -> visitor immediately loses access
    await fetch(`${platform.studioUrl}/api/invites/${encodeURIComponent(liveInvData.invite.id)}`, {
      method: "DELETE",
      headers: { "x-aloha-studio": "1", cookie: adminCookie }
    });
    const blockedAfterRevoke = await fetch(`${platform.liveUrl}/`, {
      headers: { cookie: visitorCookie },
      redirect: "manual"
    });
    assert.equal(blockedAfterRevoke.status, 403);

    // 6. Durable Agent Jobs idempotency & crash recovery + Approval Gate
    const job1 = platform.eventsDb.enqueueAgentJob({
      requestId: "req-idem-001",
      trigger: "chat",
      promptPreview: "Add invoice page"
    });
    const job1Dup = platform.eventsDb.enqueueAgentJob({
      requestId: "req-idem-001",
      trigger: "chat",
      promptPreview: "Add invoice page"
    });
    assert.equal(job1.deduplicated, false);
    assert.equal(job1Dup.deduplicated, true);
    assert.equal(job1Dup.job.id, job1.job.id);

    // Simulate a running job left behind before restart
    platform.eventsDb.updateAgentJobStatus(job1.job.id, "running");
    const recovered = platform.eventsDb.recoverInterruptedRuns();
    assert.ok(recovered.interruptedJobs >= 1);
    const jobsList = platform.eventsDb.listAgentJobs(10);
    const foundJob = jobsList.find((j) => j.id === job1.job.id);
    assert.equal(foundJob?.status, "interrupted");

    // Approval gate round-trip (request + resolve via API)
    const { approval, decision } = platform.orchestrator.requestApproval({
      kind: "cleanup",
      title: "Delete old drafts",
      detail: "Removes 3 expired records"
    });
    const resolveRes = await fetch(`${platform.studioUrl}/api/approvals/${encodeURIComponent(approval.id)}/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: adminCookie },
      body: JSON.stringify({ decision: "approved" })
    });
    assert.equal(resolveRes.status, 200);
    assert.equal(await decision, "approved");

    // 7. Preview Persona switcher (guest / member / admin)
    // Switch to portal-auth or test persona header & preview token minting
    const personaRes = await fetch(`${platform.studioUrl}/api/preview/persona`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: adminCookie },
      body: JSON.stringify({ persona: "admin" })
    });
    assert.equal(personaRes.status, 200);
    const personaJson = (await personaRes.json()) as {
      ok: boolean;
      persona: string;
      previewToken: string;
      previewUrl: string;
    };
    assert.equal(personaJson.persona, "admin");
    assert.ok(personaJson.previewToken.length > 20);
    assert.ok(personaJson.previewUrl.includes("__aloha_preview_token="));

    // 8. Git Remote URL SSRF validator + Push & Pull against local bare repo
    assert.throws(() => validateGitRemoteUrl("http://127.0.0.1/repo.git"), /https/i);
    assert.throws(() => validateGitRemoteUrl("https://localhost/repo.git"), /private|local/i);
    assert.throws(() => validateGitRemoteUrl("https://169.254.169.254/repo.git"), /private|local/i);
    assert.equal(validateGitRemoteUrl("https://github.com/example/app.git"), "https://github.com/example/app.git");

    const saveRemote = await fetch(`${platform.studioUrl}/api/git-remote`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: adminCookie },
      body: JSON.stringify({ url: bareRepo, branch: "main", enabled: true })
    });
    assert.equal(saveRemote.status, 200);

    const pushRes = await fetch(`${platform.studioUrl}/api/git-remote/push`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: adminCookie },
      body: JSON.stringify({})
    });
    assert.equal(pushRes.status, 200);
    const pushJson = (await pushRes.json()) as { ok: boolean; result: { headSha?: string } };
    assert.equal(pushJson.ok, true);
    assert.ok((pushJson.result.headSha ?? "").length >= 7);

    // Clone bare repo to a second working tree, push an upstream commit, then pull into ALOHA draft
    const peerDir = join(dir, "peer");
    execFileSync("git", ["clone", bareRepo, peerDir]);
    execFileSync("git", ["config", "user.name", "Peer"], { cwd: peerDir });
    execFileSync("git", ["config", "user.email", "peer@example.com"], { cwd: peerDir });
    const { writeFileSync, readFileSync } = await import("node:fs");
    writeFileSync(join(peerDir, "synced-from-remote.txt"), "hello from upstream\n");
    execFileSync("git", ["add", "synced-from-remote.txt"], { cwd: peerDir });
    execFileSync("git", ["commit", "-m", "Upstream change"], { cwd: peerDir });
    execFileSync("git", ["push", "origin", "main"], { cwd: peerDir });

    const pullRes = await fetch(`${platform.studioUrl}/api/git-remote/pull`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aloha-studio": "1", cookie: adminCookie },
      body: JSON.stringify({})
    });
    assert.equal(pullRes.status, 200);
    const pullJson = (await pullRes.json()) as { ok: boolean; changed: boolean };
    assert.equal(pullJson.ok, true);
    assert.equal(pullJson.changed, true);
    assert.equal(
      readFileSync(join(platform.timeMachine.options.appRepoDir, "synced-from-remote.txt"), "utf8"),
      "hello from upstream\n"
    );
  } finally {
    if (prevAllowLocalGit === undefined) delete process.env.ALOHA_ALLOW_LOCAL_GIT_REMOTE;
    else process.env.ALOHA_ALLOW_LOCAL_GIT_REMOTE = prevAllowLocalGit;
    await platform.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
