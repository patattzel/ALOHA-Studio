import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { firefox } from "playwright-core";
import { AppRouterServer } from "../src/server/app-router.js";
import { StudioAuth, type StudioUser } from "../src/server/security/studio-auth.js";
import type { SiteConfig } from "../src/shared/types.js";

const studio = "https://studio.test.invalid";
const live = "https://site.test.invalid";
const user: StudioUser = { id: "1", username: "owner", groups: ["owner"], name: "Example Owner", authMode: "oidc" };

async function fixture(t: TestContext) {
  const cfg = { accessMode: "only_me", studioOriginUrl: studio, liveOriginUrl: live, siteName: "Test" } as SiteConfig;
  const auth = new StudioAuth({ env: { CLOUDRON_APP_ORIGIN: studio, LIVE_DOMAIN: new URL(live).host } });
  const dir = mkdtempSync(join(tmpdir(), "live-origin-"));
  const socket = join(dir, "app.sock");
  let allowed = true;
  const probe = (req: http.IncomingMessage) => JSON.stringify({
    url: req.url, cookie: req.headers.cookie, role: req.headers["x-aloha-cloudron-role"],
    persona: req.headers["x-aloha-preview-persona"], referer: req.headers.referer
  });
  const app = http.createServer((req, res) => {
    res.setHeader("Set-Cookie", ["siteValue=safe; Domain=test.invalid; Path=/", "__Host-aloha_live_sso=injected",
      "aloha_studio_sid=injected", "__Host-aloha_oidc_state=injected", "__Host-aloha_tab=injected"]);
    res.setHeader("Clear-Site-Data", '"cookies"');
    res.setHeader("Cache-Control", "public, max-age=3600");
    if (req.url === "/" || req.url === "/next") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("Content-Security-Policy", "frame-ancestors *; sandbox allow-same-origin");
      return res.end('<body><a href="/next">Next</a><p>' + req.url + "</p></body>");
    }
    res.end(probe(req));
  });
  app.on("upgrade", (req, socket) => {
    const body = probe(req);
    socket.end("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
  });
  app.listen(socket);
  await once(app, "listening");
  const router = new AppRouterServer({
    host: "127.0.0.1", port: 0, previewSocketPath: socket, getLiveSocketPath: () => socket,
    studioAuth: auth, getSiteConfig: () => cfg, vault: {} as never, selfHeal: {} as never,
    isLiveAdmin: u => allowed && !!u.groups?.includes("owner")
  });
  const { port } = await router.start();
  t.after(async () => {
    await router.stop();
    app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function request(path: string, headers: http.OutgoingHttpHeaders = {}, method = "GET") {
    return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      http.request({
        host: "127.0.0.1", port, path, agent: false, method: method === "WS" ? "GET" : method,
        headers: { host: new URL(live).host, ...(method === "WS" ? { connection: "Upgrade", upgrade: "websocket" } : {}), ...headers }
      }, res => {
        let body = "";
        res.on("data", chunk => body += chunk);
        res.on("end", () => resolve({ body, status: res.statusCode!, headers: res.headers }));
      }).on("error", reject).end();
    });
  }
  return { auth, cfg, request, revoke: () => { allowed = false; } };
}

