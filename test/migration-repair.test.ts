import assert from "node:assert/strict";
import {test} from "node:test";
import { hasJourney, missingImportChecks, preflightImportChecks, onlyNarrowedLinks, repairBrief } from "../src/server/agents/migration-repair.js";
import { migrationPrompt } from "../src/shared/migration.js";
import {Quality} from "../src/server/quality.js";
import {EventsDb} from "../src/server/db/events-db.js";

const selector = "header a[href='/']";
const failure = "320px /film step 3 tap " + selector + ": strict mode violation (multiple matches)";
const plan = (click:string,text="Home")=>JSON.stringify([{path:"/film",steps:[{click},{text}]}]);
const tree = (id:string)=>"100644 blob "+ "c".repeat(40)+"\ttests/kernbox.sql\n100644 blob "+id.repeat(40)+"\tui-checks.json";
const compare = (next:string,error=failure,old=plan(selector),changed=tree("b"))=>
  onlyNarrowedLinks(tree("a"),changed,error,async hash=>hash[0]==="a"?old:next);

test("Only the reported ambiguous local navigation click can be narrowed, with no change of destination",async()=>{
  assert.ok(hasJourney(tree("a")));
  assert.equal(hasJourney("100644 blob abc\ttests/ui-checks.json"),false);
  const good=plan(selector+"#brand");
  assert.ok(await compare(good));
  assert.ok(await compare(good,failure.replace(" tap "," click ")));
  assert.equal(await compare(good,failure.replace(" tap "," tap main ")),false);
  for (const invalid of ["[]","bad",plan(selector+"#brand",""),plan(selector+"#brand,body"),plan("a#brand"),
    plan("header a[href='/next']#brand"),plan(selector+" >> nth=0"),plan(selector+"#brand:hover")]) {
    assert.equal(await compare(invalid),false);
  }
  assert.equal(await compare(good,"strict mode violation: button"),false);
  assert.equal(await compare(good,"failed "+selector),false);
  assert.equal(await compare(good,failure,undefined,tree("b").replace("kernbox.sql","other.sql")),false);
  assert.equal(await compare(good,failure,undefined,tree("b").replaceAll("100644","120000")),false);
  assert.equal(await compare(good,failure,undefined,tree("b").split("\n")[1]),false);
});

test("A repair keeps owner decisions and relevant source pages, with explicit test protection",()=>{
  const prompt=migrationPrompt("a.astro\nRoute /film\nFilm content\n\nb.astro\nRoute /catalog\nCatalog content\n\nLayout.astro\nFooter",
    [{question:"What?",answer:"Keep this decision"}],[],true);
  assert.doesNotMatch(prompt,/without added min-heights/);
  const focused=repairBrief(prompt,failure,["/film","/catalog"],true);
  assert.match(focused,/Keep this decision/);
  assert.match(focused,/#unique-id/);
  assert.match(focused,/Film content/);
  assert.match(focused,/Footer/);
  assert.doesNotMatch(focused,/Catalog content/);
  const all=repairBrief(prompt,failure+" and 390px /catalog",["/film","/catalog"],false);
  assert.match(all,/Catalog content/);
  assert.match(all,/All tests are frozen/);
});

test("Extra repair attempts require a deliberate project limit change",()=>{
  const db=new EventsDb(":memory:");
  try {
    const q=new Quality(db);
    assert.equal(q.preferences().repairLimit,2);
    q.save({...q.preferences(),repairLimit:5});
    assert.equal(q.preferences().repairLimit,5);
    assert.throws(()=>q.save({...q.preferences(),repairLimit:6}));
    q.save({...q.preferences(),repairLimit:0});
    assert.equal(q.preferences().repairLimit,0);
  } finally {db.close();}
});

test("Timed imports must finish missing checks before freezing test definitions",()=>{
  const scope=[{path:"/"},{path:"/form",trapTiming:true}];
  const load=(file:string)=>{throw Object.assign(Error(file),{code:"ENOENT"});};
  assert.deepEqual(missingImportChecks([{path:"/"}],load),[]);
  assert.equal(missingImportChecks(scope,load).length,3);
  assert.throws(()=>missingImportChecks(scope,()=>{throw Error("Unsafe workspace file.");}),/Unsafe/);
  const read=(plans:unknown)=>(file:string)=>file==="ui-checks.json"?JSON.stringify(plans):"check";
  const fill={fill:"#name",value:"Test"},click={click:"#send"},success={visible:"#thanks"};
  for (const steps of [[],[fill,click],[click,fill,success]]) {
    assert.match(missingImportChecks(scope,read([{path:"/"},{path:"/form",steps}])).join(" "),/click submit/);
  }
  const submit={path:"/form/",steps:[fill,click,success]};
  assert.match(missingImportChecks(scope,read([submit])).join(" "),/missing paths/);
  assert.deepEqual(missingImportChecks(scope,read([{path:"/"},submit])),[]);
});

test("Check new Lua tests before locking them, without running their code or quoting it", async()=>{
  const safe = "local contact=require('lib.contact')\nassert(contact.valid({}))";
  for (const code of ['package.path="sensitive"', 'package.preload["lapis"]=function() end','local = sensitive']) {
    const issues=await preflightImportChecks([],()=>code,true);
    assert.equal(issues.length,1,code);
    assert.match(issues[0],/tests\/kernbox.lua failed validation/);
    assert.doesNotMatch(issues[0],/sensitive|lib\.contact/);
  }
  assert.deepEqual(await preflightImportChecks([],()=>safe,true),[]);
  await assert.rejects(preflightImportChecks([],()=>{throw Error("Unsafe workspace file.");},true),/Unsafe workspace file/);
});
