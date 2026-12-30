import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { findFocus, parseFocusedReply, focusedPrompt } from "../src/server/agents/focused-chat.js";
import { createAlohaPlatform } from "../src/server/index.js";
import { LocalDirectRuntimeBackend, type RuntimeAcpSpec } from "../src/server/runtime/launcher.js";
import { Quality } from "../src/server/quality.js";
import { EventsDb } from "../src/server/db/events-db.js";

const task = {requestId:"chat:one",trigger:"user-prompt" as const,prompt:"Change the footer in views/index.etlua only."};
const source = '<main><%= site_name %></main>\r\n<footer>Morning crew</footer>\r\n';
const edit = {from:2,to:2,lines:["<footer>Volunteer desk</footer>"],summary:"Changed the footer."};

test("Chat focus requires an unambiguous presentation file and excludes imports and backend tasks",()=>{
  const root = mkdtempSync(join(tmpdir(),"scope-"));
  const db = new EventsDb(":memory:");
  try {
    mkdirSync(join(root,"views"));
    writeFileSync(join(root,"views/index.etlua"),source);
    writeFileSync(join(root,"app.lua"),"backend code");
    const find = (prompt:string) => findFocus(root,{...task,prompt})?.path;
    assert.equal(find(task.prompt),"views/index.etlua");
    assert.equal(find('Ersetze den Text "Morning crew" durch "Crew".'),"views/index.etlua");
    assert.equal(find('Change the footer colour'),"views/index.etlua");
    for (const prompt of ["Edit app.lua","Change login in views/index.etlua","Edit ../views/index.etlua",
      "Edit views/index.etlua and app.lua","Rewrite the whole site","Use the full workspace for views/index.etlua"]) {
      assert.equal(find(prompt),undefined);
    }
    assert.equal(findFocus(root,{...task,requestId:"migration:test"}),undefined);
    assert.equal(findFocus(root,{...task,trigger:"auto-review"}),undefined);
    writeFileSync(join(root,"views/other.etlua"),source+"do not include this");
    assert.equal(find("Update the footer"),undefined);
    const focus = findFocus(root,task)!;
    const prompt = focusedPrompt(focus,task,new Quality(db).preferences().notes,"");
    assert.match(prompt,/2\|<footer>Morning crew/);
    assert.doesNotMatch(prompt,/backend code|do not include this|aloha-agent|aloha-ui/);
    const reply = parseFocusedReply(focus,JSON.stringify(edit));
    assert.equal(reply?.content,source.replace("Morning crew","Volunteer desk"));
    assert.equal(parseFocusedReply(focus,'{"workspace":true}'),null);
    for (const proposed of [{workspace:true,extra:"more"}, {...edit,path:"app.lua"}, {...edit,to:100},
      {...edit,from:0}, {...edit,lines:["text\nmore"]}, {...edit,lines:["<% run() %>"]},
      {...edit,lines:["<script>run()</script>"]}, {...edit,from:1}, {...edit,lines:["x".repeat(5000)]}]) {
      assert.throws(()=>parseFocusedReply(focus,JSON.stringify(proposed)),/valid focused/);
    }
    assert.throws(()=>parseFocusedReply(focus,"Here is an answer"),/valid focused/);
    writeFileSync(join(root,"views/index.etlua"),"a".repeat(16500));
    assert.equal(find(task.prompt),undefined);
  } finally { db.close(); rmSync(root,{recursive:true,force:true}); }
});

