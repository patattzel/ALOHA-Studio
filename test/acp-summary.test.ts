import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAlohaPlatform } from "../src/server/index.js";
import { isAcpPermissionAllowed, runAcpSession } from "../src/server/agents/acp-adapter.js";

// A real ACP subprocess can announce commands before sending any response text.
const agent = `
const send = msg => console.log(JSON.stringify({ jsonrpc: "2.0", ...msg }));
const update = (sessionUpdate, rest) => send({
  method: "session/update", params: { sessionId: "review", update: { sessionUpdate, ...rest } }
});
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: {} });
  if (method === "session/new") {
    update("available_commands_update", { availableCommands: [{ name: "goal", description: "Run until finished" }] });
    send({ id, result: { sessionId: "review" } });
  }
  if (method === "session/prompt") {
    update("user_message_chunk", { content: { type: "text", text: "Private prompt" } });
    update("agent_thought_chunk", { content: { type: "text", text: "Thinking" } });
    update("tool_call", { title: "Check files" });
    update("agent_message_chunk", { content: { type: "image", data: "private" } });
    if (params.prompt[0].text !== "silent") {
      update("agent_message_chunk", { content: { type: "text", text: "No " } });
      update("future_update", { text: "More metadata" });
      update("agent_message_chunk", { content: { type: "text", text: "issues." } });
    }
    update("usage_update", { used: 12 });
    send({ id, result: { stopReason: "end_turn" } });
  }
});
`;

for (const prompt of ["review", "silent"]) {
  test("ACP keeps session metadata out of " + prompt + " responses", async () => {
    const messages: string[] = [];
    const result = await runAcpSession({
      command: process.execPath, args: ["-e", agent], cwd: process.cwd(), env: {}, prompt,
      timeoutMs: 5000,
      onUpdate: ({ kind, text }) => { if (kind === "message") messages.push(text); }
    });
    assert.equal(result.exitCode, 0);
    assert.match(result.rawLog, /available_commands_update/);
    assert.equal(result.assistantText, prompt === "review" ? "No issues." : "");
    assert.equal(messages.join(""), result.assistantText);
  });
}

