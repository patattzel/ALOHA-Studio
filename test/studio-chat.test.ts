import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firefox } from "playwright-core";
import { createAlohaPlatform } from "../src/server/index.js";
import type { AgentRunInput } from "../src/server/agents/agent-orchestrator.js";
import { EventsDb } from "../src/server/db/events-db.js";

test("Chat loads the latest messages in conversation order", () => {
  const events = new EventsDb(":memory:");
  try {
    for (let n = 0; n < 105; n++) events.addChatMessage({role:"user", content:String(n)});
    assert.deepEqual(events.listChatMessages(3).map(m => m.content), ["102", "103", "104"]);
  } finally { events.close(); }
});

test("Chat opens without a shell, attaches an element, resumes and never resends on a lost response", {
  skip: !existsSync("dist/web/index.html")
}, async t => {
  const root = mkdtempSync(join(tmpdir(), "aloha-chat-"));
  const platform = await createAlohaPlatform({
    dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0
  });
  const browser = await firefox.launch();
  const tasks: AgentRunInput[] = [];
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  t.mock.method(platform.orchestrator, "enqueueRun", async (input: AgentRunInput) => {
    tasks.push(input);
    const {job} = platform.eventsDb.enqueueAgentJob({...input, promptPreview: input.prompt});
    platform.eventsDb.updateAgentJobStatus(job.id, "running");
    await gate;
    platform.eventsDb.updateAgentJobStatus(job.id, "completed");
    return {ok:true, runId:job.id, summary:"Saved change " + tasks.length, costUsd:0};
  });
  try {
    const page = await browser.newPage({viewport:{width:1280,height:800}});
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.request.post(platform.studioUrl + "/auth/dev-login", {data:{username:"owner"}});
    await page.goto(platform.studioUrl + "/_studio/");
    await page.waitForSelector("#chat-input");
    assert.equal(await page.locator("#workbench-xterm .xterm").count(), 0);
    await page.click("#chat-template");
    await page.locator("[data-ob-tpl]").last().click();
    assert.equal(await page.inputValue("#ob-idea-text"), "");
    await page.click("#ob-skip-btn");
    await page.fill("#chat-input", "Change the heading");
    await page.click("#chat-send-btn");
    await page.waitForSelector("#ai-account");
    await page.click('[data-nav-tab="design"]');
    assert.equal(await page.inputValue("#chat-input"), "Change the heading");
    assert.equal(tasks.length, 0);
    const cfg = platform.eventsDb.getSiteConfig()!;
    cfg.publishMode = "safe";
    cfg.agentConfig.provider = "openai";
    platform.eventsDb.saveSiteConfig(cfg);
    platform.vault.setSecret("OPENAI_API_KEY", "sk-test");
    platform.eventsDb.addChatMessage({role:"user", content:"Historical request from another session"});
    await page.reload();
    await page.click('[data-nav-tab="settings"]');
    const access = page.waitForResponse(r => r.url().endsWith("/api/settings"));
    await page.click('[data-access-mode="only_me"]');
    assert.equal((await (await access).json()).config.publishMode, "safe");
    await page.click('[data-nav-tab="design"]');
    await page.fill("#chat-input", "Change the heading");
    await page.click("#toggle-terminal");
    await page.waitForSelector("#btn-wb-isolate");
    assert.equal(await page.locator("#workbench-xterm .xterm").count(), 0);
    await page.click("#btn-wb-connect");
    await page.waitForSelector("#workbench-xterm .xterm");
    await page.click("#toggle-terminal");
    assert.equal(await page.inputValue("#chat-input"), "Change the heading");
    assert.match(await page.innerText("#chat-destination"), /Preview first/);
    const preview = page.frameLocator("#preview-iframe").locator("body");
    assert.doesNotMatch(await page.locator("#preview-iframe").getAttribute("sandbox") || "", /allow-same-origin/);
    await preview.evaluate(() => {
      window.addEventListener("message", e => {
        if (e.source !== parent || e.data?.type !== "aloha:toggle-picker" || !e.data.enabled) return;
        const element = {label:"Title",selector:"h1",route:"/"};
        parent.postMessage({type:"aloha:element-selected",element:{...element,selector:"stale"}}, "*");
        parent.postMessage({type:"aloha:element-selected",channel:"stale",element:{...element,selector:"stale"}}, "*");
        parent.postMessage({type:"aloha:element-selected",channel:e.data.channel,element}, "*");
      });
    });
    await page.click("#btn-click-to-edit");
    await page.waitForSelector("#btn-clear-selected-el");
    // Lose the accepted response, then reload while the job is still held by the gate.
    // Firefox can fail a concurrent navigation if route.abort() is still in flight.
    const lost = page.waitForEvent("requestfailed", request =>
      request.method() === "POST" && request.url() === platform.studioUrl + "/api/chat");
    let accepted!: (status:number)=>void;
    const ack = new Promise<number>(resolve=>{accepted=resolve;});
    await page.route("**/api/chat",async route=>{
      const response = await route.fetch();
      await route.abort();
      accepted(response.status());
    },{times:1});
    await page.click("#chat-send-btn");
    assert.equal(await ack, 202);
    assert.ok((await lost).failure());
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector("#chat-progress:visible");
    assert.match(await page.innerText("#preview-chrome-root"),/in progress/);
    finish();
    await page.getByText("Saved change 1", {exact:true}).waitFor();
    await page.waitForSelector("#chat-progress", {state:"hidden"});
    assert.doesNotMatch(await page.innerText("#preview-chrome-root"),/in progress/);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].selectedElement?.selector, "h1");
    assert.deepEqual(tasks[0].conversation, []);
    assert.equal(await page.locator("#workbench-xterm .xterm").count(), 0);
    await page.setViewportSize({width:320,height:568});
    let posts = 0;
    const picker = page.locator("#chat-picker");
    const text = {name:"notes.md",mimeType:"text/markdown",buffer:Buffer.from("A dark theme")};
    await picker.setInputFiles(text);
    await page.getByRole("button",{name:"Remove notes.md"}).click();
    assert.equal(await page.locator("#chat-files button").count(),0);
    const image = await page.evaluate(()=>document.createElement("canvas").toDataURL().split(",")[1]);
    const pdf = Buffer.from([
      "%PDF-1.4","1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >> endobj",
      "4 0 obj << /Length 27 >> stream","1 0 0 rg 0 0 50 50 re f","endstream","endobj",
      "trailer << /Root 1 0 R /Size 5 >>","%%EOF"
    ].join("\n"));
    await picker.setInputFiles([text,{name:"sketch.png",mimeType:"image/png",buffer:Buffer.from(image,"base64")},
      {name:"style.pdf",mimeType:"application/pdf",buffer:pdf}]);
    await page.waitForFunction(()=>!document.querySelector("#chat-file-info")!.textContent?.includes("Preparing"));
    assert.match(await page.innerText("#chat-file-info"),/1\/1 pages/);
    assert.equal(await page.locator("#chat-files img").count(),2);
    assert.equal(tasks.length,1);
    await page.route("**/api/chat", async route => {
      posts++;
      await route.fetch();
      await route.fulfill({status:524, body:"Timed out"});
    });
    let offline = 0;
    await page.route("**/api/chat/*", route => {
      offline++;
      return route.fulfill({status:502, body:"Offline"});
    }, {times:1});
    await page.fill("#chat-input", "Make it blue");
    await page.click("#chat-send-btn");
    await page.getByText("Saved change 2", {exact:true}).waitFor();
    // The WebSocket can deliver the message before the timed-out POST returns.
    // The composer clears only once the status poll has recovered.
    await page.waitForFunction(() => (document.querySelector("#chat-input") as HTMLTextAreaElement)?.value === "");
    assert.equal(offline, 1);
    assert.equal(await page.getByRole("button", {name:"Check status",exact:true}).count(), 0);
    assert.equal(posts, 1);
    assert.equal(tasks[1].attachments?.length,3);
    assert.equal(tasks[1].attachments?.[0].text,"A dark theme");
    assert.equal(await page.locator("#chat-files button").count(),0);
    assert.ok(!JSON.stringify(platform.eventsDb.listChatMessages(10)).includes("A dark theme"));
    assert.equal(tasks.length, 2);
    assert.deepEqual(tasks[1].conversation?.map(m => m.text), ["Change the heading", "Saved change 1"]);
    assert.deepEqual(errors, []);
  } finally {
    finish();
    await browser.close();
    await platform.stop();
    rmSync(root, {force:true, recursive:true});
  }
});