test("agy Chat checks and saves a single focused response, charges for explicit escalation and preserves a concurrent edit", async t=>{
  // These calls must share a UTC day even when CI straddles midnight.
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const root = mkdtempSync(join(tmpdir(),"focus-"));
  const platform = await createAlohaPlatform({dataDir:root,runDir:join(root,"run"),devAuth:true,studioPort:0,livePort:0});
  try {
    const repo = platform.timeMachine.options.appRepoDir;
    const target = join(repo,"views/index.etlua");
    const original = readFileSync(target,"utf8").split("\n")[0];
    const cfg = platform.eventsDb.getSiteConfig()!;
    cfg.agentConfig.adapter = "antigravity";
    cfg.agentConfig.agentReviewEnabled = false;
    cfg.publishMode = "safe";
    platform.eventsDb.saveSiteConfig(cfg);
    mkdirSync(join(root,"tools/bin"),{recursive:true});
    writeFileSync(join(root,"tools/bin/agy"),"#!/bin/sh\nexit 1\n",{mode:0o755});
    const {configureInsights}=await import("../src/server/insights.js");
    configureInsights(platform.eventsDb,[],{whole:true, exclusions:["/internal-project"], retention:90, breakdowns:true});
    const calls:RuntimeAcpSpec[] = [];
    const outcome = (assistantText:string)=>({exitCode:0,assistantText,rawLog:""});
    t.mock.method(LocalDirectRuntimeBackend.prototype,"runAcpTask",async (spec:RuntimeAcpSpec)=>{
      calls.push(spec);
      if (calls.length <= 3) {
        assert.match(spec.prompt, /90 UTC calendar days/);
        assert.doesNotMatch(spec.prompt, /internal-project/);
      }
      if (calls.length===1) {
        assert.notEqual(spec.cwd,repo);
        assert.deepEqual(spec.images,["mock-image"]);
        assert.ok(spec.prompt.includes("1|"+original));
        assert.equal(spec.idleMs,600000);
        return outcome(JSON.stringify({...edit,from:1,to:1,lines:[original,...edit.lines]}));
      }
      if (calls.length===2) {
        assert.deepEqual(spec.images,[]);
        return outcome('{"workspace":true}');
      }
      if (calls.length===3) {
        assert.equal(spec.cwd,repo);
        assert.equal(spec.images,undefined);
        assert.ok(spec.prompt.includes(task.prompt));
        assert.ok(!spec.prompt.includes('"workspace":true'));
        return outcome("Workspace inspected");
      }
      writeFileSync(target,"<p>Concurrent manual edit</p>\n");
      return outcome(JSON.stringify({...edit,lines:["<footer>New title</footer>"]}));
    });
    const initial = await platform.orchestrator.enqueueRun({...task,attachments:[{name:"sample.jpg",kind:"image",images:["mock-image"]}]});
    assert.ok(initial.ok,initial.errorMessage);
    assert.equal(initial.checkpoint?.isPublished,false);
    assert.equal(platform.eventsDb.listRecentAgentRuns(1)[0].model,"CLI default");
    assert.match(readFileSync(target,"utf8"),/Volunteer desk/);
    assert.equal(calls.length,1);
    assert.ok(!existsSync(calls[0].cwd));
    const cards = platform.eventsDb.listActivityCards(20);
    assert.ok(cards.some(c=>c.title.startsWith("Checks and save in ")));
    assert.ok(cards.some(c=>c.title.startsWith("Focused response in ")));
    const second = await platform.orchestrator.enqueueRun({...task,requestId:"chat:two"});
    assert.ok(second.ok,second.errorMessage);
    assert.equal(calls.length,3);
    assert.equal(new Quality(platform.eventsDb).state().calls,3);
    const conflict = await platform.orchestrator.enqueueRun({...task,requestId:"chat:three"});
    assert.equal(conflict.ok,false);
    assert.match(conflict.errorMessage!,/Workspace changed/);
    assert.equal(readFileSync(target,"utf8"),"<p>Concurrent manual edit</p>\n");
    assert.equal(platform.eventsDb.getSiteConfig()!.publishedCommitSha,cfg.publishedCommitSha);
  } finally { await platform.stop(); rmSync(root,{recursive:true,force:true}); }
});

test("Daily call accounting resets at UTC midnight during a multi-step edit",t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.parse("2026-12-29T23:59:59.900Z")});
  const db = new EventsDb(":memory:");
  t.after(()=>db.close());
  const q = new Quality(db);
  q.reserveCall();
  assert.equal(q.state().calls,1);
  t.mock.timers.tick(100);
  assert.equal(q.state().calls,0);
  q.reserveCall();
  q.reserveCall();
  assert.equal(new Quality(db).state().calls,2);
});
