import assert from "node:assert/strict";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import test from "node:test";
import {firefox} from "playwright-core";
import {AppRouterServer} from "../src/server/app-router.js";
import {EventsDb} from "../src/server/db/events-db.js";
import {StudioAuth} from "../src/server/security/studio-auth.js";
import {videoPlayer} from "../src/shared/video-player.js";
import type {SiteConfig} from "../src/shared/types.js";

const id = "12345678-9012-4abc-8def-123456789012";
const src = "https://www.srf.ch/play/embed?urn=urn:srf:video:" + id;
const watch = "https://www.srf.ch/play/tv/doc/video/story?urn=urn:srf:video:" + id;

const youtube = "https://www.youtube.com/embed/aZ_3-678901";
const privateYoutube = "https://www.youtube-nocookie.com/embed/aZ_3-678901";
const vimeo = "https://player.vimeo.com/video/3123";
const custom = "https://media.example.org/embed/public?id=123";

test("Studio constructs only official player and watch URLs with a public video ID", () => {
  assert.deepEqual(videoPlayer(src,watch), {name:"SRF",src,watch});
  assert.deepEqual(videoPlayer(youtube,watch),
    {name:"YouTube",src:privateYoutube,watch:"https://www.youtube.com/watch?v=aZ_3-678901"});
  assert.deepEqual(videoPlayer(privateYoutube), videoPlayer(youtube));
  assert.deepEqual(videoPlayer(vimeo,"https://vimeo.com/4567"),
    {name:"Vimeo",src:vimeo,watch:"https://vimeo.com/3123"});
  for (const input of [src, youtube, privateYoutube, vimeo]) {
    for (const bad of [[input], input+"\n", input+"?token=abc", input+"#x", input.replace("https:", "http:"),
      input.replace("//", "//user@"), input.replace("/play/", ":443/play/").replace(".com/", ".com:443/"),
      input.replace(new URL(input).hostname, new URL(input).hostname + ".example")]) {
      assert.equal(videoPlayer(bad), undefined);
    }
  }
  for (const bad of [src, [watch], watch+"#fragment", watch+"&token=abc", watch.replace("srf.ch","srf.ch.example"),
    watch.replace("www.", "user@www."), watch.replace(id, "0"+id.slice(1))]) {
    assert.deepEqual(videoPlayer(src,bad), {name:"SRF",src,watch:undefined});
  }
});