test("Editor chat is draft-only, viewer access is read-only and only admins can initialize a site", async () => {
  const { StudioServer } = await import("../src/server/studio-server.js");
  const root = mkdtempSync(join(tmpdir(), "aloha-chat-roles-"));
  const eventsDb = new EventsDb(":memory:");
  let role = "viewer";
  let publishMode = "turbo";
  const tasks: AgentRunInput[] = [];
  const server = new StudioServer({
    host:"127.0.0.1", port:0, toolsDir:root, webDistDir:root, eventsDb,
    studioAuth:{authenticateCookieHeader: () => ({authMode:"dev", role})},
    timeMachine:{options:{appRepoDir:root}},
    getSiteConfig: () => ({publishMode, liveHeld:false}),
    orchestrator:{
      async enqueueRun(input: AgentRunInput) {
        tasks.push(input);
        const {job} = eventsDb.enqueueAgentJob({...input, promptPreview:input.prompt});
        eventsDb.updateAgentJobStatus(job.id,"completed");
        return {ok:true, runId:job.id, summary:"Done", costUsd:0};
      }
    }
  } as unknown as import("../src/server/studio-server.js").StudioServerOptions);
  try {
    const {port} = await server.start();
    const api = "http://127.0.0.1:" + port + "/api/";
    const send = (route = "chat") => fetch(api + route, {
      method:"POST", headers:{Prefer:"respond-async", "Content-Type":"application/json"},
      body: JSON.stringify({requestId:"example",message:"Test"})
    });
    assert.equal((await send()).status,403);
    assert.equal((await fetch(api+"preview/text",{method:"PUT",headers:{"Content-Type":"application/json"},body:"{}"})).status,403);
    assert.equal((await fetch(api+"insights")).status,200);
    assert.equal((await fetch(api+"insights",{method:"PUT",headers:{"Content-Type":"application/json"},body:"{}"})).status,403);
    role = "editor";
    assert.equal((await fetch(api+"research")).status,403);
    assert.equal((await fetch(api+"chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({message:"Search",research:{mode:"article"}})})).status,403);
    assert.equal((await send("onboarding")).status,403);
    assert.equal((await send()).status,409);
    assert.equal(tasks.length,0);
    assert.equal(eventsDb.listChatMessages(4).length,0);
    publishMode = "safe";
    assert.equal((await send()).status,202);
    assert.equal((await send()).status,202);
    assert.equal(tasks.length,1);
    assert.equal(tasks[0].draftOnly,true);
    assert.equal((await fetch(api + "chat/example")).status,200);
    role = "viewer";
    assert.equal((await fetch(api + "chat/example")).status,403);
  } finally {
    await server.stop();
    eventsDb.close();
    rmSync(root, {force:true, recursive:true});
  }
});

test("A starter keeps the chat draft private and preserves Safe Preview", {
  skip: !existsSync("dist/web/index.html")
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-starter-"));
  const platform = await createAlohaPlatform({
    dataDir:root, runDir:join(root, "run"), devAuth:true, studioPort:0, livePort:0
  });
  const browser = await firefox.launch();
  try {
    const cfg = platform.eventsDb.getSiteConfig()!;
    platform.eventsDb.saveSiteConfig({...cfg, publishMode:"safe"});
    const page = await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(12000);
    await page.request.post(platform.studioUrl + "/auth/dev-login", {data:{username:"owner"}});
    await page.goto(platform.studioUrl + "/_studio/");
    await page.fill("#chat-input", "Unsent idea");
    await page.click("#chat-template");
    await page.click('[data-ob-tpl="volunteer-club"]');
    assert.equal(await page.inputValue("#ob-idea-text"), "");
    await page.click('[data-ob-access="only_me"]');
    await page.click("#ob-next-btn");
    const done = page.waitForResponse(r => r.url().endsWith("/api/onboarding"), {timeout:60000});
    await page.click("#ob-launch-btn");
    const response = await done;
    assert.equal(response.status(), 200, (await response.text()).slice(0,150));
    await page.waitForSelector("#ob-launch-btn", {state:"detached"});
    assert.equal(await page.locator("#btn-setup").count(),0);
    assert.equal(await page.inputValue("#chat-input"), "Unsent idea");
    assert.equal(platform.eventsDb.listChatMessages(1).length,0);
    assert.equal(platform.eventsDb.getSiteConfig()!.publishMode,"safe");

    // Saving the same bytes can generate a late notification. A concurrent
    // content change or a previously untracked file still invalidates the check.
    const tm = platform.timeMachine;
    const repo = tm.options.appRepoDir;
    const app = join(repo,"app.lua");
    const content = readFileSync(app, "utf8");
    // Use the same lock as Studio so a background save cannot race the test's Git index.
    await platform.orchestrator.withWorkspaceLock(async () => {
      const tree = await tm.testWorkspace(true);
      writeFileSync(app, content);
      await tm.assertDraftUnchanged(tree);
      writeFileSync(app, content + "\n-- concurrent edit\n");
      await assert.rejects(tm.assertDraftUnchanged(tree), /Workspace changed/);
      writeFileSync(app, content);
      writeFileSync(join(repo,"concurrent.lua"), "return {}");
      await assert.rejects(tm.assertDraftUnchanged(tree), /Workspace changed/);
    });
  } finally {
    await browser.close();
    await platform.stop();
    rmSync(root, {force:true,recursive:true});
  }
});
