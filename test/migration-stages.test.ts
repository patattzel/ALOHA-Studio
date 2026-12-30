import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {migrationStages,ndjsonStream,pageBrief,repairInstruction,unavailableRoutes} from "../src/server/agents/migration-plan.js";
import {migrationPrompt} from "../src/shared/migration.js";
import {isAcpPermissionAllowed,runAcpSession} from "../src/server/agents/acp-adapter.js";

const paths=["/","/services","/contact","/about"];
const checks=paths.map(path=>({path,schemas:[]}));
test("Large imports preserve owner decisions and focus each page on its source and shared layout",()=>{
  const plan=migrationStages(checks);
  assert.deepEqual(plan.map(step=>step.page).filter(Boolean),paths);
  assert.equal(plan.length,paths.length+3);
  assert.match(plan[0].instruction,/44px/);
  assert.match(repairInstruction("Touch target too small: footer link",false),/44 by 44/);
  assert.doesNotMatch(repairInstruction("Missing migration page",false),/44 by 44/);
  assert.equal(migrationStages([{...checks[0],gate:true},...checks]).length,0);
  const ref=paths.map((path,i)=>i+".astro\nRoute "+path+"\nCopy for "+i).join("\n\n")+"\n\nLayout.astro\nFooter";
  const prompt=migrationPrompt(ref,[{question:"Style?",answer:"Keep the font"}],[],true);
  for (const [i,path] of paths.entries()) {
    const brief=pageBrief(prompt,path);
    assert.ok(brief.includes("Keep the font") && brief.includes("Footer"));
    assert.deepEqual(brief.match(/Copy for \d/g),["Copy for "+i]);
  }
  assert.match(repairInstruction("same",true),/Switch approach/);
});

test("Only detected menus get specific guidance on synchronizing the panel and its controls",()=>{
  const steps=migrationStages([{...checks[0],menu:true},...checks.slice(1)]);
  assert.match(steps[0].instruction,/aria-controls.*aria-expanded.*x-show.*never a static hidden class.*375px.*clickable links/);
  assert.ok(steps.slice(1).every(step=>!step.instruction.includes("x-show")));
  assert.doesNotMatch(migrationStages(checks)[0].instruction,/x-show/);
});

test("The preflight reports every unavailable page without following redirects",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"preflight-"));
  const socket=join(dir,"test.sock");
  const server=createServer((req,res)=>{
    if (req.url==="/contact")res.writeHead(302,{location:"/"});
    if (req.url==="/about")res.writeHead(500);
    res.end();
  });
  try {
    await new Promise<void>(done=>server.listen(socket,done));
    assert.deepEqual(await unavailableRoutes(socket,checks),["/contact","/about"]);
    await assert.rejects(unavailableRoutes(socket,[{path:"//bad",schemas:[]}]));
  }finally{
    server.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test("NDJSON retains split lines and EOF and ignores the tail of an oversized frame",()=>{
  const lines:string[]=[];
  const parse=ndjsonStream(line=>lines.push(line));
  parse('{"a":');
  parse('1}\r');
  parse('\n'+'x'.repeat(524289));
  parse('{"b":2}\n{"c":3}');
  parse("",true);
  assert.deepEqual(lines,['{"a":1}','{"c":3}']);
});

test("An ACP end_turn cannot erase a failed write. Successful retries clear the failure",async()=>{
  const cwd=process.cwd();
  const call={kind:"edit",title:"Write",locations:[{path:"app.lua"}],rawInput:{Path:"app.lua"}};
  assert.equal(isAcpPermissionAllowed({toolCall:{...call,args:{Path:"../other"}}},cwd),false);
  for (const retry of [false,true]){
    const script=[
      'const send=o=>console.log(JSON.stringify(o));',
      'require("node:readline").createInterface({input:process.stdin}).on("line",line=>{',
      'const {id,method}=JSON.parse(line);',
      'if(method==="session/prompt"){',
      'const update=data=>send({method:"session/update",params:{update:{toolCallId:"one",sessionUpdate:"tool_call_update",...data}}});',
      'update({kind:"edit",locations:[{path:"views/about.etlua"}]});',
      'update({status:"failed",rawOutput:"ENOSPC private body"});',
      retry?'update({status:"completed"});':'',
      '} send({id,result:{sessionId:"s",stopReason:"end_turn"}});});'
    ].join("\n");
    const result=await runAcpSession({command:process.execPath,args:["-e",script],cwd,env:{},prompt:"Build",referenceImages:[]});
    assert.equal(result.exitCode,0);
    assert.deepEqual(result.failedWrites,retry?undefined:["views/about.etlua (ENOSPC)"]);
    assert.equal(result.rawLog,"");
  }
});
