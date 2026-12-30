import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { firefox, type WebSocketRoute } from "playwright-core";
import { normalizeThemeTokens, THEME_PRESETS, renderThemeCss } from "../src/shared/theme-presets.js";
import { safeUrl, cleanPreviewRoute, initPreview, validPreviewMessage, navigatePreview } from "../src/web/preview-channel.js";
import { preferences } from "../src/web/preferences.js";
import { ApiError, requestJson } from "../src/web/api.js";
import { normalizeWsEvent } from "../src/web/socket.js";

test("Route URLs stay local and never display preview credentials", () => {
  for (const url of ["//else.invalid", "/\\else.invalid", "/\t/else.invalid", "https://a@host.invalid", "data:text/html,hidden"]) {
    assert.equal(safeUrl(url), "#");
  }
  assert.equal(safeUrl("https://help.invalid/page"), "https://help.invalid/page");
  assert.equal(cleanPreviewRoute("//else.invalid/page"), "/");
  assert.equal(cleanPreviewRoute("/x/..//else.invalid/page"), "/");
  assert.equal(cleanPreviewRoute("/api/bootstrap"), "/");
  assert.equal(cleanPreviewRoute("/about?name=b&__aloha_preview_token=secret&_r=2&code=abc"), "/about?name=b");
  let channel = "";
  const child = {postMessage: (data: {channel:string}) => {channel=data.channel;}};
  const frame = {contentWindow:child} as unknown as HTMLIFrameElement;
  initPreview(frame);
  const event = {source:child, origin:"null", data:{channel}} as unknown as MessageEvent;
  assert.ok(validPreviewMessage(frame,event));
  assert.ok(!validPreviewMessage(frame,{...event, origin:"https://else.invalid"} as MessageEvent));
  assert.ok(!validPreviewMessage(frame,{...event, source:null} as MessageEvent));
  navigatePreview(frame, "/static/journal/spring.html");
  assert.ok(!validPreviewMessage(frame,event), "late ready from the previous page must not reset the article route");
  initPreview(frame);
  assert.ok(!validPreviewMessage(frame,event));
});

test("Appearance validates colors, finite numbers, known presets and plain CSS font names", () => {
  const base = THEME_PRESETS.clean;
  for (const fontSans of ["url(example)", "x /*", '"unsafe', "font;display:none", "var(--unsafe)", "</style>"]) {
    const raw = {preset:"constructor",fontSans, radiusPx:NaN,density:Infinity,accent:3};
    const checked = normalizeThemeTokens(raw as unknown as typeof base);
    assert.equal(checked.preset,"clean");
    assert.equal(checked.radiusPx,base.radiusPx);
    assert.equal(checked.density,base.density);
    assert.equal(checked.fontSans,base.fontSans);
    assert.doesNotMatch(renderThemeCss(checked), /NaN|Infinity/);
  }
  for (const preset of Object.values(THEME_PRESETS)) assert.equal(normalizeThemeTokens(preset).fontSans, preset.fontSans);
});

test("Storage denial keeps tab state, malformed server replies cannot replace Studio state", async t => {
  const prefs = preferences("sessionStorage");
  prefs.setItem("example","pending");
  assert.equal(prefs.getItem("example"),"pending");
  prefs.removeItem("example");
  assert.equal(prefs.getItem("example"),null);
  for(const type of ["text/html","application/json"]) {
    const fakeFetch = t.mock.method(globalThis, "fetch", async () => new Response("<html>Login", {headers:{"Content-Type":type}}));
    await assert.rejects(requestJson("/api/test"), ApiError);
    fakeFetch.mock.restore();
  }
  await assert.rejects(requestJson("//else.invalid/api/test"), /must stay/);
  for (const frame of [{type:"chat",message:{id:"x",content:7}}, {type:"terminal:review",proposal:{}},
    {type:"config",config:{}}, {type:"bootstrap"}, {type:"terminal:list",sessions:[null]}, {type:"health",health:{}}]) {
    assert.equal(normalizeWsEvent(frame),null);
  }
  const chat = {type:"chat",message:{id:"1",role:"user",content:"ok",createdAt:"now"}};
  assert.deepEqual(normalizeWsEvent(chat),chat);
});