test("Cloudron Live rejects wrong hosts, Studio credentials and previous handoffs on HTTP and upgrades", async t => {
  const { request, auth, revoke } = await fixture(t);
  const editor = "__Host-aloha_studio=" + await auth.signSessionToken(user);
  const token = await auth.signPreviewToken({ mode: "preview", sub: user.id });
  const copied = editor + "; aloha_preview_token=" + token;
  const handle = auth.issueLiveHandoff(user, "only_me");
  const sso = "/__aloha_access/sso?token=" + handle + "&returnTo=%2Fpage";
  assert.equal((await request(sso, { host: new URL(studio).host })).status, 421);
  assert.equal((await request("/_studio/")).status, 404);
  assert.equal((await request("/script", { "service-worker": "script" })).status, 403);
  assert.equal((await request("/check", { cookie: copied })).status, 403);
  const login = await request(sso);
  assert.equal(login.status, 302);
  assert.equal(login.headers.location, "/page");
  assert.equal(login.headers["referrer-policy"], "no-referrer");
  const issued = login.headers["set-cookie"]![0];
  assert.match(issued, /^__Host-aloha_live_sso=.+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=43200; Secure$/);
  assert.equal((await request(sso)).status, 403);
  const signed = issued.split(";")[0];
  const cookie = signed + "; " + copied + "; siteValue=live; __Host-aloha_oidc_state=secret";
  for (const method of ["GET", "WS"]) {
    assert.equal((await request("/check", { host: "bad.invalid", "x-forwarded-host": new URL(live).host, cookie }, method)).status, 421);
    assert.equal((await request("/check", { cookie: copied }, method)).status, 403);
    assert.equal((await request("/check", { cookie: signed.replace("__Host-", "") }, method)).status, 403);
    const result = await request("/check", { cookie, origin: live, "x-aloha-cloudron-role": "forged" }, method);
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.body), { url: "/check", cookie: "siteValue=live", role: "admin" });
    if (method === "GET") {
      assert.deepEqual(result.headers["set-cookie"], ["siteValue=safe; Path=/"]);
      assert.equal(result.headers["clear-site-data"], undefined);
      assert.equal(result.headers["cache-control"], "private, no-store");
    }
  }
  auth.invalidateLiveSessions(user.id);
  assert.equal((await request("/check", { cookie })).status, 403);
  const renewed = await request("/__aloha_access/sso?token=" + auth.issueLiveHandoff(user, "only_me"));
  const current = renewed.headers["set-cookie"]![0].split(";")[0];
  revoke();
  assert.equal((await request("/check", { cookie: current })).status, 403);
  assert.equal((await request("/check", { cookie: current }, "WS")).status, 403);
});

test("Split preview transfers persona once, isolates cookies, constrains CSP and invalidates grants at logout", async t => {
  const { request, auth, cfg } = await fixture(t);
  const token = await auth.signPreviewToken({ mode: "preview", sub: user.id, persona: "member" });
  auth.registerPreviewPersonaSession(token, "sample-session");
  const path = "/?__aloha_preview_token=" + token;
  const response = await request(path, { "sec-fetch-dest": "iframe" });
  assert.equal(response.status, 303);
  assert.match(response.headers.location!, /^\/\?__aloha_draft=[a-f0-9]{48}$/);
  assert.deepEqual(response.headers["set-cookie"], [
    "aloha_frame_aloha_app_sid=sample-session; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=None; Partitioned",
    "aloha_draft_aloha_app_sid=sample-session; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax"
  ]);
  assert.equal((await request(path)).headers["set-cookie"], undefined);
  const cookie = "aloha_frame_aloha_app_sid=sample-session; aloha_app_sid=live; aloha_draft_aloha_app_sid=legacy";
  const grant = response.headers.location!.slice(1);
  const page = await request("/" + grant, { origin: "null", cookie });
  assert.equal(page.status, 200);
  assert.equal(page.headers["access-control-allow-origin"], "null");
  assert.equal(page.headers["access-control-allow-credentials"], undefined);
  assert.equal(page.headers["referrer-policy"], "no-referrer");
  assert.equal(page.headers["cache-control"], "private, no-store");
  assert.equal(page.headers["x-frame-options"], undefined);
  assert.equal(page.headers["content-security-policy"], "sandbox allow-scripts allow-forms allow-same-site-none-cookies; frame-ancestors " + studio);
  assert.ok(page.body.includes(live + "/next" + grant));
  assert.ok(!page.body.includes(token));
  assert.equal((await request("/" + grant, { origin: "https://other.invalid" })).headers["access-control-allow-origin"], undefined);
  const cors = { origin: "null", "sec-fetch-mode": "cors" };
  const preflight = await request("/check" + grant, cors, "OPTIONS");
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers["access-control-allow-credentials"], "true");
  assert.equal((await request("/check" + grant, cors)).headers["access-control-allow-credentials"], "true");
  assert.equal((await request("/check" + grant, { ...cors, origin:"https://other.invalid" })).headers["access-control-allow-credentials"], undefined);
  for (const method of ["POST", "WS"]) {
    const result = await request("/check" + grant, { origin: "null", cookie, referer: live + "/" + grant }, method);
    assert.deepEqual(JSON.parse(result.body), { url: "/check", cookie: "aloha_app_sid=sample-session", persona: "member" });
  }
  const guest = await auth.signPreviewToken({ mode: "preview", sub: user.id, persona: "guest" });
  auth.registerPreviewPersonaSession(guest, null);
  const clear = await request("/?__aloha_preview_token=" + guest);
  assert.equal(clear.headers["set-cookie"]!.length, 2);
  for (const cookie of clear.headers["set-cookie"]!) assert.match(cookie, /Max-Age=0/);
  cfg.accessMode = "public";
  for (const method of ["POST", "WS"]) {
    assert.equal((await request("/check" + grant + "&__aloha_draft=second", {}, method)).status, 403);
    assert.equal((await request("/check?__aloha_draft=", {}, method)).status, 403);
  }
  auth.invalidateLiveSessions(user.id);
  assert.equal((await request("/" + grant)).status, 403);
  assert.equal((await request(path)).status, 403);
});