test("Site health shows the review outcome while the log retains the actual answer", async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-review-summary-"));
  const platform = await createAlohaPlatform({
    dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0
  });
  try {
    const bin = join(root, "tools", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "agy"), "#!" + process.execPath + "\n" + agent, { mode: 0o755 });
    const cfg = platform.eventsDb.getSiteConfig()!;
    cfg.agentConfig.adapter = "antigravity";
    cfg.agentConfig.agentReviewEnabled = true;
    platform.eventsDb.saveSiteConfig(cfg);
    const [cp] = await platform.timeMachine.listCheckpoints();
    await platform.selfHeal.runPostCommitAutoReview({ ...cp, trigger: "terminal" });
    const health = await platform.selfHeal.getHealthStatus();
    assert.equal(health.detail, "AI review completed without edits, " + cp.shortSha);
    assert.equal(health.lastReviewSummary, health.detail);
    const card = platform.eventsDb.listActivityCards(10).find(c => c.kind === "review" && c.runId === cp.shortSha);
    assert.equal(card?.detail, cp.shortSha + ", No issues.");
  } finally {
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("A finished ACP turn releases Studio even when the server ignores EOF", async () => {
  const persistent = agent + "\nsetInterval(() => {}, 1000);";
  const opts = {command:process.execPath, cwd:process.cwd(), env:{}, prompt:"review", timeoutMs:4000};
  const started = Date.now();
  const result = await runAcpSession({...opts,args:["-e",persistent]});
  assert.equal(result.exitCode,0);
  assert.equal(result.assistantText,"No issues.");
  assert.ok(Date.now() - started < opts.timeoutMs);
  const cancelled = await runAcpSession({...opts,args:["-e",agent.replace("end_turn","cancelled")]});
  assert.notEqual(cancelled.exitCode,0);
  const incomplete = await runAcpSession({...opts,args:["-e","process.exit(0)"]});
  assert.notEqual(incomplete.exitCode,0);
  const hung = await runAcpSession({...opts,args:["-e","setInterval(()=>{},1000)"], timeoutMs:300});
  assert.equal(hung.exitCode,124);
});

test("ACP answers repeated draft edits once per request without granting persistent access", async () => {
  const script = agent.replace('if (method === "session/prompt") {', `
    if (method === "session/prompt") {
      global.promptId = id;
      for (const [n,path] of ["app.lua", "views/index.etlua", "../outside", "data/site.db"].entries()) {
        send({id:"edit-"+n, method:"session/request_permission", params:{
          toolCall:{title:"Edit file",kind:"edit",locations:[{path}]},
          options:[{kind:"allow_always",optionId:"always"},{kind:"allow_once",optionId:"once"}]
        }});
      }
      return;
    }
    if (String(id).startsWith("edit-")) {
      const answer = JSON.parse(line).result.outcome;
      if (id === "edit-0" || id === "edit-1") {
        if (answer.outcome !== "selected" || answer.optionId !== "once") process.exit(2);
      } else if (answer.outcome !== "cancelled") process.exit(3);
      if (id === "edit-3") {
        update("agent_message_chunk", {content:{type:"text",text:"Finished"}});
        send({id:global.promptId,result:{stopReason:"end_turn"}});
      }
      return;
  `);
  const result = await runAcpSession({command:process.execPath,args:["-e",script],
    cwd:process.cwd(),env:{},prompt:"Edit draft",timeoutMs:4000});
  assert.equal(result.exitCode,0);
  assert.equal(result.assistantText,"Finished");
});

test("A denied string-ID permission request does not stall the ACP turn", async () => {
  const script = agent.replace('if (method === "session/prompt") {', `
    if (method === "session/prompt") {
      global.promptId = id;
      send({id:"request-1",method:"session/request_permission",params:{
        toolCall:{title:"Run shell command"},options:[{kind:"allow_once",optionId:"yes"}]
      }});
      return;
    }
    if (id === "request-1") {
      const answer = JSON.parse(line);
      if (answer.result.outcome.outcome !== "cancelled") process.exit(2);
      send({id:global.promptId,result:{stopReason:"end_turn"}});
      return;
  `);
  const result = await runAcpSession({command:process.execPath,args:["-e",script],
    cwd:process.cwd(),env:{},prompt:"review",timeoutMs:3000});
  assert.equal(result.exitCode,0);
});

test("A text-only agy interview needs no image capability and cannot approve a draft edit", async () => {
  const script = agent.replace('if (method === "session/prompt") {', `
    if (method === "session/prompt") {
      if (params.prompt.length !== 1 || params.prompt[0].type !== "text") process.exit(3);
      global.promptId = id;
      send({id:"edit-1",method:"session/request_permission",params:{
        toolCall:{title:"Edit file", locations:[{path:"app.lua"}]},
        options:[{kind:"allow_once",optionId:"yes"}]
      }});
      return;
    }
    if (id === "edit-1") {
      if (JSON.parse(line).result.outcome.outcome !== "cancelled") process.exit(2);
      update("agent_message_chunk", {content:{type:"text", text:"Which routes should stay?"}});
      send({id:global.promptId,result:{stopReason:"end_turn"}});
      return;
  `);
  const result = await runAcpSession({command:process.execPath, args:["-e",script],
    cwd:process.cwd(),env:{},prompt:"Interview the owner",images:[],timeoutMs:4000});
  assert.equal(result.exitCode,0);
  assert.equal(result.assistantText,"Which routes should stay?");
  assert.doesNotMatch(result.rawLog,/Interview the owner/);
});

test("Returning to Studio on a phone refreshes a missed review result without a page reload", {
  skip: !existsSync("dist/web/index.html")
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-review-resume-"));
  const platform = await createAlohaPlatform({
    dataDir:root, runDir:join(root,"run"), devAuth:true, studioPort:0, livePort:0
  });
  const {firefox,webkit} = await import("playwright-core");
  const browser = await (process.env.ALOHA_TEST_WEBKIT === "1" ? webkit : firefox).launch();
  try {
    const cfg = platform.eventsDb.getSiteConfig()!;
    cfg.agentConfig.adapter = "antigravity";
    cfg.agentConfig.agentReviewEnabled = true;
    platform.eventsDb.saveSiteConfig({...cfg,onboarded:true});
    const bin = join(root,"tools","bin");
    mkdirSync(bin,{recursive:true});
    writeFileSync(join(bin,"agy"), "#!" + process.execPath + "\n" + agent, {mode:0o755});
    const [cp] = await platform.timeMachine.listCheckpoints();
    const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
    page.setDefaultTimeout(10000);
    const url = platform.studioUrl;
    assert.equal((await page.request.get(url+"/api/guard/status")).status(),401);
    await page.request.post(url+"/auth/dev-login",{data:{username:"owner"}});
    // Prevent WebSocket delivery so only a fresh authenticated snapshot can end the review.
    await page.routeWebSocket("**/ws", () => {});
    const stale = {state:"reviewing",label:"Reviewing code…",phaseStartedAt:Date.now()-240000,detail:"antigravity"};
    let missed = true;
    await page.route(/\/api\/(bootstrap|guard\/status)$/,async route=>{
      const response = await route.fetch();
      const data = await response.json();
      if (missed) Object.assign(data.health,stale);
      await route.fulfill({response,json:data});
    });
    await page.goto(url+"/_studio/");
    await page.tap("#btn-health-pill");
    await page.tap("#btn-health-open-log");
    await page.waitForSelector("[data-review-clock]");
    assert.match(await page.locator("[data-review-clock]").innerText(),/^4:/);
    await platform.selfHeal.runPostCommitAutoReview({...cp,trigger:"terminal"});
    missed = false;
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForSelector("[data-review-clock]",{state:"detached"});
    await page.getByText("AI review completed without edits",{exact:true}).first().waitFor();
    assert.equal(platform.orchestrator.isBusy(),false);
  } finally {
    await browser.close();
    await platform.stop();
    rmSync(root,{recursive:true,force:true});
  }
});

test("Active ACP edits outlive the idle interval and send images without logging them", async () => {
  const script = agent.replace('result: {}','result:{agentCapabilities:{promptCapabilities:{image:true}}}')
    .replace('if (method === "session/prompt") {', 'if (method === "session/prompt") { if(params.prompt[1]?.data!=="photo") process.exit(9);')
    .replace('send({ id, result: { stopReason: "end_turn" } });', [
      'update("plan",{entries:[{status:"completed"},{status:"pending"}]});',
      'const timer = setInterval(()=>update("tool_call_update",{title:"edit"}),150);',
      'setTimeout(()=>{clearInterval(timer); send({id,result:{stopReason:"end_turn"}});},1400);'
    ].join("\n"));
  const updates:unknown[] = [];
  const opts = {command:process.execPath,args:["-e",script],cwd:process.cwd(),env:{},prompt:"Edit",
    idleMs:950,referenceImages:["photo"]};
  const result = await runAcpSession({...opts,onActivity:u=>updates.push(u)});
  assert.equal(result.exitCode,0);
  assert.equal(result.rawLog,"");
  assert.ok(updates.length>5);
  assert.ok(!JSON.stringify(updates).includes("Thinking"));
  assert.ok(updates.some(u=>JSON.stringify(u).includes('"done":1,"total":2')));
  const silent = await runAcpSession({...opts, args:["-e",'setInterval(()=>console.log("{}"),50)'],idleMs:300});
  assert.equal(silent.exitCode,124);
});

test("A stalled chat with valid changes saves a checked draft even in Instant Live", async t => {
  const { LocalDirectRuntimeBackend } = await import("../src/server/runtime/launcher.js");
  const root = mkdtempSync(join(tmpdir(), "aloha-stall-"));
  const platform = await createAlohaPlatform({
    dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0
  });
  try {
    const bin = join(root, "tools", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "agy"), "#!" + process.execPath + "\n" + agent, { mode: 0o755 });
    const cfg = platform.eventsDb.getSiteConfig()!;
    cfg.agentConfig.adapter = "antigravity";
    cfg.publishMode = "turbo";
    const live = cfg.publishedCommitSha;
    platform.eventsDb.saveSiteConfig(cfg);
    let called = false;
    t.mock.method(LocalDirectRuntimeBackend.prototype,"runAcpTask",async (spec:import("../src/server/runtime/launcher.js").RuntimeAcpSpec)=>{
      if (called) return {exitCode:0,assistantText:"",rawLog:""};
      assert.equal(spec.idleMs,600000);
      assert.deepEqual(spec.referenceImages,["design"]);
      spec.onActivity!({kind:"tool"});
      assert.equal(platform.orchestrator.getProgress("chat:abc")?.stage,"Working with files");
      for(let i=0;i<100;i++) spec.onActivity!({kind:"tool",action:i%2?"edit":"read",entry:"app.lua"});
      const lines=platform.orchestrator.getProgress("chat:abc")!.lines;
      assert.equal(lines.length,80);
      assert.equal(lines.at(-1)!.text,"edit app.lua");
      assert.equal(platform.orchestrator.getProgress("chat:def"),undefined);
      if (!called) writeFileSync(join(spec.cwd,"app.lua"),"\n-- a completed edit\n",{flag:"a"});
      called = true;
      return {exitCode:124,assistantText:"",rawLog:""};
    });
    const input = {prompt:"Update",trigger:"user-prompt" as const,
      attachments:[{kind:"image" as const,name:"ref.jpg",images:["design"]}]};
    const result = await platform.orchestrator.enqueueRun({...input,requestId:"chat:abc"});
    assert.ok(result.ok,result.errorMessage);
    assert.match(result.summary,/unfinished/);
    assert.equal(result.checkpoint?.isPublished,false);
    assert.equal(platform.eventsDb.getSiteConfig()!.publishedCommitSha,live);
    assert.equal(platform.orchestrator.getProgress("chat:abc"),undefined);
    const unchanged = await platform.orchestrator.enqueueRun({...input,requestId:"chat:no-edit"});
    assert.ok(unchanged.ok,unchanged.errorMessage);
    assert.equal(unchanged.checkpoint,undefined);
    assert.match(unchanged.summary,/No files changed/);
    assert.equal(platform.eventsDb.getSiteConfig()!.publishedCommitSha,live);
  } finally {
    await platform.stop();
    rmSync(root,{recursive:true,force:true});
  }
});

