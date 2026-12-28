import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFiles,prepareFiles } from "../src/server/agents/chat-files.js";

test("References are validated, bounded and temporary",()=>{
  const doc = {kind:"text",name:"brief.md",text:"Navy blue"};
  for (const raw of [[{...doc,name:"../file"}],[{...doc,text:"a".repeat(20001)}],
    Array(6).fill(doc),[{name:"photo",kind:"image",images:["invalid"]}]]) {
    assert.throws(()=>parseFiles(raw,"antigravity"));
  }
  const binary = {kind:"file",name:"file.dat",data:"YWJj"};
  assert.throws(()=>parseFiles([binary],"direct-llm"));
  const root = mkdtempSync(join(tmpdir(),"aloha-files-"));
  try {
    const refs = prepareFiles(parseFiles([doc,binary],"codex"),false,root);
    const path = JSON.parse(refs.prompt.split("\n").at(-1)!)[1].path;
    assert.equal(readFileSync(path,"utf8"),"abc");
    assert.doesNotMatch(refs.prompt,/YWJj/);
    refs.cleanup();
    assert.equal(existsSync(path),false);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("Timing guidance needs three successful runs and excludes other models and background tasks",async t=>{
  const {EventsDb} = await import("../src/server/db/events-db.js");
  const db = new EventsDb(":memory:");
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  try {
    function run(duration:number, model="a",trigger="user-prompt",ok=true) {
      const rec = db.createAgentRun({adapter:"acp",provider:"local",model,trigger});
      t.mock.timers.tick(duration*1000);
      db.finishAgentRun(rec.id,ok?"completed":"failed",0);
    }
    run(40); run(80); run(200,"b"); run(15,"a","auto-review"); run(25,"a","user-prompt",false);
    assert.equal(db.typicalSeconds("acp","local","a"),undefined);
    run(130);
    assert.equal(db.typicalSeconds("acp","local","a"),80);
    run(120);
    assert.equal(db.typicalSeconds("acp","local","a"),100);
  } finally { db.close(); }
});