// The Vite bundle runs against a local, in-process fixture. No live logins,
// guest downloads, agent processes, third-party requests or database required.
test("Studio loads without storage, guards the tab, defers terminals and preserves failed edits",{
  skip:!existsSync("dist/web/index.html")
},async () => {
  const browser = await firefox.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const origin = "https://studio.invalid";
    const token = "e".repeat(64);
    const issues: string[] = [];
    const bundles:string[] = [];
    let socket: WebSocketRoute | undefined;
    const frames:string[] = [];
    const changes: unknown[] = [], writes: string[] = [];
    const liveMail = { id:"mail-1", environment:"live", direction:"outbound", status:"sent", subject:"Published mail",
      fromAddress:"from@example.org", toAddress:"to@example.org", bodyPreview:"Example", createdAt:"2026-12-01T12:00:00Z" };
    let submissions = 0;
    let runningChecks = 0;
    const config = {
      siteName:"Private fixture", onboarded:false, accessMode:"only_me", starterId:"blank", safeMode:true,
      publishMode:"safe", studioOriginUrl:origin, liveOriginUrl:origin, allowedInternalHosts:[],
      agentConfig:{ adapter:"direct-llm", provider:"openai",builderModel:"fixture",guardModel:"fixture",autoHealEnabled:false }
    };
    const health = {state:"healthy",detail:"",label:"OK",pendingPublishCount:0,openErrorsCount:0,circuitTrippedFingerprints:[]};
    const bootstrap = {user:{id:"owner",name:"Owner",role:"admin"},config,health,budget:{todayUsd:0,dailyCapUsd:10,totalUsd:0,runCountToday:0}, theme:THEME_PRESETS.clean,
      cards:[],messages:[],secrets:[],checkpoints:[{sha:"aaaaaaa"}], cliTools:[],
      previewUrl:origin+"/",previewToken:"preview",liveUrl:origin};
    page.on("pageerror",e=>issues.push(e.message));
    await page.addInitScript(() => {
      for (const key of ["localStorage","sessionStorage"]) Object.defineProperty(window,key,{get(){throw Error("disabled");}});
    });
    await page.routeWebSocket("**/ws",ws=>{
      socket=ws;
      ws.onMessage(data=>frames.push(String(data)));
    });
    await page.route("**/*", async route=>{
      const request=route.request();
      const url=new URL(request.url());
      if(url.origin !== origin) return route.abort();
      const path = url.pathname;
      if(path==="/_studio/") {
        const html=readFileSync("dist/web/index.html","utf8").replace("<head>",'<head><meta name="aloha-tab" content="'+token+'">');
        return route.fulfill({contentType:"text/html",body:html});
      }
      if(/^\/_studio\/assets\/[\w.-]+$/.test(path)){
        bundles.push(path);
        return route.fulfill({path:"dist/web/"+path.slice("/_studio/".length)});
      }
      if (path.startsWith("/api/")) {
        if(request.headers()["x-aloha-tab"]!==token)issues.push("Missing tab header "+path);
        if (path === "/api/settings") {
          const payload = request.postDataJSON();
          changes.push(payload);
          if (payload.dailyBudgetUsd === 13) return route.fulfill({status:400,json:{error:"Invalid budget"}});
          const next = {...config,...payload,agentConfig:{...config.agentConfig,...payload.agentConfig}};
          Object.assign(config,next);
          return route.fulfill({json:{config:next}});
        }
        if (path === "/api/data/users" || path === "/api/data/preview/users") {
          const draft = path.includes("preview");
          if(request.method() !== "GET") {
            writes.push(path);
            return route.fulfill({status:409,json:{error:"Account exists"}});
          }
          const user = {id:1,display_name:"Test",role:"member",email:draft?"draft@example.org":"live@example.org"};
          return route.fulfill({json:{users:[user],hasAuthTables:true}});
        }
        if (path.endsWith("/tables")) return route.fulfill({json:{tables:[],engine:"sqlite"}});
        if (path === "/api/mail") return route.fulfill({json:{logs:[liveMail]}});
        if (path === "/api/preview/persona") return route.fulfill({json:{
          persona:"member",sessionActive:false,previewUrl:origin+"/",previewToken:"new-token"
        }});
        if(path==="/api/bootstrap")return route.fulfill({json:bootstrap});
        if(path==="/api/guard/status")return route.fulfill({json:{health,cards:[],errorEvents:[]}});
        if(path==="/api/skills/content")return route.fulfill({json:{content:"Original"}});
        if(path==="/api/skills" && request.method()==="PUT") return route.fulfill({status:409,json:{error:"Fixture failure"}});
        if(path==="/api/skills")return route.fulfill({json:{skills:[],hasAgentsMd:true}});
        if(path==="/api/tests/run"){
          submissions++;
          return route.fulfill({status:524,contentType:"text/html",body:"Timeout"});
        }
        if(path==="/api/quality/status"){
          if(submissions) runningChecks++;
          return route.fulfill({json:{phase:submissions?"running":"idle"}});
        }
        return route.fulfill({status:404,json:{error:"Unavailable"}});
      }
      if(request.headers()["x-aloha-tab"])issues.push("Unexpected tab header");
      if(path==="/health")return route.fulfill({json:{openrestyPreview:true}});
      return route.fulfill({contentType:"text/html",body:"<h1>Preview</h1>"});
    });
    await page.goto(origin+"/_studio/");
    await page.locator("#chat-input").waitFor();
    await page.click("#chat-template");
    assert.equal(await page.locator("dialog.studio-layer[open]").count(),1);
    await page.click("#ob-skip-btn");
    await page.setViewportSize({width:844,height:390});
    for (const pane of ["preview","tests","chat"]) {
      await page.click("#mob-btn-"+pane);
      assert.equal(await page.isVisible(".preview-pane"),pane==="preview");
      assert.equal(await page.isVisible("#quality-report"),pane==="tests");
      assert.equal(await page.isVisible(".chat-pane"),pane==="chat");
    }
    await page.setViewportSize({width:1280,height:800});
    assert.ok(await page.isVisible(".preview-pane") && await page.isVisible(".chat-pane"));
    await page.click("#toggle-terminal");
    await page.click("#btn-wb-isolate");
    await page.getByRole("dialog",{name:"Isolated agent"}).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(bundles.some(url=>url.includes("terminal-host")), false);
    assert.equal(frames.some(frame=>frame.includes("terminal:attach")),false);
    const inside = async (selector: string) => {
      const hidden = await page.evaluate(selectors=> Array.from(document.querySelectorAll(selectors)).filter(el=>{
        const r=el.getBoundingClientRect();
        return !r.width || !r.height || r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1;
      }).map(el=>el.id||el.className),selector);
      assert.deepEqual(hidden,[]);
    };
    await page.setViewportSize({width:320,height:568});
    await inside("#btn-wb-isolate,#btn-wb-connect,#btn-wb-sandbox");
    await page.click("#btn-wb-connect");
    await page.waitForSelector("#workbench-xterm .xterm");
    assert.ok(bundles.some(url=>url.includes("terminal-host")));
    for(const [width,height] of [[320,568],[390,844],[430,390],[844,390],[932,430]]) {
      await page.setViewportSize({width,height});
      await inside(".nav-tab,.wb-key-btn,.wb-chip,#workbench-xterm,#btn-publish,#toggle-terminal");
    }
    await page.setViewportSize({width:1280,height:800});
    await page.click("#btn-wb-skills");
    await page.waitForSelector("#skill-editor-textarea:enabled");
    await page.fill("#skill-editor-textarea","Keep this pending change");
    await page.click("#btn-skill-save");
    await page.getByText("Fixture failure").waitFor();
    assert.equal(await page.inputValue("#skill-editor-textarea"),"Keep this pending change");
    await page.keyboard.press("Escape");
    await page.click('.studio-confirm [value="cancel"]');
    assert.equal(await page.inputValue("#skill-editor-textarea"),"Keep this pending change");
    await page.keyboard.press("Escape");
    await page.click('.studio-confirm [value="confirm"]');
    await page.waitForSelector("#skill-editor-textarea",{state:"detached"});
    assert.equal(await page.evaluate(()=>document.activeElement?.id),"btn-wb-skills");
    const refreshed=page.waitForResponse(r=>r.url().endsWith("/api/quality/status") && runningChecks>=2);
    await page.click("#btn-test-draft");
    await page.waitForSelector("#quality-report .tests-summary[data-phase=running]");
    await page.locator("#quality-report .tests-summary").getByText("Draft in progress…").waitFor();
    await refreshed;
    assert.ok(runningChecks>=2);
    assert.equal(await page.locator(".tests-notice").textContent(),"");
    assert.equal(submissions,1);
    await page.click("#close-tests");
    await page.click('[data-nav-tab="settings"]');
    await page.fill("#settings-site-name","Draft name");
    assert.ok(socket);
    socket.send(JSON.stringify({type:"config",config:{...config,siteName:"Updated elsewhere"}}));
    await page.getByText("Updated elsewhere",{exact:true}).first().waitFor();
    assert.equal(await page.inputValue("#settings-site-name"),"Draft name");
    assert.equal(await page.isChecked("#settings-auto-heal"),false);
    await page.click('[data-publish-mode="turbo"]');
    await page.waitForSelector('[data-publish-mode="turbo"][aria-pressed="true"]');
    assert.equal(await page.inputValue("#settings-site-name"),"Draft name");
    await page.focus("#settings-tab-site");
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("#settings-tab-ai:focus");
    assert.equal(await page.getAttribute("#settings-tab-ai","aria-controls"),"settings-ai");
    await page.fill("#daily-budget","13");
    await page.click("#budget-form button");
    await page.locator("#budget-form").getByText("Invalid budget").waitFor();
    assert.equal(await page.inputValue("#daily-budget"),"13");
    await page.fill("#daily-budget","8");
    socket.send(JSON.stringify({type:"budget",budget:{...bootstrap.budget,todayUsd:2.5}}));
    await page.locator("#api-spend").getByText(/\$2.50/).waitFor();
    assert.equal(await page.inputValue("#daily-budget"),"8");
    await page.selectOption("#ai-provider","ollama");
    await page.fill("#ollama-url","http://ollama.internal:11434");
    await page.fill("#builder-model","builder");
    await page.fill("#guard-model","reviewer");
    await page.click("#direct-ai button");
    await page.getByText("Direct API selected.").waitFor();
    assert.deepEqual(changes.at(-1),{agentConfig:{accountAdapter:null,adapter:"direct-llm",provider:"ollama",
      builderModel:"builder",guardModel:"reviewer",ollamaBaseUrl:"http://ollama.internal:11434"}});
    await page.click("#profile-export");
    assert.equal(await page.isChecked("#pe-include-secrets"),false);
    await page.keyboard.press("Escape");
    await page.click("#settings-tab-site");
    assert.equal(await page.inputValue("#settings-site-name"),"Draft name");

    await page.click('[data-nav-tab="data"]');
    await page.getByText("live@example.org").waitFor();
    await page.click('[data-users-source="preview"]');
    await page.getByText("draft@example.org").waitFor();
    await page.click("[data-reset-user-pw]");
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-reset-user-pw]:focus");
    await page.click("#btn-open-create-user");
    await page.fill("#cu-name","Fixture");
    await page.fill("#cu-email","draft@example.org");
    await page.fill("#cu-password","testing-only");
    await page.locator("#create-user-form").evaluate((element:HTMLFormElement) => {
      element.requestSubmit();
      element.requestSubmit();
    });
    await page.locator("#create-user-form").getByText("Account exists").waitFor();
    assert.equal(await page.inputValue("#cu-name"),"Fixture");
    assert.deepEqual(writes,["/api/data/preview/users"]);
    await page.keyboard.press("Escape");
    await page.fill("#users-search-input","draft@");
    await page.click('[data-data-sub="mail"]');
    await page.getByText("Published mail").waitFor();
    await page.selectOption("#mail-filter","preview");
    await page.locator("#no-filtered-mail").waitFor();
    const draftMail = {...liveMail, id:"mail-2", environment:"preview", status:"logged_local", subject:"<Draft>"};
    socket.send(JSON.stringify({type:"mail",mail:draftMail}));
    await page.getByText("<Draft>").waitFor();
    assert.equal(await page.isVisible("#no-filtered-mail"),false);
    assert.equal(await page.getByText("Published mail").isVisible(),false);
    await page.click('[data-data-sub="users"]');
    assert.equal(await page.inputValue("#users-search-input"),"draft@");
    assert.equal(await page.getAttribute('[data-users-source="preview"]',"aria-pressed"),"true");
    await page.click('[data-data-sub="mail"]');
    assert.equal(await page.inputValue("#mail-filter"),"preview");
    await page.click('[data-nav-tab="design"]');
    await page.selectOption("#preview-persona-select","member");
    await page.getByText(/no active account/).waitFor();
    assert.equal(await page.inputValue("#preview-persona-select"),"guest");
    assert.deepEqual(issues,[]);
  } finally {
    await browser.close();
  }
});