test("The isolated launcher forwards plan counts and final answer over the same socket",async()=>{
  const { LauncherDaemon } = await import("../src/server/launcher-daemon.js");
  const { SocketLauncherBackend } = await import("../src/server/runtime/launcher.js");
  const root = mkdtempSync(join(tmpdir(),"acp-"));
  const socketPath = join(root,"l.sock");
  const daemon = new LauncherDaemon({socketPath,appUid:2000,appGid:2000,agentUid:2001,agentGid:2001,
    agentHome:root, cloudronGid:1000,useSetpriv:false,allowedAppRoot:root,toolsRoot:root});
  try {
    mkdirSync(join(root,"bin"));
    const command = join(root,"bin","agy");
    writeFileSync(command, "#!" + process.execPath + "\n" + agent.replace('update("usage_update", { used: 12 });',
      'update("plan",{entries:[{status:"completed"}]});'), {mode:0o755});
    await daemon.listen();
    const socket = new SocketLauncherBackend(socketPath);
    let done = 0;
    const result = await socket.runAcpTask({command,args:[],cwd:root,env:{},prompt:"Update",
      idleMs:3000,onActivity:e=>{done=e.steps?.done || done;}});
    assert.equal(result.exitCode,0);
    assert.equal(result.assistantText,"No issues.");
    assert.equal(done,1);
  } finally {
    await daemon.close();
    rmSync(root,{recursive:true,force:true});
  }
});

