import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import dns from "node:dns/promises";
import { approvedPlayer, customEmbedUrl } from "../src/shared/video-player.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { EventsDb } from "../src/server/db/events-db.js";
import { StudioAuth, type StudioUser } from "../src/server/security/studio-auth.js";
import { StudioServer } from "../src/server/studio-server.js";

const studioOrigin = "https://studio.example.org";
const liveOrigin = "https://live.example.org";
const host = new URL(studioOrigin).host;
const liveHost = new URL(liveOrigin).host;
const owner: StudioUser = { id: "owner", name: "Owner", username: "owner", authMode: "oidc", groups: ["admins"] };

async function fixture(t: TestContext, fetchImpl?: typeof fetch) {
  const dir = mkdtempSync(join(tmpdir(), "cloudron-studio-"));
  writeFileSync(join(dir,"index.html"), "<html><head></head><body>Studio</body></html>");
  const eventsDb = new EventsDb(":memory:");
  const previewDbPath = join(dir, "preview.db");
  const db = new DatabaseSync(previewDbPath);
  db.exec("CREATE TABLE _aloha_users(id INTEGER PRIMARY KEY,email,display_name,password_hash,role,email_verified,disabled,created_at);" +
    "CREATE TABLE _aloha_sessions(user_id,token_hash,csrf_token,expires_at,created_at,last_seen_at);");
  db.close();
  const issuer = "https://identity.example.org";
  const auth = new StudioAuth({
    env: { CLOUDRON_APP_ORIGIN: studioOrigin, LIVE_DOMAIN: liveHost },
    devAuth: true,
    oidc: { issuer, clientId: "studio", clientSecret: "secret", authorizationEndpoint: issuer + "/authorize",
      tokenEndpoint: issuer + "/token", jwksUri: issuer + "/keys" },
    fetchImpl: fetchImpl ?? (async () => { throw Error("Unexpected external request"); })
  });
  let forwarded = 0;
  const studio = new StudioServer({
    studioAuth: auth, port: 0, host: "127.0.0.1", toolsDir: dir, webDistDir: dir, eventsDb, previewDbPath,
    getStudioOriginUrl: () => studioOrigin, getLiveOriginUrl: () => liveOrigin,
    getSiteConfig: () => ({ accessMode: "only_me" }), timeMachine: { options: { appRepoDir: dir } },
    orchestrator: { isBusy: () => false }, runtimeBackend: { ping: async () => true },
    getOpenRestySocketsHealth: async () => ({ preview: true, live: true }),
    liveAppHandler: (_req: http.IncomingMessage, res: http.ServerResponse) => { forwarded++; res.end("visitor"); },
    liveUpgradeHandler: () => { forwarded++; throw Error("Unexpected upgrade"); }
  } as never);
  const { port } = await studio.start();
  t.after(async () => {
    await studio.stop();
    eventsDb.close();
    rmSync(dir,{ recursive: true, force: true });
    assert.equal(forwarded, 0);
  });
  const request = (path: string, headers: Record<string, string> = {}, data?: object, method = data ? "POST" : "GET") =>
    new Promise<{ status: number | undefined; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      http.request({ host: "127.0.0.1", port, path, method,
        headers: { host, ...(data ? { "content-type": "application/json" } : {}), ...headers }
      }, res => {
        let body = "";
        res.on("data", chunk => body += chunk);
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }).on("error", reject).end(data && JSON.stringify(data));
    });
  const document = await request("/_studio/", { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" });
  const proof = /name="aloha-tab" content="([a-f0-9]{64})"/.exec(document.body)?.[1];
  assert.ok(proof);
  const tabCookie = document.headers["set-cookie"]![0].split(";")[0];
  assert.match(tabCookie, /^__Host-aloha_tab=/);
  const session = "__Host-aloha_studio=" + await auth.signSessionToken(owner);
  const cookie = session + "; " + tabCookie;
  const headers = { cookie, "x-aloha-tab": proof, origin: studioOrigin, "sec-fetch-site": "same-origin" };
  return { auth, port, request, proof, session, headers, eventsDb };
}

test("Cloudron Studio rejects alternate hosts, visitor routes, cross-origin calls and missing tab proofs", async t => {
  const { request, session, headers } = await fixture(t);
  assert.equal((await request("/")).headers.location, "/_studio/");
  assert.equal((await request("/health",{ host: "127.0.0.1:3000" })).status, 200);
  for (const route of ["/", "/_studio/", "/auth/callback", "/api/jobs"]) {
    assert.equal((await request(route, { ...headers, host: liveHost, "x-forwarded-host": host })).status, 421);
  }
  for (const path of ["/visitor", "/?__aloha_preview_token=bad", "/__aloha_access/sso", "/other.html"]) {
    const response = await request(path);
    assert.equal(response.status, path.startsWith("/?") ? 302 : 404);
    assert.notEqual(response.body, "visitor");
  }
  assert.equal((await request("/api/jobs", headers)).status, 200);
  assert.equal((await request("/api/jobs", { cookie: session })).status, 403);
  assert.equal((await request("/api/jobs", { ...headers, cookie: headers.cookie.replace("__Host-aloha_tab", "aloha_tab") })).status, 403);
  assert.equal((await request("/api/jobs", { ...headers, "sec-fetch-site": "same-site" })).status, 403);
  for (const origin of [liveOrigin, "null", studioOrigin + "/path", studioOrigin.replace("https://","https://user@")]) {
    assert.equal((await request("/api/jobs", { ...headers, origin })).status, 403);
    assert.equal((await request("/auth/logout", { ...headers, origin }, {})).status, 403);
  }
  const { origin, ...noOrigin } = headers;
  assert.equal((await request("/auth/logout", noOrigin, {})).status, 403);
  assert.equal((await request("/api/preview/persona", noOrigin, {})).status, 403);
  assert.equal((await request("/auth/dev-login", headers, {})).status, 403);
});

test("Cloudron login pins the OIDC callback and only accepts host-bound state", async t => {
  const { request, auth } = await fixture(t);
  assert.equal(auth.isDevAuthEnabled(), false);
  const unsafe = new StudioAuth({ env: { CLOUDRON_APP_ORIGIN: studioOrigin },
    oidc: { issuer: "https://identity.example.org", clientId: "studio", clientSecret: "test",
      authorizationEndpoint: "https://identity.example.org/login", tokenEndpoint: "http://identity.example.org/token",
      jwksUri: "https://identity.example.org/keys" } });
  await assert.rejects(unsafe.createAuthorizationUrl(), /HTTPS/);
  await assert.rejects(auth.signPreviewToken({ mode: "preview" }), /Studio user/);
  const login = await request("/auth/login");
  const url = new URL(login.headers.location!);
  assert.equal(url.searchParams.get("redirect_uri"), studioOrigin + "/auth/callback");
  const stateCookie = login.headers["set-cookie"]![0];
  assert.match(stateCookie,/^__Host-aloha_oidc_state=.*; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
  const badCookie = stateCookie.split(";")[0].replace("__Host-", "");
  const callback = await request("/auth/callback?code=bad&state=" + url.searchParams.get("state"), { cookie: badCookie });
  assert.equal(callback.status, 401);
  assert.match(callback.body, /state cookie mismatch/);
  await assert.rejects(auth.createAuthorizationUrl({ redirectUri: liveOrigin + "/auth/callback" }), /redirect URI/);
  const pending = await auth.createAuthorizationUrl();
  await assert.rejects(auth.handleOidcCallback({ ...pending, code: "bad", redirectUri: liveOrigin + "/auth/callback" }), /redirect URI/);
});

test("Cloudron Studio issues one-time Live and persona transfers and revokes outstanding sessions on logout", async t => {
  const { request, headers, auth } = await fixture(t);
  const handoff = async () => {
    const result = await request("/auth/live-handoff?returnTo=//evil.example", { cookie: headers.cookie, "sec-fetch-site": "same-site" });
    const url = new URL(result.headers.location!);
    assert.equal(url.origin, liveOrigin);
    assert.equal(url.pathname, "/__aloha_access/sso");
    assert.equal(url.searchParams.get("returnTo"), "/");
    assert.equal(result.headers["referrer-policy"], "no-referrer");
    const token = url.searchParams.get("token")!;
    assert.match(token, /^[a-zA-Z0-9_-]{43}$/);
    return token;
  };
  const handle = await handoff();
  assert.equal(auth.takeLiveHandoff(handle)?.user.id, owner.id);
  assert.equal(auth.takeLiveHandoff(handle), undefined);
  const pending = await handoff();
  const version = auth.liveSessionVersion(owner.id);
  const preview = async (persona: string) => {
    const response = await request("/api/preview/persona", headers, { persona });
    assert.equal(response.status, 200);
    assert.equal(response.headers["set-cookie"], undefined);
    const payload = JSON.parse(response.body);
    assert.equal(new URL(payload.previewUrl).origin, liveOrigin);
    assert.equal(payload.sessionActive, persona !== "guest");
    return payload.previewToken as string;
  };
  const token = await preview("member");
  const session = auth.takePreviewPersonaSession(token);
  assert.ok(session);
  assert.ok(!token.includes(session));
  assert.equal(auth.takePreviewPersonaSession(token), undefined);
  assert.equal(auth.takePreviewPersonaSession(await preview("guest")), null);
  assert.equal((await auth.verifyPreviewToken(token))?.persona, "member");
  assert.equal((await request("/auth/logout", headers, {})).status, 200);
  assert.equal((await request("/api/jobs", headers)).status, 401);
  assert.notEqual(auth.liveSessionVersion(owner.id), version);
  assert.equal(auth.takeLiveHandoff(pending), undefined);
  assert.equal(await auth.verifyPreviewToken(token), null);
});

test("Cloudron WebSocket only upgrades the authenticated Studio route, origin, host and tab", async t => {
  const { port, proof, headers, request } = await fixture(t);
  const connect = (path = "/ws", origin = studioOrigin, authority = host, key = proof) =>
    new WebSocket("ws://127.0.0.1:" + port + path, "aloha." + key, { origin, headers: { host: authority, cookie: headers.cookie } });
  await Promise.all([connect("/visitor"), connect("/ws",liveOrigin), connect("/ws",studioOrigin,liveHost),
    connect("/ws",studioOrigin,host,"0".repeat(64))].map(socket => assert.rejects(once(socket, "open"), /403/)));
  const socket = connect();
  await once(socket, "open");
  const closed = once(socket, "close");
  assert.equal((await request("/auth/logout", headers, {})).status, 200);
  await closed;
});

test("Cloudron OIDC exchanges a single valid code and the resulting cookie authorizes a Studio tab", async t => {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const issuer = "https://identity.example.org";
  let nonce = "";
  let exchanges = 0;
  const { request, headers } = await fixture(t, async (url, opts) => {
    if (String(url) === issuer + "/keys") return Response.json({ keys: [await exportJWK(publicKey)] });
    assert.equal(String(url), issuer + "/token");
    const form = new URLSearchParams(String(opts?.body));
    assert.equal(form.get("redirect_uri"), studioOrigin + "/auth/callback");
    assert.equal(form.get("code"), "valid");
    assert.ok(form.get("code_verifier"));
    exchanges++;
    const token = await new SignJWT({ nonce, groups: ["admins"], preferred_username: "owner" })
      .setProtectedHeader({ alg: "ES256" }).setAudience("studio").setIssuer(issuer)
      .setIssuedAt().setExpirationTime("5m").setSubject(owner.id).sign(privateKey);
    return Response.json({ id_token: token });
  });
  const login = await request("/auth/login?returnTo=/_studio/");
  const params = new URL(login.headers.location!).searchParams;
  nonce = params.get("nonce")!;
  const cookie = login.headers["set-cookie"]![0].split(";")[0];
  const callback = () => request("/auth/callback?code=valid&state=" + params.get("state"), {
    cookie, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document"
  });
  const success = await callback();
  assert.equal(success.status, 302);
  assert.equal(success.headers.location, "/_studio/");
  const session = success.headers["set-cookie"]!.find(value => value.startsWith("__Host-aloha_studio="))!;
  assert.match(session, /Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  assert.doesNotMatch(session, /Domain=/i);
  const requestHeaders = { ...headers, cookie: session.split(";")[0] + "; " + headers.cookie.split("; ")[1] };
  assert.equal((await request("/api/jobs", requestHeaders)).status, 200);
  assert.equal((await callback()).status, 401);
  assert.equal(exchanges, 1);
});

test("Exact embed approvals are private to one Studio, admin-managed and revocable", async t => {
  const {request, headers, eventsDb, auth, session} = await fixture(t);
  const route = "/api/preview/embeds";
  const src = "https://media.example.org/embed/movie?id=42";
  const put = (urls:string[], previous:string[]=[], h=headers) => request(route,h,{urls,previous},"PUT");
  const read = async (h=headers) => {
    const result = await request(route,h);
    assert.equal(result.status,200);
    assert.equal(result.headers["cache-control"],"no-store");
    return JSON.parse(result.body).urls;
  };
  const lookups:string[]=[];
  t.mock.method(dns, "lookup", async (host:string) => {
    lookups.push(host);
    return [{address:"8.8.8.8",family:4},...(host==="internal.example.org"?[{address:"10.0.0.1",family:4}]:[])];
  });
  assert.deepEqual(await read(),[]);
  assert.equal(approvedPlayer(src,[]),undefined);
  for (const role of ["viewer","editor"] as const) {
    eventsDb.upsertStudioRole(role,"user",role);
    const jwt = await auth.signSessionToken({...owner,id:role,username:role,groups:[]});
    const h = {...headers,cookie:headers.cookie.replace(session,"__Host-aloha_studio="+jwt)};
    assert.deepEqual(await read(h),[]);
    assert.equal((await put([src],[],h)).status,403);
    assert.equal((await request("/api/Preview/EMBEDS/",h,{urls:[src],previous:[]},"PUT")).status,403);
  }
  for (const bad of ["http://media.example.org/a","https://localhost/a","https://127.0.0.1/a",
    "https://*.example.org/a","https://user@media.example.org/a","https://media.example.org:444/a",
    "https://media.example.org/a/../x",src+"#fragment",src+"&token=secret",src+"&id=12",
    src+"&url=https://evil.org","https://media.example.org/login","https://media.example.org/abc%2fdef"]) {
    assert.equal(customEmbedUrl(bad),undefined);
    assert.equal((await put([bad])).status,400);
  }
  for (const list of [[studioOrigin+"/embed"],[liveOrigin+"/embed"],[src,src],Array.from({length:33},(_,i)=>src+i)]) {
    assert.equal((await put(list)).status,400);
  }
  assert.deepEqual(lookups,[]);
  assert.equal((await put(["https://internal.example.org/share"])).status,400);
  assert.equal((await put([src])).status,200);
  const urls = await read();
  assert.deepEqual(urls,[src]);
  assert.equal(approvedPlayer(src,urls)?.src,src);
  assert.equal(approvedPlayer(src+"0",urls),undefined);
  assert.equal((await put([],urls)).status,200);
  assert.equal((await put([src+"0"],urls)).status,409);
  assert.equal(approvedPlayer(src,await read()),undefined);
  assert.deepEqual(lookups,["internal.example.org","media.example.org"]);
});
