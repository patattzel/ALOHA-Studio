import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium, firefox, webkit } from "playwright-core";
import { AppRouterServer } from "../src/server/app-router.js";
import { StudioAuth } from "../src/server/security/studio-auth.js";
import type { SiteConfig } from "../src/shared/types.js";

const engines = [firefox];
if (process.env.ALOHA_TEST_CHROME === "1") engines.push(chromium);
if (process.env.ALOHA_TEST_WEBKIT === "1") engines.push(webkit);

for (const engine of engines) for (const tls of [false, true]) {
  const scheme = tls ? "HTTPS" : "HTTP";
  test(scheme + " loopback keeps CSRF and persona cookies inside the draft across saves and reloads in " + engine.name(), async t => {
    const dir = mkdtempSync(join(tmpdir(), "local-draft-"));
    t.after(() => rmSync(dir, {recursive:true,force:true}));
    const socket = join(dir, "draft");
    let writes = 0;
    const worker = http.createServer(async (req, res) => {
      const cookies = (req.headers.cookie || "").split("; ");
      const persona = cookies.includes("aloha_app_sid=example");
      if (req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const submitted = req.headers["x-csrf-token"] ?? new URLSearchParams(body).get("_csrf");
        const ok = req.url === "/save" && persona && cookies.includes("csrf=expected") &&
          cookies.length === 2 && submitted === "expected";
        if (!ok) return res.writeHead(403).end();
        writes++;
        return res.writeHead(303, {Location:"/"}).end();
      }
      res.setHeader("Content-Type", "text/html");
      res.setHeader("Set-Cookie", "csrf=expected; Path=/; HttpOnly; SameSite=Lax");
      res.end(`<html><head></head><body><h1>${persona ? "Member" : "Guest"} ${writes}</h1>
        <form action="/save" method="post"><input type="hidden" name="_csrf" value="expected"><button>Save</button></form></body></html>`);
    });
    worker.listen(socket);
    await once(worker, "listening");
    t.after(() => { worker.close(); });
    const auth = new StudioAuth({env:{ALOHA_STANDALONE:"1"}});
    const cfg = {accessMode:"only_me"} as SiteConfig;
    const router = new AppRouterServer({host:"127.0.0.1",port:0,studioAuth:auth,getSiteConfig:()=>cfg,
      previewSocketPath:socket,getLiveSocketPath:()=>join(dir,"unused")} as never);
    const { port } = await router.start();
    t.after(() => router.stop());
    let origin = "http://127.0.0.1:" + port;
    if (tls) {
      const key = join(dir,"key.pem"), cert = join(dir,"cert.pem");
      execFileSync("openssl", ["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
        "-keyout",key,"-out",cert], {stdio:"ignore"});
      const proxy = https.createServer({key:readFileSync(key),cert:readFileSync(cert)}, (req,res) => {
        const upstream = http.request({host:"127.0.0.1",port,path:req.url,method:req.method,headers:req.headers}, r => {
          res.writeHead(r.statusCode!, r.headers);
          r.pipe(res);
        });
        upstream.on("error", () => res.destroy());
        req.pipe(upstream);
      });
      proxy.listen(0,"127.0.0.1");
      await once(proxy,"listening");
      t.after(() => { proxy.closeAllConnections(); proxy.close(); });
      origin = "https://127.0.0.1:" + (proxy.address() as AddressInfo).port;
    }
    cfg.studioOriginUrl = cfg.liveOriginUrl = origin;
    const token = await auth.signPreviewToken({sub:"owner",mode:"preview",persona:"member"});
    auth.registerPreviewPersonaSession(token, "example");
    const browser = await engine.launch(engine === chromium ? {channel:"chrome"} : {});
    t.after(() => browser.close());
    const page = await browser.newPage({ignoreHTTPSErrors:tls});
    page.setDefaultTimeout(15000);
    // The Studio persona endpoint also sets a Lax cookie for direct preview
    // and browsers that do not accept Secure on local HTTP.
    await page.context().addCookies([
      {url:origin,name:"csrf",value:"live"},
      {url:origin,name:"aloha_draft_aloha_app_sid",value:"example",httpOnly:true,sameSite:"Lax"}
    ]);
    await page.route(origin + "/_studio/", route => route.fulfill({contentType:"text/html",body:
      `<iframe sandbox="allow-scripts allow-forms allow-same-site-none-cookies" src="/?__aloha_preview_token=${token}"></iframe>`}));
    await page.goto(origin + "/_studio/");
    const draft = page.frameLocator("iframe");
    const heading = draft.locator("h1");
    assert.equal(await heading.innerText(), "Member 0");
    // Once the document is loaded, even expiration of the probe cookie
    // must not change how the next request resolves the draft session.
    await page.context().clearCookies({name:"aloha_sibling_secure_probe"});
    const codes = await heading.evaluate(async () => {
      const result = [];
      for (const [credentials, token] of [["omit","expected"],["include","invalid"],["same-origin","expected"]] as const) {
        const response = await fetch("/save", {method:"POST", credentials, headers:{"X-CSRF-Token":token}});
        result.push(response.status);
      }
      return result;
    });
    assert.deepEqual(codes, [403,403,200]);
    await draft.locator("button").click();
    await draft.getByText("Member 2").waitFor();
    await page.reload();
    assert.equal(await heading.innerText(), "Member 2");
    assert.equal(writes, 2);
    assert.equal((await page.context().cookies()).find(c => c.name === "csrf")?.value, "live");
  });
}
