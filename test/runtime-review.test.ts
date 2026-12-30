import assert from "node:assert/strict";
import { appendFileSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { firefox } from "playwright-core";
import { databaseContext } from "../src/server/agents/agent-orchestrator.js";
import { appendCoordinationEvent } from "../src/server/agents/run-log.js";
import { AppRouterServer } from "../src/server/app-router.js";
import { DataInspector } from "../src/server/data-inspector.js";
import { EventsDb } from "../src/server/db/events-db.js";
import { configureInsights, countPage } from "../src/server/insights.js";
import { readRuntimeLog } from "../src/server/runtime/openresty-manager.js";
import { StudioAuth, type StudioUser } from "../src/server/security/studio-auth.js";
import { MetadataCache, withPageMetadata } from "../src/server/site-metadata.js";
import { StudioServer } from "../src/server/studio-server.js";
import type { SiteConfig } from "../src/shared/types.js";

test("OIDC binds state, nonce, expiry and UserInfo to the same identity and redacts token errors", async () => {
  const issuer = "https://identity.invalid";
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  let token = "";
  const auth = new StudioAuth({
    oidc: {
      issuer, clientId: "studio", clientSecret: "synthetic", authorizationEndpoint: issuer + "/authorize",
      tokenEndpoint: issuer + "/token", userinfoEndpoint: issuer + "/userinfo", jwksUri: issuer + "/keys"
    },
    fetchImpl: async url => {
      switch (String(url)) {
        case issuer + "/keys": return Response.json({ keys: [await exportJWK(publicKey)] });
        case issuer + "/userinfo": return Response.json({ sub: "other", groups: ["admins"] });
        case issuer + "/token": return token ? Response.json({ id_token: token, access_token: "dummy" }) :
          new Response("private provider message", { status: 400 });
        default: throw Error("Unexpected endpoint");
      }
    }
  });
  const callback = async (mode: "missing" | "exchange" | "nonce" | "expiry" | "valid") => {
    const {state, oidcStateCookie, url} = await auth.createAuthorizationUrl();
    const nonce = mode === "nonce" ? 123 : new URL(url).searchParams.get("nonce");
    const jwt = new SignJWT({ nonce }).setProtectedHeader({ alg: "ES256" }).setAudience("studio")
      .setIssuer(issuer).setIssuedAt().setSubject("user");
    if (mode !== "expiry") jwt.setExpirationTime("5m");
    token = mode === "exchange" ? "" : await jwt.sign(privateKey);
    return auth.handleOidcCallback({ code: "synthetic", state, oidcStateCookie: mode === "missing" ? undefined : oidcStateCookie });
  };
  await assert.rejects(callback("missing"), /state cookie/);
  await assert.rejects(callback("exchange"), /token exchange failed \(400\)$/);
  await assert.rejects(callback("nonce"), /nonce mismatch/);
  await assert.rejects(callback("expiry"), /exp/);
  const { user } = await callback("valid");
  assert.equal(user.id, "user");
  assert.equal(user.groups, undefined);
});

test("Anonymous metadata cache repairs malformed canonical and social URLs and follows content changes", () => {
  const cache = new MetadataCache();
  const site = { siteName: "Example", liveOriginUrl: "https://example.invalid" };
  const source = '<head><link rel="canonical" href="https://["><meta property="og:image" content="http://["></head><body><h1>First</h1></body>';
  const output = withPageMetadata(source, site, "/welcome", cache);
  assert.ok(output.includes('rel="canonical" href="https://example.invalid/welcome"'));
  assert.ok(output.includes('property="og:image" content="https://example.invalid/__aloha/share-'));
  assert.equal(withPageMetadata(source, site, "/welcome", cache), output);
  assert.equal(cache.size, 1);
  assert.match(withPageMetadata(source.replace("First", "Next"), site, "/welcome", cache), /og:title" content="Next/);
  assert.equal(cache.size, 2);
  for (let i = 0; i < 80; i++) withPageMetadata(source, site, "/page/" + i, cache);
  assert.equal(cache.size, 64);
});

test("Agent and runtime logs stay bounded without modifying linked files", t => {
  const dir = mkdtempSync(join(tmpdir(), "logs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, ".aloha-agents.log"), file = join(dir, "error.log");
  writeFileSync(file, "untouched");
  symlinkSync(file, log);
  appendCoordinationEvent(dir, "skipped");
  assert.throws(() => readRuntimeLog(log, 0));
  rmSync(log);
  linkSync(file, log);
  appendCoordinationEvent(dir, "skipped");
  assert.equal(readRuntimeLog(log, 0), undefined);
  assert.equal(readFileSync(file, "utf8"), "untouched");
  rmSync(log);
  writeFileSync(log, "old\n".repeat(150000));
  appendCoordinationEvent(dir, "done\nnow");
  assert.ok(statSync(log).size <= 500 * 1024);
  assert.match(readFileSync(log, "utf8"), /done now\n$/);
  writeFileSync(file, "line\n".repeat(900000));
  const rotated = readRuntimeLog(file, 0)!;
  assert.equal(rotated.text.length, 64 * 1024);
  assert.equal(statSync(file).size, 0);
  appendFileSync(file, "new");
  assert.equal(readRuntimeLog(file, rotated.offset)?.text, "new");
});

test("Agent schema context includes both engines without row values, defaults, auth tables or driver errors", async t => {
  const dir = mkdtempSync(join(tmpdir(), "schema-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "draft.db");
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE bookings(email TEXT DEFAULT 'private-default');
    INSERT INTO bookings VALUES ('private@example.invalid');
    CREATE TABLE _aloha_users(password TEXT)`);
  db.close();
  const reader = new DataInspector(path, true);
  const context = await databaseContext(reader, async () => "PostgreSQL events(title text)");
  assert.match(context, /Preview SQLite schema: .*bookings.*email.*TEXT/);
  assert.match(context, /Live schema: PostgreSQL events/);
  assert.doesNotMatch(context, /private|rowCount|_aloha_users|password/);
  const error = await databaseContext(reader, async () => { throw Error("private host or credential"); });
  assert.match(error, /Live schema unavailable/);
  assert.doesNotMatch(error, /private/);
});

test("Buffered counts are visible to reports and honor policy changes and shutdown", t => {
  const dir = mkdtempSync(join(tmpdir(), "counts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "events.db");
  const db = new EventsDb(path);
  const reader = new DatabaseSync(path, { readOnly: true });
  t.after(() => reader.close());
  const stored = () => reader.prepare("SELECT SUM(views) AS hits FROM insight_daily").get()?.hits;
  configureInsights(db, ["/"]);
  for (let i = 0; i < 100; i++) countPage(db, "GET", "/", {});
  assert.equal(stored(), null);
  assert.equal([...db.viewRows("", "9999", "")][0].views, 100);
  assert.equal(stored(), 100);
  countPage(db, "GET", "/", {});
  configureInsights(db, []);
  assert.equal(stored(), null);
  configureInsights(db, ["/"]);
  countPage(db, "GET", "/", {});
  db.close();
  assert.equal(stored(), 1);
});

test("Handoffs and direct private requests require the current Studio administrator role", async t => {
  const dir = mkdtempSync(join(tmpdir(), "private-"));
  const socket = join(dir, "app.sock");
  const db = new EventsDb(":memory:");
  const auth = new StudioAuth({ sessionSecret: "test-secret-0123456789abcdef" });
  const upstream = http.createServer((req, res) => {
    res.end(JSON.stringify([req.headers["x-aloha-cloudron-role"],
      Buffer.from(req.headers["x-aloha-cloudron-name"] as string, "latin1").toString()]));
  });
  await new Promise<void>(resolve => upstream.listen(socket, resolve));
  const cfg = { accessMode: "only_me" } as SiteConfig;
  const studio = new StudioServer({
    host: "127.0.0.1", port: 0, toolsDir: dir, webDistDir: dir, eventsDb: db, getSiteConfig: () => cfg,
    getLiveOriginUrl: () => cfg.liveOriginUrl, allowedStudioUsers: ["owner"],
    studioAuth: auth, timeMachine: { options: { appRepoDir: dir } }, orchestrator: { isBusy: () => false }
  } as never);
  const router = new AppRouterServer({
    host: "127.0.0.1", port: 0, previewSocketPath: socket, getLiveSocketPath: () => socket, studioAuth: auth,
    getSiteConfig: () => cfg, eventsDb: db, isLiveAdmin: user => studio.isLiveAdmin(user), vault: {} as never, selfHeal: {} as never
  });
  t.after(async () => {
    await router.stop();
    await studio.stop();
    upstream.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  cfg.studioOriginUrl = "http://127.0.0.1:" + (await studio.start()).port;
  cfg.liveOriginUrl = "http://127.0.0.1:" + (await router.start()).port;
  const user: StudioUser = { id: "editor", username: "editor", name: "Zoë 松", groups: ["admins"], authMode: "oidc" };
  const options = { headers: { cookie: "aloha_studio_sid=" + await auth.signSessionToken(user) }, redirect: "manual" as const };
  const handoff = () => fetch(cfg.studioOriginUrl + "/auth/live-handoff", options);
  const direct = () => fetch(cfg.liveOriginUrl, options);
  db.upsertStudioRole("editor", "user", "editor");
  assert.equal((await handoff()).status, 403);
  assert.equal((await direct()).status, 403);
  db.upsertStudioRole("editor", "user", "admin");
  assert.deepEqual(await (await direct()).json(), ["admin", user.name]);
  const redirect = (await handoff()).headers.get("location")!;
  assert.equal((await fetch(redirect, { redirect: "manual" })).status, 302);
  const legacy = await auth.signVisitorToken({
    accessMode: "only_me", purpose: "live_sso", ssoUser: { ...user, role: "admin" }
  });
  assert.equal((await fetch(cfg.liveOriginUrl, { headers: { cookie: "aloha_live_sso=" + legacy } })).status, 403);
  db.deleteStudioRole("editor", "user");
  assert.equal((await direct()).status, 403);
  cfg.accessMode = "cloudron_team";
  assert.equal((await fetch(redirect, { redirect: "manual" })).status, 403);
  assert.deepEqual(await (await direct()).json(), ["member", user.name]);
  const invite = db.createInvite({ scope: "studio", role: "editor", label: "test" }).invite;
  options.headers.cookie = "aloha_studio_sid=" + await auth.signSessionToken({ ...user, authMode: "invite", inviteId: invite.id });
  assert.equal((await handoff()).status, 403);
  assert.equal((await direct()).status, 403);
});

test("Sandboxed preview search, picker and client diagnostics keep the draft grant private", async t => {
  const dir = mkdtempSync(join(tmpdir(), "draft-")), socket = join(dir, "app.sock");
  const auth = new StudioAuth({ sessionSecret: "test-secret-0123456789abcdef" });
  const cfg = { accessMode: "only_me", siteName: "Test" } as SiteConfig;
  const token = await auth.signPreviewToken({ mode: "preview" });
  const previewErrorLogPath = join(dir, "error.log");
  writeFileSync(previewErrorLogPath, '[error] app.lua:92: private SQL value, request: "GET /?token=private"\n');
  const upstream = http.createServer((req, res) => {
    res.setHeader("content-type", "text/html");
    if (req.url === "/broken") return res.writeHead(500).end("500 Internal Server Error");
    if (req.url === "/results?q=hello") return res.end("<body><h1>Found</h1></body>");
    res.end('<body><form action="/results" method="get"><input type="hidden" name="q" value="hello"><button>Search</button></form></body>');
  });
  await new Promise<void>(resolve => upstream.listen(socket, resolve));
  const reports: unknown[] = [];
  const router = new AppRouterServer({
    host: "127.0.0.1", port: 0, previewSocketPath: socket, getLiveSocketPath: () => "unused", studioAuth: auth,
    getSiteConfig: () => cfg, vault: {} as never, previewErrorLogPath,
    selfHeal: { reportError: async (event: unknown) => { reports.push(event); } } as never,
  });
  const parent = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end('<iframe sandbox="allow-scripts allow-forms" src="' + cfg.liveOriginUrl + '/?__aloha_preview_token=' + token + '"></iframe>' +
      '<script>const frame=document.querySelector("iframe"); const channel="a".repeat(32);' +
      'const send=type=>frame.contentWindow.postMessage({type,channel,enabled:true},"*");' +
      'frame.onload=()=>send("aloha:init");onmessage=e=>{if(e.data.type==="aloha:ready"){send("aloha:toggle-picker");document.title="ready"}' +
      'if(e.data.type==="aloha:element-selected"){document.title=e.data.element.htmlSnippet; frame.contentWindow.postMessage({type:"aloha:toggle-picker",channel,enabled:false},"*")}}</script>');
  });
  await new Promise<void>(resolve => parent.listen(0, "127.0.0.1", resolve));
  cfg.liveOriginUrl = "http://127.0.0.1:" + (await router.start()).port;
  cfg.studioOriginUrl = "http://127.0.0.1:" + (parent.address() as {port: number}).port;
  t.after(async () => {
    await router.stop();
    upstream.close();
    parent.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const browser = await firefox.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(cfg.studioOriginUrl);
  await page.waitForFunction(() => document.title === "ready");
  const frame = page.frameLocator("iframe");
  await frame.locator("form").click({ position: {x: 100, y: 10} });
  await page.waitForFunction(() => document.title.startsWith("<form"));
  assert.doesNotMatch(await page.title(), /__aloha_draft|hello/);
  const report = page.waitForResponse(r => r.request().method() === "POST" && r.url().includes("/__errors"));
  await frame.locator("form").evaluate(() => window.dispatchEvent(new ErrorEvent("error", { message: "TypeError: private" })));
  assert.equal((await report).status(), 204);
  assert.match(JSON.stringify(reports), /TypeError/);
  assert.doesNotMatch(JSON.stringify(reports), /__aloha_draft|private/);
  await frame.getByRole("button").click();
  await frame.getByText("Found").waitFor();
  const err = await fetch(cfg.liveOriginUrl + "/broken?__aloha_preview_token=" + token);
  assert.equal(err.status, 500);
  const diagnostic = await err.text();
  assert.match(diagnostic, /app\.lua:92/);
  assert.doesNotMatch(diagnostic, /private SQL|token=private/);
});