test("Live terminal only exposes recognised tool metadata", async () => {
  const {toolActivity}=await import("../src/server/agents/acp-adapter.js");
  assert.deepEqual(toolActivity({kind:"execute",status:"failed",title:"secret",rawInput:"secret",
    locations:[{path:"/home/username/app.lua"}]}),{kind:"tool",action:"execute",status:"failed",entry:"app.lua"});
  assert.deepEqual(toolActivity({kind:"secret",title:"secret",locations:[{path:"private.txt"}]}),{kind:"tool"});
});

test("agy can continue a denied shell request with native edits in the same turn", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agy-acp-")));
  try {
    const script = agent.replace('if (method === "session/prompt") {', [
      'if (method === "session/set_mode") process.exit(7);',
      'const request = (n, toolCall, options = []) => send({id:"permission-"+n,method:"session/request_permission",params:{',
      '  toolCall,options:[{kind:"allow_always",optionId:"always"},{kind:"reject_once",optionId:"deny"},',
      '    {kind:"allow_once",optionId:"unsandboxed"},...options]',
      '}});',
      'const once = [{kind:"allow_once",optionId:"once"}];',
      'if (method === "session/prompt") {',
      '  if (!params.prompt[0].text.includes("view_file") || !params.prompt[0].text.endsWith("Migrate the draft")) process.exit(8);',
      '  global.promptId = id;',
      '  return request(1,{kind:"execute",title:"Run command",rawInput:{CommandLine:"aloha-agent status",Cwd:process.cwd()}},once);',
      '}',
      'if (String(id).startsWith("permission-")) {',
      '  const n = Number(id.split("-")[1]), answer = JSON.parse(line).result.outcome;',
      '  if(answer.outcome !== "selected" || answer.optionId !== ([2,3,4,5].includes(n) ? "once" : "deny")) process.exit(9);',
      '  if(n===1) return request(2,{kind:"search",title:"list_dir",rawInput:{DirectoryPath:process.cwd()}},once);',
      '  if(n===2) return request(3,{kind:"read",title:"view_file",rawInput:{AbsolutePath:process.cwd()+"/app.lua"}},once);',
      '  if(n===3) return request(4,{kind:"edit",title:"write_to_file",rawInput:{TargetFile:"views/start.etlua",Description:"Create page",EmptyFile:false,Overwrite:true,CodeContent:"<main>Test</main>"}},once);',
      '  if(n===4) return request(5,{kind:"edit",title:"replace_file_content",rawInput:{TargetFile:"app.lua",Description:"Add route",ReplacementContent:"-- test"}},once);',
      '  if(n===5) return request(6,{kind:"edit",title:"Edit file",locations:[{path:"app.lua"}]});',
      '  update("agent_message_chunk", {content:{type:"text",text:"Edited with native tools"}});',
      '  return send({id:global.promptId,result:{stopReason:"end_turn"}});'
    ].join("\n"));
    const command = join(root, "agy");
    const wrapper = join(root, "setpriv");
    writeFileSync(command, "#!" + process.execPath + "\n" + script, {mode:0o755});
    writeFileSync(wrapper, "#!/bin/sh\nshift\nexec \"$@\"\n", {mode:0o755});
    for (const spec of [{command,args:["acp"]},{command:wrapper,args:["--",command,"acp"]}]) {
      const result = await runAcpSession({...spec, cwd:root, env:{}, prompt:"Migrate the draft", timeoutMs:5000});
      assert.equal(result.exitCode,0);
      assert.equal(result.assistantText,"Edited with native tools");
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("agy file metadata never overrides protected paths, scripts or unsandboxed execution", () => {
  const allowed = (rawInput:object, content?:object[]) =>
    isAcpPermissionAllowed({toolCall:{kind:"edit",title:"write_to_file",locations:[{path:"app.lua"}],rawInput,content}},process.cwd());
  assert.ok(allowed({TargetFile:"app.lua",Description:"A local edit",EmptyFile:true}));
  for (const value of [
    {TargetFile:"../other",Description:"A local edit"},
    {TargetFile:"app.lua",Description:{command:"no"}},
    {TargetFile:"app.lua",EmptyFile:"../other"},
    {TargetFile:"app.lua",Description:"A local edit",Script:"no"},
    {TargetFile:"app.lua",CommandLine:"no"},
    {TargetFile:"app.lua",Unsandboxed:true}
  ]) assert.equal(allowed(value),false);
  assert.equal(allowed({TargetFile:"app.lua"},[{type:"diff",path:"../other"}]),false);
});

test("agy edit_file treats Target as CSS text only for matching native arguments and diff", t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agy-edit-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(tmpdir(), join(root, "linked"));
  const oldText = String.raw`.button::after { content: "\2192"; }`;
  const newText = String.raw`.button::after { content: "\2191"; }`;
  const request = (file = "static/css/app.css") => {
    const path = join(root, file);
    const args = { Path: path, Target: oldText, Replacement: newText };
    return {
      name: "edit_file", kind: "edit", title: "File " + file, locations: [{path}],
      args, rawInput: {...args}, content: [{type: "diff", path, oldText, newText}]
    };
  };
  const call = request();
  const allowed = (override: object) => isAcpPermissionAllowed({toolCall: {...call, ...override}}, root);
  assert.ok(allowed({}));
  for (const file of ["../outside", "linked/app.css", ".git/config", "data/site.db", "uploads/app.css"]) {
    assert.equal(allowed(request(file)), false, file);
  }
  const other = request("views/index.etlua");
  for (const mismatch of [
    {name: "other"}, {kind: "read"}, {title: "Run command"}, {title: other.title},
    {command: "no"}, {file_path: "../outside"}, {unsandboxed: true},
    {args: undefined}, {rawInput: undefined}, {args: other.args}, {rawInput: other.rawInput},
    {locations: []}, {locations: other.locations}, {locations: [...call.locations, ...other.locations]},
    {content: []}, {content: other.content}, {content: [...call.content, ...other.content]},
    {content: [{...call.content[0], oldText: "different"}]}, {content: [{...call.content[0], newText: "different"}]},
    {args: {...call.args, command: "no"}}, {rawInput: {...call.rawInput, Path: "../outside"}},
    {rawInput: {...call.rawInput, Target: {path: "../outside"}}}
  ]) assert.equal(allowed(mismatch), false, JSON.stringify(mismatch));
  assert.equal(isAcpPermissionAllowed({toolCall: call, path: other.args.Path}, root), false);
});

test("agy edit_file batch requires matching per-edit diffs in order for a single local file", t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agy-batch-")));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const edits = [
    {Target: ".old {}", Replacement: ""},
    {Target: 'content: "\\2192"', Replacement: 'content: "$&\\2191"'}
  ];
  const request = (file = "static/app.css") => {
    const path = join(root, file);
    return {
      sessionUpdate:"tool_call", toolCallId:"native", status:"pending",
      name:"edit_file", kind:"edit", title:"File " + file, locations:[{path}],
      args:{Path:path, Edits:edits},
      rawInput:{Edits:edits.map(({Target, Replacement}) => ({Replacement, Target})), Path:path},
      content:edits.map(({Target, Replacement}) => ({type:"diff", path, oldText:Target, newText:Replacement}))
    };
  };
  const call = request(), path = call.args.Path, [first, last] = call.content;
  const allowed = (override:object) => isAcpPermissionAllowed({toolCall:{...call, ...override}}, root);
  mkdirSync(join(root, "static"));
  writeFileSync(path, edits.map(e => e.Target).join("\n"));
  assert.ok(allowed({}));
  const other = request("other.css");
  writeFileSync(other.args.Path, "other");
  symlinkSync(join(root, "static"), join(root, "linked"));
  symlinkSync(path, join(root, "symlink.css"));
  for (const file of ["../outside", "linked/app.css", "symlink.css", "static",
                      ".git/config", "data/site.db", "uploads/app.css"]) {
    assert.equal(allowed(request(file)), false, file);
  }
  assert.equal(isAcpPermissionAllowed({toolCall:call, path:other.args.Path}, root), false);
  for (const mismatch of [
    {name:"other"}, {kind:"read"}, {title:other.title}, {command:"no"}, {unsandboxed:true},
    {args:undefined}, {rawInput:undefined}, {args:other.args}, {rawInput:other.rawInput},
    {rawInput:{...call.rawInput, Edits:[...edits].reverse()}}, {args:{...call.args, Target:"extra"}},
    {locations:[]}, {locations:other.locations}, {locations:[...call.locations, ...other.locations]},
    {content:[]}, {content:[first]}, {content:[last, first]}, {content:[first, last, last]},
    {content:[first, other.content[1]]}, {content:[first, {...last, type:"text"}]},
    {content:[first, {...last, path:"../outside"}]}, {content:[first, {...last, command:"no"}]},
    {content:[first, {...last, oldText:"different"}]}, {content:[first, {...last, newText:"different"}]},
  ]) assert.equal(allowed(mismatch), false, JSON.stringify(mismatch));
  for (const Edits of [
    null, [edits[0], null], [edits[0], {...edits[1], command:"no"}], [edits[0], {...edits[1], Path:path}],
    [edits[0], {...edits[1], Target:{path}}], [edits[0], {...edits[1], Replacement:false}]
  ]) assert.equal(allowed({args:{Path:path, Edits}, rawInput:{Path:path, Edits}}), false, JSON.stringify(Edits));
  for (const count of [0, 65]) {
    const args = {Path:path, Edits:Array(count).fill(edits[0])};
    assert.equal(allowed({args, rawInput:args, content:Array(count).fill(first)}), false);
  }
  linkSync(path, join(root, "alias.css"));
  assert.equal(allowed({}), false);
});

