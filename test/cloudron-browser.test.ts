import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium, firefox } from "playwright-core";
import { AppRouterServer } from "../src/server/app-router.js";
import { initialBlankKey } from "../src/server/coming-soon.js";
import { EventsDb } from "../src/server/db/events-db.js";
import { StudioAuth, STUDIO_COOKIE_HTTPS } from "../src/server/security/studio-auth.js";
import { StudioServer } from "../src/server/studio-server.js";
import type { SiteConfig } from "../src/shared/types.js";

for (const sibling of (process.env.ALOHA_TEST_CHROME === "1" ? [false,true] : [false])) {
test("Cloudron HTTPS browser separates Studio, preview and visitors on " + (sibling ? "sibling domains" : "different sites"), async t => {
  const dir = mkdtempSync(join(tmpdir(), "aloha-hosts-"));
  const db = new EventsDb(":memory:");
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
  execFileSync("openssl", ["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
    "-keyout",key,"-out",cert], {stdio:"ignore"});
  const ports = new Map<string,number>();
  const proxy = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req,res) => {
    const port = ports.get(req.headers.host ?? "");
    if (!port) return res.writeHead(404).end();
    const request = http.request({hostname:"127.0.0.1",port,method:req.method,path:req.url,headers:req.headers},upstream=>{
      res.writeHead(upstream.statusCode!,upstream.headers);
      upstream.pipe(res);
    });
    request.on("error",()=>res.writeHead(502).end());
    req.pipe(request);
  });
  proxy.listen(0,"127.0.0.1");
  await once(proxy,"listening");
  t.after(()=>{proxy.closeAllConnections();proxy.close();});
  const port = (proxy.address() as AddressInfo).port;
  const domain = sibling ? "aloha.localhost" : "localhost";
  const studio = "https://studio." + domain + ":" + port;
  const live = "https://site." + domain + ":" + port;
  const auth = new StudioAuth({env:{CLOUDRON_APP_ORIGIN:studio},studioOrigin:studio});
  const cfg = { siteName:"Internal title",onboarded:false,accessMode:"public",studioOriginUrl:studio,
    liveOriginUrl:live,publishedCommitSha:"initial" } as SiteConfig;
  db.setSetting(initialBlankKey,"initial");
  const token = await auth.signPreviewToken({mode:"preview",sub:"owner"});
  writeFileSync(join(dir,"index.html"), `<!doctype html><html><head></head><body>
    <iframe sandbox="allow-scripts allow-forms allow-same-site-none-cookies" src="${live}/?__aloha_preview_token=${token}"></iframe>
    <script>
      const f = document.querySelector("iframe");
      f.onload = () => f.contentWindow.postMessage({type:"aloha:init",channel:"a".repeat(32)}, "*");
      onmessage = e => {
        if (e.source!==f.contentWindow || e.data.channel !== "a".repeat(32)) return;
        if (e.data.type==="aloha:ready") document.title=e.origin+e.data.route;
        if (e.data.type==="aloha:expired" || e.data.type==="aloha:route-changed") document.title=e.data.type;
      };
    </script></body></html>`);
  const control = new StudioServer({host:"127.0.0.1",port:0,webDistDir:dir,toolsDir:dir,
    eventsDb:db,studioAuth:auth,getSiteConfig:()=>cfg,getStudioOriginUrl:()=>studio,getLiveOriginUrl:()=>live,
    timeMachine:{options:{appRepoDir:dir}},orchestrator:{isBusy:()=>false}} as never);
  const app = new AppRouterServer({host:"127.0.0.1",port:0,eventsDb:db,studioAuth:auth,getSiteConfig:()=>cfg,
    isLiveAdmin:control.isLiveAdmin.bind(control),previewSocketPath:join(dir,"draft"),getLiveSocketPath:()=>join(dir,"live")} as never);
  for (const name of ["draft","live"]) {
    const worker = http.createServer((req,res)=>{
      res.setHeader("Content-Type","text/html");
      if (req.url === "/api/read") {
        res.setHeader("Content-Type","text/plain");
        res.end(name);
        return;
      }
      if (req.url === "/auth/read") {
        res.setHeader("HX-Redirect","/auth/profile");
        res.setHeader("HX-Push-Url","/api/done");
        res.end('<p hx-get="/api/read">' + name + '</p>');
        return;
      }
      if (req.method === "POST") {
        const ok = name === "draft" && req.url === "/send" && req.headers.cookie === "csrf=example";
        res.statusCode = ok ? 200 : 403;
        res.end("<html><body><h1>" + (ok ? "Draft saved" : "Unexpected submission") + "</h1></body></html>");
        return;
      }
      res.setHeader("Set-Cookie","csrf=example; Secure; HttpOnly; Path=/; SameSite=Lax");
      res.end(`<!doctype html><html><head>
        <script>window.early=fetch("/api/read").then(r=>r.text()).catch(()=>"failed")</script>
        </head><body><h1>${name}</h1>
        <form method="post" action="/send"><button>Save</button></form></body></html>`);
    });
    worker.listen(join(dir,name));
    await once(worker,"listening");
    t.after(()=>{worker.close();});
  }
  ports.set(new URL(studio).host,(await control.start()).port);
  t.after(()=>control.stop());
  ports.set(new URL(live).host,(await app.start()).port);
  t.after(()=>app.stop());
  const browser = process.env.ALOHA_TEST_CHROME === "1" ? await chromium.launch({channel:"chrome"}) : await firefox.launch();
  t.after(()=>browser.close());
  const context = await browser.newContext({ignoreHTTPSErrors:true});
  const page = await context.newPage();
  context.setDefaultTimeout(15000);
  await page.goto(live);
  assert.equal(await page.title(),"Coming soon · ALOHA");
  assert.equal(await page.locator("script, a").count(),0);
  assert.doesNotMatch(await page.content(), /Internal title|_studio/);
  const head = await page.request.head(live);
  assert.match(head.headers()["cache-control"],/no-store/);
  assert.match(head.headers()["x-robots-tag"],/noindex/);
  for (const [width,height] of [[320,568],[390,844],[844,390],[1440,900],[2560,1080]]) {
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth && document.body.scrollHeight<=innerHeight));
  }
  await context.addCookies([{url:studio,name:STUDIO_COOKIE_HTTPS,httpOnly:true,secure:true,sameSite:"Lax",
    value:await auth.signSessionToken({id:"owner",name:"Owner",username:"owner",authMode:"oidc",groups:["admins"]})}]);
  await page.goto(studio);
  assert.equal(page.url(),studio+"/_studio/");
  await page.waitForFunction(()=>document.title==="null/");
  assert.equal(await page.frameLocator("iframe").locator("h1").innerText(),"draft");
  const frame = page.frameLocator("iframe");
  assert.equal(await frame.locator("h1").evaluate(() => {
    try { return parent.document.title; } catch { return "isolated"; }
  }), "isolated");
  const heading = frame.locator("h1");
  assert.equal(await heading.evaluate(() => (window as any).early), "draft");
  assert.equal(await heading.evaluate(async () => (await fetch(new Request("/api/read"))).text()), "draft");
  // Opaque frames treat their own app as cross-origin. Form POSTs and HTMX
  // must still receive the isolated draft cookie, unless explicitly omitted.
  const post = await heading.evaluate(async () => {
    const statuses = [];
    for (const credentials of ["same-origin", "omit"] as const) {
      statuses.push((await fetch("/send", {
        method:"POST", headers:{"X-CSRF-Token":"example"}, body:"test=1", credentials
      })).status);
    }
    const xhr = await new Promise<number>((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("POST", "/send");
      x.setRequestHeader("HX-Request", "true");
      x.onload = () => resolve(x.status);
      x.onerror = () => reject(Error("Draft POST failed"));
      x.send("test=1");
    });
    return [...statuses, xhr];
  });
  assert.deepEqual(post,[200,403,200]);
  if (sibling) {
    const jar = (await context.cookies(live)).find(cookie => cookie.name.startsWith("aloha_sibling_"));
    assert.ok(jar?.secure && jar.httpOnly && jar.sameSite === "None" && !jar.partitionKey);
  }
  const fragment = await heading.evaluate(() => new Promise<string[]>((resolve,reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", "/auth/read");
    xhr.setRequestHeader("HX-Request","true");
    xhr.onload=()=>resolve([xhr.responseText, xhr.getResponseHeader("HX-Redirect")!, xhr.getResponseHeader("HX-Push-Url")!]);
    xhr.onerror=()=>reject(Error("Preview XHR failed"));
    xhr.send();
  }));
  assert.match(fragment[0],/^<p hx-get="https:.*\/api\/read\?__aloha_draft=[0-9a-f]+">draft<\/p>$/);
  assert.ok(fragment[1].startsWith(live + "/auth/profile?__aloha_draft="));
  assert.ok(fragment[2].startsWith(live + "/api/done?__aloha_draft="));
  await heading.evaluate(() => history.replaceState({}, ""));
  await page.waitForFunction(()=>document.title==="aloha:route-changed");
  await frame.getByRole("button",{name:"Save"}).click();
  await frame.getByRole("heading",{name:"Draft saved"}).waitFor();
  assert.equal((await page.request.get(live+"/_studio/")).status(),404);
  assert.equal((await page.request.get(studio+"/visitor")).status(),404);
  const visitor = await context.newPage();
  await visitor.goto(live);
  assert.equal(await visitor.title(),"Coming soon · ALOHA");
  // Completing setup is not publication. No fallback path can expose the starter.
  cfg.onboarded = true;
  for (const path of ["/", "/about", "/login", "/static/css/app.css"]) {
    const response = await visitor.request.get(live + path);
    assert.match(await response.text(), /<title>Coming soon/);
  }
  assert.equal((await visitor.request.post(live + "/login")).status(),404);
  db.setSetting(initialBlankKey,null);
  cfg.publishedCommitSha = "published";
  await visitor.reload();
  assert.equal(await visitor.locator("h1").innerText(),"live");
  cfg.accessMode = "only_me";
  assert.equal((await visitor.reload())?.status(),403);
  await visitor.getByRole("link",{name:"Sign in via ALOHA Studio"}).click();
  await visitor.locator("h1").waitFor();
  assert.equal(visitor.url(),live+"/");
  assert.ok((await context.cookies(live)).every(c=>c.domain==="site."+domain && c.name!==STUDIO_COOKIE_HTTPS));
  assert.equal(await page.evaluate(async ()=>{
    const proof = document.querySelector("meta[name=aloha-tab]")!.getAttribute("content")!;
    return (await fetch("/auth/logout",{method:"POST",headers:{"X-Aloha-Tab":proof}})).status;
  }),200);
  assert.equal((await visitor.reload())?.status(),403);
  assert.equal((await visitor.request.get(live+"/?__aloha_preview_token="+token)).status(),403);
  assert.equal(await heading.evaluate(async () => (await fetch("/api/read")).status),403);
  await page.waitForFunction(()=>document.title==="aloha:expired");
});
}