test("Template, data-src and dynamic players stay inert until separate Studio consent", {timeout:45000}, async t => {
  const root = mkdtempSync(join(tmpdir(),"player-"));
  const socket = join(root,"preview.sock");
  const db = new EventsDb(":memory:");
  const auth = new StudioAuth({devAuth:true,sessionSecret:"test-secret-0123456789abcdef"});
  const token = await auth.signPreviewToken({mode:"preview"});
  const studio = "http://127.0.0.1:39998";
  const cfg = {siteName:"Preview",accessMode:"public",studioOriginUrl:studio,liveOriginUrl:""} as SiteConfig;
  const upstream = createServer((req,res) => {
    if (req.url?.startsWith("/alpine.js")) {
      res.setHeader("Content-Type","text/javascript");
      return res.end(readFileSync("vendor/static/alpine.min.js"));
    }
    res.setHeader("Content-Type","text/html");
    res.end(`<!doctype html><html><head><script defer src="/alpine.js"></script></head><body>
      <div data-aloha-player="srf" x-data="{loaded:false}">
        <button x-show="!loaded" @click="loaded=true"><span>Video</span></button>
        <template x-if="loaded"><iframe src="${src}"></iframe></template>
      </div><a href="${watch}">SRF</a>
      <button data-aloha-player="untrusted" data-src="${youtube}">Second</button>
      <button data-aloha-player data-src="https://example.invalid/watch">Bad</button>
      <button data-aloha-player>Missing</button>
      <button data-aloha-player data-src="${custom}">Other</button>
      <script>
        const poster = document.createElement("div");
        poster.setAttribute("data-aloha-player", "");
        poster.innerHTML = '<button data-aloha-player-url="${vimeo}">Dynamic</button>';
        document.body.append(poster);
        for (const button of document.querySelectorAll("[data-src],[data-aloha-player-url]")) {
          button.onclick = () => {
            const frame = document.createElement("iframe");
            frame.src = button.dataset.src || button.dataset.alohaPlayerUrl;
            button.replaceWith(frame);
          };
        }
      </script></body></html>`);
  });
  await new Promise<void>(done => upstream.listen(socket,done));
  const router = new AppRouterServer({host:"127.0.0.1",port:0,getSiteConfig:()=>cfg,eventsDb:db,selfHeal:{reportError:async()=>{}},
    previewSocketPath:socket,getLiveSocketPath:()=>socket,studioAuth:auth} as never);
  t.after(async () => {await router.stop(); upstream.close(); db.close(); rmSync(root,{recursive:true,force:true});});
  cfg.liveOriginUrl = "http://127.0.0.1:"+(await router.start()).port;

  // Use the real channel validation, dialog and injected preview code without
  // starting a model, a database server or a public video request.
  const entry = join(root,"entry.ts");
  writeFileSync(entry, `export {initPreview, validPreviewMessage} from "${resolve("src/web/preview-channel.ts")}";
    export {previewPlayer} from "${resolve("src/web/preview-player.ts")}";
    export {embedSettings,mountEmbeds} from "${resolve("src/web/preview-embeds.ts")}";`);
  const {build} = await import("vite");
  await build({configFile:false, logLevel:"error",build:{outDir:join(root,"dist"),
    lib:{entry,formats:["es"],fileName:()=>"app.js"}}});
  const browser = await firefox.launch();
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(5000);
  const requests: string[] = [];
  const changes: {urls:string[],previous:string[]}[] = [];
  let urls: string[] = [], offline = false;
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === cfg.liveOriginUrl) return route.continue();
    if (url.origin === studio && url.pathname === "/app.js")
      return route.fulfill({path:join(root,"dist/app.js"),contentType:"text/javascript"});
    if (url.origin === studio && url.pathname === "/api/preview/embeds") {
      assert.equal(url.search,"");
      if (offline) return route.fulfill({status:503});
      if (route.request().method() === "PUT") {
        const change = route.request().postDataJSON();
        changes.push(change);
        if (JSON.stringify(change.previous)!==JSON.stringify(urls)) return route.fulfill({status:409});
        urls = change.urls;
      } else assert.equal(route.request().postData(),null);
      return route.fulfill({json:{urls}});
    }
    if (url.origin === studio) return route.fulfill({contentType:"text/html",body:`
      <iframe sandbox="allow-scripts allow-forms allow-same-site-none-cookies"></iframe>
      <script type="module">
        import {initPreview,validPreviewMessage,previewPlayer,embedSettings,mountEmbeds} from "/app.js";
        const frame = document.querySelector("iframe");
        function settings(url) {
          if (!document.querySelector("#preview-embeds")) {
            document.body.insertAdjacentHTML("beforeend",embedSettings);
            mountEmbeds(document.body);
          }
          document.querySelector("#embed-url").value = url;
        }
        onmessage = event => {
          if (!validPreviewMessage(frame,event)) return;
          if (event.data.type==="aloha:ready") document.title = event.origin;
          if (event.data.type==="aloha:player") previewPlayer(event.data,document.body.dataset.admin ? settings : undefined);
        };
        frame.onload = () => initPreview(frame);
        frame.src = "${cfg.liveOriginUrl}/?__aloha_preview_token=${token}";
      </script>`});
    requests.push(url.href);
    if (![src,privateYoutube,vimeo,custom].includes(url.href)) return route.abort();
    return route.fulfill({contentType:"text/html",body:`<body><script>
      try { parent.document.title = "unsafe"; } catch {
        document.body.textContent = window.origin + "|" + document.referrer;
      }
    </script></body>`});
  });
  await page.goto(studio);
  await page.waitForFunction(()=>document.title==="null");
  const draft = page.frameLocator("body > iframe");
  const dialog = page.getByRole("dialog");
  for (const label of ["Bad","Missing"]) {
    await draft.getByText(label).click();
    await dialog.getByText(/No usable player address/).waitFor();
    assert.equal(await draft.locator("iframe").count(), 0);
    assert.doesNotMatch(await dialog.innerText(), /example.invalid/);
    await dialog.getByRole("button",{name:"Close"}).click();
  }
  await draft.locator("button span").click();
  await dialog.waitFor();
  await dialog.getByText("Cancel").click();
  await dialog.waitFor({state:"detached"});
  const approved: string[] = [];
  for (const [label, provider, embed, direct] of [
    ["Video", "SRF", src, watch],
    ["Second", "YouTube", privateYoutube, "https://www.youtube.com/watch?v=aZ_3-678901"],
    ["Dynamic", "Vimeo", vimeo, "https://vimeo.com/3123"]
  ]) {
    const button = draft.getByRole("button",{name:label});
    await button.press("Enter");
    await dialog.getByText("Load video").waitFor();
    assert.equal(await dialog.getAttribute("aria-label"), provider + " video");
    assert.equal(await draft.locator("iframe").count(), 0);
    await dialog.getByText("Load video").evaluate(e => (e as HTMLElement).click());
    assert.equal(await dialog.locator("iframe").count(), 0);
    assert.deepEqual(requests,approved);
    await dialog.getByText("Video won’t play?").click();
    await dialog.getByText(/operation is insecure/).waitFor();
    await dialog.getByText("Load video").click();
    const player = dialog.frameLocator("iframe");
    await player.getByText(new URL(embed).origin + "|",{exact:true}).waitFor();
    approved.push(embed);
    assert.deepEqual(requests,approved);
    assert.equal(await dialog.locator("a").getAttribute("href"), direct);
    assert.equal(await dialog.locator("a").getAttribute("rel"), "noopener noreferrer");
    await dialog.getByRole("button",{name:"Close"}).click();
    await dialog.waitFor({state:"detached"});
    assert.equal(await page.locator("iframe").count(), 1);
    assert.equal(await button.isVisible(), true);
  }

  // A blocked address reaches only Studio, never a validation service. Only
  // an admin can review it. A prefilled form does not grant approval.
  const other = draft.getByText("Other");
  await other.click();
  await dialog.getByText(/media.example.org.*Ask an admin/).waitFor();
  assert.doesNotMatch(await dialog.innerText(),/id=123/);
  assert.equal(await dialog.getByText("Review in Settings").count(),0);
  await dialog.getByRole("button",{name:"Close"}).click();
  await page.evaluate(()=>document.body.dataset.admin="true");
  await other.click();
  await dialog.getByText("Review in Settings").click();
  const settings = page.locator("#preview-embeds");
  const input = settings.locator("#embed-url");
  assert.equal(await input.inputValue(),custom);
  const approve = settings.getByText("Approve URL");
  await input.fill(custom+"&token=secret");
  await approve.click();
  await settings.getByText(/without secrets/).waitFor();
  assert.deepEqual(changes,[]);
  await input.fill(custom);
  await approve.click();
  await dialog.getByRole("button",{name:"Confirm"}).click();
  await settings.getByText("Remove").waitFor();
  assert.deepEqual(changes,[{urls:[custom],previous:[]}]);
  assert.deepEqual(requests,approved);
  await other.click();
  await dialog.getByText("Load video").waitFor();
  urls = []; // revoked by a second administrator after the first check
  await dialog.getByText("Load video").click();
  await dialog.getByText(/blocked in this preview/).waitFor();
  await dialog.getByText("Cancel").click();
  assert.deepEqual(requests, approved);
  await settings.getByText("Remove").click();
  await dialog.getByRole("button",{name:"Confirm"}).click();
  await settings.getByText(/Another admin/).waitFor();
  await settings.getByText("Reload list").click();
  await settings.getByText(/No extra addresses/).waitFor();
  await input.fill(custom);
  await approve.click();
  await dialog.getByRole("button",{name:"Confirm"}).click();
  await settings.getByText("Remove").waitFor();
  offline = true;
  await other.click();
  await dialog.getByText(/Could not verify/).waitFor();
  await dialog.getByRole("button",{name:"Close"}).click();
  assert.deepEqual(requests,approved);
  offline = false;
  await other.click();
  await dialog.getByText("Load video").click();
  await dialog.frameLocator("iframe").getByText("https://media.example.org|").waitFor();
  assert.deepEqual(requests,[...approved,custom]);
  await dialog.getByRole("button",{name:"Close"}).click();
  await settings.getByText("Remove").click();
  await dialog.getByRole("button",{name:"Confirm"}).click();
  await settings.getByText("Approval removed.").waitFor();
  assert.deepEqual(changes.at(-1),{urls:[],previous:[custom]});
  await other.click();
  await dialog.getByText(/blocked in this preview/).waitFor();
  await dialog.getByRole("button",{name:"Close"}).click();
  await draft.locator("body").evaluate(()=>window.dispatchEvent(new ErrorEvent("error",{message:"The operation is insecure."})));
  await draft.getByRole("alert").filter({hasText:/browser restricted/}).waitFor();
});