test("Firefox can use the opaque Cloudron iframe across distinct HTTPS hosts", async t => {
  const { request, auth } = await fixture(t);
  const token = await auth.signPreviewToken({ mode: "preview", sub: user.id });
  // Redirect targets bypass Playwright's route interception in Firefox.
  // Start with the actual URL issued by the Live server's 303 response.
  const initial = await request("/?__aloha_preview_token=" + token, { "sec-fetch-dest": "iframe" });
  assert.equal(initial.status, 303);
  const browser = await firefox.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === studio) return route.fulfill({ contentType: "text/html", body:
      '<iframe sandbox="allow-scripts allow-forms" src="' + live + initial.headers.location + '"></iframe>' +
      '<script>const frame=document.querySelector("iframe");frame.onload=()=>frame.contentWindow.postMessage({type:"aloha:init",channel:"b".repeat(32)},"*");' +
      'onmessage=e=>{if(e.source===frame.contentWindow&&e.data.type==="aloha:ready")document.title=e.origin+e.data.route}</script>'
    });
    if (url.origin !== live) return route.abort();
    const response = await request(url.pathname + url.search, { "sec-fetch-dest": "iframe" });
    const headers = Object.fromEntries(Object.entries(response.headers)
      .filter(([name, value]) => typeof value === "string" && !["connection", "content-length", "transfer-encoding"].includes(name))) as Record<string, string>;
    await route.fulfill({ status: response.status, headers, body: response.body });
  });
  await page.goto(studio);
  await page.waitForFunction(() => document.title === "null/");
  const frame = page.frameLocator("iframe");
  assert.equal(await frame.locator("p").evaluate(() => {
    try { return parent.document.title; } catch { return "isolated"; }
  }), "isolated");
  await frame.getByText("Next").click();
  await page.waitForFunction(() => document.title === "null/next");
});

test("Same-site frames bind cookies to the initiating Studio session for HTTP, personas and upgrades", async t => {
  const { auth, cfg, request } = await fixture(t);
  const open = async (sub: string) => {
    const token = await auth.signPreviewToken({ mode:"preview", sub, persona:"member" });
    auth.registerPreviewPersonaSession(token, "persona");
    const entry = await request("/check?__aloha_preview_token="+token, {
      "sec-fetch-site":"same-site", "sec-fetch-dest":"iframe"
    });
    assert.equal(entry.status,303);
    const session = entry.headers["set-cookie"]![0];
    assert.match(session,/^aloha_sibling_[a-f0-9]{32}_aloha_app_sid=persona; Path=\/; Max-Age=43200; HttpOnly; Secure; SameSite=None$/);
    return { path:entry.headers.location!, pair:session.split(";")[0] };
  };
  const first = await open(user.id);
  const other = await open("another-user");
  assert.notEqual(first.pair,other.pair);
  const cookie = first.pair + "; aloha_app_sid=visitor; aloha_frame_aloha_app_sid=old; aloha_draft_aloha_app_sid=legacy";
  for (const method of ["GET","POST","WS"]) {
    const headers = { origin:"null", cookie, "sec-fetch-site":"cross-site" };
    const result = await request(first.path, headers, method);
    assert.equal(JSON.parse(result.body).cookie,"aloha_app_sid=persona");
    if (method === "GET") {
      assert.deepEqual(result.headers["set-cookie"],[first.pair.split("aloha_app_sid")[0]+"siteValue=safe; Path=/; HttpOnly; Secure; SameSite=None"]);
    }
    assert.ok(!JSON.parse((await request(other.path,headers,method)).body).cookie);
    cfg.accessMode = "public";
    const visitor = await request("/check", {cookie,origin:live}, method);
    assert.equal(JSON.parse(visitor.body).cookie,"aloha_app_sid=visitor");
  }
  auth.invalidateLiveSessions(user.id);
  assert.equal((await request(first.path,{cookie})).status,403);
  assert.notEqual((await open(user.id)).pair,first.pair);
});