test("Reload resumes only the current user's release status and never repeats the submission", async t => {
  const { followRelease, pendingRelease, studioApi } = await import("../src/web/api.js");
  const calls: string[] = [];
  let interrupted = true;
  const owner = "fixture-owner";
  t.mock.method(globalThis,"fetch",async (url:string, init:RequestInit) => {
    const method = init.method ?? "GET";
    calls.push(method);
    if (method === "POST") {
      const headers = new Headers(init.headers);
      assert.equal(headers.get("prefer"),"respond-async");
      const id = headers.get("x-aloha-restore-id");
      assert.deepEqual(pendingRelease(owner),{kind:"restore",id});
      assert.equal(pendingRelease("other-owner"), undefined);
      // Simulate losing access after submitting. Only the ID survives.
      return Response.json({error:"Sign in again"},{status:401});
    }
    assert.equal(url,"/api/restore/status/"+pendingRelease(owner)?.id);
    assert.equal(init.body,undefined);
    if (interrupted) {
      interrupted=false;
      return Response.json({restoreId:pendingRelease(owner)?.id,phase:"Testing restored draft"},{status:202});
    }
    return Response.json({ok:true,mode:"code_only"});
  });
  await assert.rejects(studioApi.restore({sha:"ccccccc",mode:"code_only"},owner), /Sign in again/);
  const job = pendingRelease(owner)!;
  const phases: string[] = [];
  const result = await followRelease(job.kind,owner,phase=>phases.push(phase),undefined,job.id);
  assert.equal(result.mode,"code_only");
  assert.deepEqual(phases,["Testing restored draft"]);
  assert.deepEqual(calls,["POST","GET","GET"]);
  assert.equal(pendingRelease(owner),undefined);
});