test("agy batch gets allow_once in an editing turn and reject_once during a review", async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "agy-permission-")));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  writeFileSync(join(cwd, "app.lua"), "return {a=1,b=2}");
  const script = agent.replace('if (method === "session/prompt") {', `
    if (method === "session/prompt") {
      global.promptId = id;
      const path = process.cwd() + "/app.lua";
      const args = {Path:path,Edits:[{Target:"a=1",Replacement:"a=3"},{Target:"b=2",Replacement:"b=4"}]};
      const content = args.Edits.map(e=>({type:"diff",path,oldText:e.Target,newText:e.Replacement}));
      return send({id:"batch",method:"session/request_permission",params:{
        toolCall:{name:"edit_file",kind:"edit",title:"File app.lua",locations:[{path}],args,rawInput:args,content},
        options:[{kind:"allow_once",optionId:"once"},{kind:"reject_once",optionId:"deny"}]
      }});
    }
    if (id === "batch") {
      const answer = JSON.parse(line).result.outcome;
      if (answer.outcome !== "selected") process.exit(2);
      update("agent_message_chunk", {content:{type:"text", text:answer.optionId}});
      return send({id:global.promptId,result:{stopReason:"end_turn"}});
  `);
  for (const images of [undefined, []]) {
    const result = await runAcpSession({command:process.execPath, args:["-e", script],
      cwd, env:{}, prompt:"Check the draft", images, timeoutMs:4000});
    assert.equal(result.exitCode, 0);
    assert.equal(result.assistantText, images ? "deny" : "once");
    assert.equal(result.failedWrites, undefined);
  }
});
