import test from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { checkInGuest, guestAvailable, openGuest, runGuest, sourceFiles } from "../src/server/runtime/guest.js";
import { CheckFailure, Kernbox } from "../src/server/runtime/kernbox.js";
import { runDirectLlmAgent } from "../src/server/agents/direct-llm-adapter.js";

function completion() {
  let resolve!: (code:number) => void;
  const promise = new Promise<number>(r => { resolve = r; });
  return {resolve,promise};
}
const runtime = { skip: !guestAvailable() && !process.env.CI };
function fixture(t: import("node:test").TestContext) {
  const root = mkdtempSync(join(tmpdir(), "studio-guest-"));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  writeFileSync(join(root,"app.lua"), "return 42");
  for (const name of ["data","uploads",".git","private","logs","node_modules"]) {
    mkdirSync(join(root,name));
    writeFileSync(join(root,name,"test.lua"), "excluded");
  }
  for (const name of ["secrets.lua","credentials.js",".env","test.db","auth.json"]) writeFileSync(join(root,name),"excluded");
  symlinkSync("data",join(root,"linked"));
  symlinkSync(".env",join(root,"leak.lua"));
  linkSync(join(root,"test.db"),join(root,"another.lua"));
  return root;
}

test("source copy skips links, private paths and oversized drafts", t => {
  const root = fixture(t);
  assert.deepEqual(sourceFiles(root).map(([path])=>path),["app.lua"]);
  writeFileSync(join(root,"huge.lua"),Buffer.alloc(4194304));
  assert.throws(()=>sourceFiles(root), /limit exceeded/);
});

test("real offline guest runs tools without host paths, network, environment or persistence", runtime, async t => {
  const root = fixture(t);
  const res = await checkInGuest(root, `set -e
test ! -e /app/data && test ! -e /run/aloha || exit 9
test -z "$ALOHA_AGENT_SOCKET$CLOUDRON$NODE_OPTIONS"
test "$(wc -l < /proc/net/route)" -eq 1
test "$(ls -A)" = app.lua
uname -m
luajit -e 'print(require("app"))'
sqlite3 :memory: "SELECT 55"
echo temporary > app.lua
exit 7`);
  assert.deepEqual(res, {exitCode:7, stdout:"aarch64\n42\n55\n",stderr:""});
  assert.equal(readFileSync(join(root,"app.lua"),"utf8"),"return 42");
  assert.equal((await checkInGuest(root,"cat app.lua")).stdout,"return 42");
});

test("guest job budgets bound output, concurrency, duration and release the slot", runtime, async () => {
  const timed = runGuest({kind:"check",files:[],script:"sleep 20"},750);
  await assert.rejects(runGuest({kind:"check",files:[],script:"true"}), /already|running/);
  await assert.rejects(timed,/timed out/);
  await assert.rejects(runGuest({kind:"check",files:[],script:"yes x"}), /64 KiB/);
  assert.equal((await runGuest({kind:"check",files:[],script:"true"})).exitCode,0);
});

test("interactive guest accepts PTY input, rejects double opens and frees its slot after idle", runtime, async t => {
  const spec = {cwd:fixture(t),command:"ignored",args:[],env:{HOST_SECRET:"ignored"},cols:80,rows:20};
  let output = "";
  const done = completion();
  const handlers = {onData:(s:string)=>output+=s, onExit:done.resolve};
  const handle = await openGuest(spec,handlers,3000);
  t.after(()=>handle.close());
  await assert.rejects(openGuest(spec,handlers),/already running/);
  handle.resize(85,23);
  handle.write("uname -m; test -z \"$HOST_SECRET\" && luajit -v\r");
  assert.equal(await done.promise,0);
  assert.match(output,/aarch64[\s\S]+LuaJIT 2\.[\s\S]+Temporary files discarded/);
  const second = completion();
  const next = await openGuest(spec,{...handlers,onExit:second.resolve});
  next.close();
  await second.promise;
});

test("offline release checks exercise SQL and Lua on disposable data and never bypass required remote checks", runtime, async t => {
  const root = fixture(t);
  const db = join(root,"fresh.db");
  writeFileSync(db,"");
  const k = new Kernbox({},"vendor/kernbox-runtime.tar.gz",true,root);
  await assert.rejects(k.runLocal(root,db), /Invalid or oversized/);
  rmSync(join(root,"another.lua"));
  rmSync(join(root,"secrets.lua"));
  for (const name of ["private", "node_modules"]) rmSync(join(root,name), {recursive:true});
  mkdirSync(join(root,"tests"));
  const sql = join(root,"tests/kernbox.sql"), lua = join(root,"tests/kernbox.lua");
  writeFileSync(sql,"CREATE TABLE transient (id INTEGER);");
  writeFileSync(lua,'assert(require("app") == 42)');
  assert.match(await k.runLocal(root,db), /passed/);
  assert.equal(readFileSync(db).length,0);
  writeFileSync(lua,'error("fixture failure")');
  await assert.rejects(k.runLocal(root,db), (e: Error)=>e instanceof CheckFailure && /fixture failure/.test(e.message));
  writeFileSync(sql,"SELECT * FROM missing;");
  await assert.rejects(k.runLocal(root,db), /missing/);
  await assert.rejects(new Kernbox({ALOHA_KERNBOX_REQUIRED:"1"},"",true,root).runLocal(root,db), /required/);
});

test("API agent gets one metered offline probe, bounded edits and conflict protection", runtime, async t => {
  const root = fixture(t);
  let reserved = 0;
  let reply: object = {inspect:"luajit -e 'print(require(\"app\"))'; echo discarded > app.lua"};
  let change = false;
  const requests:string[] = [];
  const proxy = createServer(async (req,res) => {
    let body = "";
    for await (const part of req) body += part;
    requests.push(body);
    if (change) writeFileSync(join(root,"app.lua"),"newer");
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]}));
    reply = {files:[{path:"app.lua",content:"return 52"}]};
  });
  await new Promise<void>(resolve=>proxy.listen(0,"127.0.0.1",resolve));
  t.after(()=>{ proxy.close(); });
  const run = () => runDirectLlmAgent({model:"test",provider:"openai",prompt:"Check the value",
    proxyBaseUrl:"http://127.0.0.1:"+(proxy.address() as import("node:net").AddressInfo).port,
    appRepoDir:root,runToken:"mock",reserveInspectionReply:()=>reserved++});
  await run();
  assert.equal(reserved,1);
  assert.equal(requests.length,2);
  assert.match(requests[1],/stdout.*42/);
  assert.doesNotMatch(requests.join(""),/excluded/);
  const read = () => readFileSync(join(root,"app.lua"),"utf8");
  assert.equal(read(),"return 52");
  for (const path of ["../outside.lua","linked/foo.lua","data/a.lua",".git/config","leak.lua","another.lua","views/.env"]) {
    reply = {files:[{path:"app.lua",content:"partial"},{path,content:"bad"}]};
    await assert.rejects(run(),/Invalid|Unsafe/);
    assert.equal(read(),"return 52");
  }
  change = true;
  await assert.rejects(run(),/Draft changed/);
  assert.equal(read(),"newer");
});

import { prepareReview, applyReview } from "../src/server/runtime/guest-review.js";
import { activeGuestLogin, guestAgent, guestAgents, guestLoginUrl } from "../src/shared/guest-agents.js";
import { existsSync } from "node:fs";

test("provider selection is explicit and sign-in links are checked per session", () => {
  assert.deepEqual(Object.keys(guestAgents).sort(),["agy","claude","codex","gemini","opencode"]);
  for (const key of Object.keys(guestAgents)) assert.equal(guestAgent("guest-"+key),key);
  for (const key of ["agy","guest-shell","guest-__proto__","guest-constructor"]) assert.equal(guestAgent(key),undefined);
  assert.equal(guestLoginUrl("codex","https://auth.openai.com/device"),"https://auth.openai.com/device");
  for (const url of ["http://accounts.google.com/login","https://accounts.google.com.example.com/oauth",
    "https://evil@accounts.google.com/login","https://auth.openai.com/device"]) assert.equal(guestLoginUrl("agy",url),null);
});

const record = (file:string, content:string) => Buffer.from("./"+file+"\0"+Buffer.byteLength(content)+"\0"+content);
test("review applies only the frozen approved changes, preserves concurrent edits and blocks Turbo", async t => {
  const dir = fixture(t), base = new Map(sourceFiles(dir));
  const input = Buffer.concat([record("static/test.css","body{}"),record("app.lua","return 123")]);
  const proposal = await prepareReview(base,input);
  assert.equal(proposal.files[1].before,"return 42");
  assert.throws(()=>applyReview(dir,base,proposal,{publishMode:"turbo"}),/Hold/);
  assert.equal(existsSync(join(dir,"static/test.css")),false);
  assert.equal(applyReview(dir,base,proposal,{publishMode:"safe"}),2);
  assert.equal((await prepareReview(base,input)).files.length,0);
  const second = await prepareReview(base,Buffer.concat([record("b.css","b{}"),record("app.lua","return 1")]));
  writeFileSync(join(dir,"app.lua"),"return 999");
  assert.throws(()=>applyReview(dir,base,second,{publishMode:"safe"}),/changed/);
  assert.equal(existsSync(join(dir,"b.css")),false);
  assert.equal(readFileSync(join(dir,"app.lua"),"utf8"),"return 999");
  for (const file of ["../a.js","data/a.js","AGENTS.md",".git/a.lua","secrets.js","foo//a.css","bad\na.css"]) {
    await assert.rejects(prepareReview(base,record(file,"test")));
  }
  await assert.rejects(prepareReview(base,Buffer.concat([record("a.css","a"),record("a.css","a")])));
  await assert.rejects(prepareReview(base,record("a.lua",'os.execute("date")')));
  await assert.rejects(prepareReview(base,record("a.js","\0")));
  const unsafe = await prepareReview(base,record("linked/x.js","test"));
  assert.throws(()=>applyReview(dir,base,unsafe,{publishMode:"safe"}),/Unsafe/);
});

test("Debian session keeps a separate home, limits egress and returns only regular source files", runtime, async t => {
  const dir = fixture(t), cache = join(dir,".cache");
  const bin = join(cache,"agy-"+guestAgents.agy.version);
  mkdirSync(bin,{recursive:true});
  writeFileSync(join(bin,"agy"),"#!/bin/sh\necho sample-cli\n",{mode:0o755});
  const spec = {cwd:dir,command:"ignored",args:[],env:{HOST_SECRET:"ignored"},cols:90,rows:25};
  let output = "";
  const done = completion();
  const term = await openGuest(spec,{onData:s=>output+=s,onExit:done.resolve},60000,{name:"agy",cache});
  t.after(()=>term.close());
  term.write("id -u; agy; luajit -v; sqlite3 --version; test -z \"$HOST_SECRET\" && test ! -e /app/data && ! touch /opt/cli/a && ! getent hosts example.org && ! curl --max-time 3 -s https://127.0.0.1 && echo 'p{}' >new.css && ln -s /etc/passwd link.js && echo IN'DEPENDENT'\r");
  for (let n=0;n<200&&!output.includes("INDEPENDENT");n++) await new Promise(resolve=>setTimeout(resolve,100));
  assert.match(output,/1000[\s\S]*sample-cli[\s\S]*LuaJIT[\s\S]*INDEPENDENT/);
  const proposal = await prepareReview(term.baseline!,await term.review!());
  assert.deepEqual(proposal.files,[{path:"new.css",content:"p{}\n",before:null}]);
  assert(!existsSync(join(dir,"new.css")));
  term.close();
  await done.promise;
});

import { approvedDestination } from "../scripts/guest-network.mjs";

test("agent egress binds provider name, synthetic address and TLS port before public DNS lookup", async () => {
  const name = "oauth2.googleapis.com", host = "198.18.0.1";
  const targets = new Map([[name,host]]);
  const tls = {transport:"tcp",protocol:"tls",name,host,port:443};
  let calls = 0;
  const upstream = {lookup:async () => { calls++; return ["127.0.0.1","10.0.0.1","169.254.169.254","::1"]; }};
  for (const change of [{name:"example.org"},{host:"198.18.0.2"},{host:"8.8.8.8"},{transport:"udp"},{port:80},{protocol:"http"}]) {
    assert.equal(await approvedDestination(targets,{...tls,...change},upstream),false);
  }
  assert.equal(calls,0);
  assert.equal(await approvedDestination(targets,tls,upstream),false);
  assert.deepEqual(await approvedDestination(targets,tls,{lookup:async()=>["1.1.1.1"]}),{host:"1.1.1.1"});
});

test("guest sign-in follows the current complete authorization URL and clears on return to bash", () => {
  const probe = "isolated /work $ curl https://oauth2.googleapis.com/\n404\nisolated /work $ agy login --no-browser\n";
  const google = "https://accounts.google.com/o/oauth2/auth?client_id=example&response_type=code&state=demo";
  assert.equal(activeGuestLogin("agy",probe),null);
  assert.equal(activeGuestLogin("agy",probe+google),null);
  const waiting = probe+google+"\nPaste the authorization code";
  assert.equal(activeGuestLogin("agy",waiting),google);
  assert.equal(activeGuestLogin("agy",waiting+"\nisolated /work $ "),null);
  assert.equal(activeGuestLogin("agy",waiting+"\n"+google+"2\n"),google+"2");
  assert.equal(activeGuestLogin("codex",waiting),null);
  assert.equal(activeGuestLogin("codex","https://auth.openai.com/codex/device\n"),"https://auth.openai.com/codex/device");
  assert.equal(activeGuestLogin("claude","https://claude.ai/oauth/authorize?client_id=test\n"),"https://claude.ai/oauth/authorize?client_id=test");
  assert.equal(activeGuestLogin("opencode","https://api.openai.com/login\n"),null);
  assert.equal(activeGuestLogin("gemini","https://accounts.google.com/o/oauth2/v2/auth?client_id=x&response_type=code\n"),
    "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&response_type=code");
});

test("binary review rejects truncated, oversized, ambiguous and non-UTF8 frames", async () => {
  const base = new Map<string,Buffer>();
  const ok = Buffer.concat([record("a.css","/* Grüezi */\n"),record("b.js","")]);
  const result = await prepareReview(base,ok);
  assert.deepEqual(result.files.map(f=>f.content),["/* Grüezi */\n",""]);
  for (const bad of [ok.subarray(0,-1),record("a.css","x").subarray(0,-1),
    Buffer.from("./a.js\0-1\0"),Buffer.from("./a.js\0"+"01\0x"),
    Buffer.concat([Buffer.from("./a.js\0"+"1\0"),Buffer.from([255])]),
    Buffer.alloc(5*1024*1024+1),Buffer.concat(Array.from({length:513},(_,i)=>record(i+".js",""))),
    Buffer.concat([record("a.css","a".repeat(2097152)),record("b.css","b")])]) {
    await assert.rejects(prepareReview(base,bad));
  }
});

test("agy-quick uses one bounded prompt, validates replies and only changes selected guest lines",runtime,async t=>{
  const dir=fixture(t), cache=join(dir,".cache"), bin=join(cache,"agy-"+guestAgents.agy.version);
  mkdirSync(bin,{recursive:true});
  writeFileSync(join(dir,"demo.css"),"before{}\np{}\nafter{}");
  writeFileSync(join(bin,"agy"),`#!/bin/bash
set -eu
[[ $1 == --no-server && $2 == --effort && $3 == low && $4 == --disable-slash-commands && $7 == -p ]]
[[ $PWD == /tmp/agy-quick.* && $8 != *before* && $8 != *after* && $8 == *'p{}'* ]]
echo called >>/tmp/calls
case "$8" in
 *FAIL*) exit 2;;
 *MALFORMED*) echo 'touch /tmp/bad'; exit 0;;
 *STALE*) echo 'other{}' >/work/demo.css;;
 *BIG*) head -c 17000 /dev/zero; exit 0;;
 *EMPTY*) echo -e '<aloha-edit>\n\n</aloha-edit>'; exit 0;;
esac
printf '\n<aloha-edit>\n  p{color:red}\n</aloha-edit>\n\n'
`,{mode:0o755});
  const spec={cwd:dir,command:"ignored",args:[],env:{},cols:120,rows:30};
  let output="";
  const done=completion();
  const term=await openGuest(spec,{onData:s=>output+=s,onExit:done.resolve},60000,{name:"agy",cache});
  t.after(()=>term.close());
  const checks = [
    "set -e",
    "grep -E '^SwapTotal: +65[0-9]+ kB' /proc/meminfo",
    "ln -s demo.css link.css",
    'for name in link.css ../demo.css /work/demo.css; do agy-quick "$name" 2:2 TEST && exit 3; done',
    'for span in 3:2 0:1 2:4 1:121; do agy-quick demo.css "$span" TEST && exit 4; done',
    "test ! -f /tmp/calls",
    'for task in FAIL MALFORMED BIG EMPTY; do agy-quick demo.css 2:2 "$task" && exit 5; done',
    "test ! -e /tmp/bad",
    "agy-quick demo.css 2:2 COLOR",
    'test "$(wc -l </tmp/calls)" = 5',
    "echo VER'IFIED'"
  ];
  term.write("(" + checks.join("; ") + ")\r");
  async function wait(word:string){
    for(let i=0;i<160&&!output.includes(word);i++)await new Promise(r=>setTimeout(r,100));
    assert.ok(output.includes(word),output.slice(-950));
  }
  await wait("VERIFIED");
  assert.match(output,/224 MiB/);
  const result=await prepareReview(term.baseline!,await term.review!());
  assert.deepEqual(result.files.map(f=>[f.path,f.content]),[["demo.css","before{}\n  p{color:red}\nafter{}"]]);
  term.write("sed -i '2cp{}' demo.css; agy-quick demo.css 2:2 STALE || grep -qx 'other{}' demo.css && echo CHE'CKED'\r");
  await wait("CHECKED");
  assert.match(output,/Source changed/);
  assert.equal(readFileSync(join(dir,"demo.css"),"utf8"),"before{}\np{}\nafter{}");
  term.close();
  await done.promise;
});

test("agy-auto leaves scope to the agent, escalates only on an explicit signal and never executes returned instructions",runtime,async t=>{
  const dir = fixture(t), cache=join(dir,".cache"), bin=join(cache,"agy-"+guestAgents.agy.version);
  mkdirSync(bin,{recursive:true});
  writeFileSync(join(dir,"card.css"),".card{}\n");
  writeFileSync(join(bin,"agy"),`#!/bin/bash
set -eu
if [[ $PWD == /work ]]; then
  [[ ! -t 0 && $# == 6 && "$1 $2 $3 $4 $5" == '--no-server --mode accept-edits --disable-slash-commands -p' ]]
  echo "full $6" >>/tmp/model
  exit
fi
[[ $2 == --effort && $8 == *"Decide whether"* && $8 == *".card"* ]]
echo focused >>/tmp/model
case "$8" in
  *DELEGATE*) echo '<aloha-full/>';;
  *BROKEN*) echo '<aloha-full/> bogus';;
  *) printf '%s\\n' '<aloha-edit>' '.card{color:red}' '</aloha-edit>';;
esac
`,{mode:0o755});
  const done=completion();
  let output="";
  const term=await openGuest({cwd:dir,command:"",args:[],env:{},cols:110,rows:35},{
    onData:s=>output+=s,onExit:done.resolve},60000,{name:"agy",cache});
  t.after(()=>term.close());
  const checks=[
    "set -e",
    "agy-auto 'Style .card'",
    "grep -q red card.css",
    "agy-auto 'DELEGATE card.css'",
    "grep -qx 'full DELEGATE card.css' /tmp/model",
    "agy-auto 'BROKEN card.css' && exit 1",
    "agy-auto 'Investigate all routes'",
    "grep -qx 'full Investigate all routes' /tmp/model",
    "test $(wc -l </tmp/model) = 5",
    "echo ROUT'ED'"
  ];
  term.write("("+checks.join("; ")+")\r");
  for(let i=0;i<160&&!output.includes("ROUTED");i++)await new Promise(r=>setTimeout(r,100));
  assert.ok(output.includes("ROUTED"),output.slice(-650));
  assert.match(output,/agent requested more context/);
  assert.equal(readFileSync(join(dir,"card.css"),"utf8"),".card{}\n");
  term.close();
  await done.promise;
});

test("agy-auto isolates a CSS rule family from a distant shared touch rule, preserving all other bytes",runtime,async t=>{
  const dir=fixture(t),cache=join(dir,".cache"),bin=join(cache,"agy-"+guestAgents.agy.version);
  const css=join(dir,"static/css");
  mkdirSync(bin,{recursive:true});
  mkdirSync(css,{recursive:true});
  const original=".toggle {\n  color: gray;\n}\n.toggle:hover {\n  color: teal;\n}\n";
  const focus=".toggle:focus-visible { color: teal; }\n";
  const shared=".lang, .toggle { min-width: 44px; }";
  const before="/* pad */\n".repeat(637);
  const gap=".unrelated { visibility: visible; }\n".repeat(1335);
  const after=gap+shared+"\n.toggle-icon { color: blue; }";
  writeFileSync(join(css,"components.css"),before+original+after);
  writeFileSync(join(css,"theme.css"),".toggle-icon { color: blue; }");
  writeFileSync(join(css,"ambiguous.css"),before+".badge {}\n"+gap+".badge { color: red; }\n");
  writeFileSync(join(css,"size.css"),before+".huge { color: red; }\n.other, .huge { /*"+"x".repeat(8200)+"*/ }\n");
  writeFileSync(join(bin,"agy"),`#!/bin/bash
set -eu
if [[ $PWD == /work ]]; then
  [[ ! -t 0 && $# == 6 && "$1 $2 $3 $4 $5" == '--no-server --mode accept-edits --disable-slash-commands -p' ]]
  echo "full $6" >>/tmp/model
  exit
fi
[[ $2 == --effort && $8 == *'Read-only'* && $8 == *'${shared}'* ]]
[[ $8 != *".unrelated"* && $8 != *toggle-icon* && $8 != *'pad'* ]]
[[ \${8##*Selected lines:} == $'\\n${original.trimEnd()}' ]]
echo focused >>/tmp/model
if [[ $8 == *REPEAT* ]]; then
  echo '<aloha-edit>'
  echo '${shared}'
  echo '</aloha-edit>'
  exit
fi
printf '%s\\n' '<aloha-edit>' '${original}${focus.trimEnd()}' '</aloha-edit>'
`,{mode:0o755});
  const done=completion();
  let output="";
  const term=await openGuest({cwd:dir,command:"",args:[],env:{},cols:130,rows:35},{
    onData:s=>output+=s,onExit:done.resolve},60000,{name:"agy",cache});
  t.after(()=>term.close());
  const checks=[
    "set -e",
    "agy-auto 'REPEAT .toggle' && exit 9",
    "agy-auto 'In static/css/components.css give .toggle a focus-visible rule using hover colours.'",
    "grep -qx focused /tmp/model",
    "agy-auto 'Style .badge'",
    "agy-auto 'Style .huge'",
    "grep -qx 'full Style .badge' /tmp/model",
    "grep -qx 'full Style .huge' /tmp/model",
    "test $(wc -l </tmp/model) = 4",
    "echo CSS'CHECKED'"
  ];
  term.write("("+checks.join("; ")+")\r");
  for(let i=0;i<120&&!output.includes("CSSCHECKED");i++)await new Promise(r=>setTimeout(r,100));
  assert.ok(output.includes("CSSCHECKED"),output.slice(-800));
  assert.match(output,/components\.css \(638:643\)/);
  assert.match(output,/Reply repeats shared CSS/);
  assert.match(output,/ambiguous CSS/);
  assert.match(output,/8 KiB/);
  const result=await prepareReview(term.baseline!,await term.review!());
  assert.deepEqual(result.files.map(f=>[f.path,f.content]),[["static/css/components.css",before+original+focus+after]]);
  assert.equal(readFileSync(join(css,"components.css"),"utf8"),before+original+after);
  term.close();
  await done.promise;
});

for (const agent of ["codex","claude","gemini","opencode"] as const) {
  test(agent+" auto and quick stay in the selected guest, validate replies and explain without model calls",runtime,async t=>{
    const dir=fixture(t),cache=join(dir,".cache"),bin=join(cache,agent+"-"+guestAgents[agent].version);
    mkdirSync(bin,{recursive:true});
    writeFileSync(join(dir,"card.css"),".card{}\n");
    // Match the argument vector of each pinned client, including Gemini's Node shim.
    writeFileSync(join(bin,agent==="gemini"?"node":agent),`#!/bin/bash
set -eu
agent=${agent}
if [[ $agent == gemini ]]; then [[ $1 == */bundle/gemini.js ]]; shift; fi
if [[ $PWD == /work ]]; then
  case "$agent" in
    gemini) [[ $# == 5 && "$1 $2 $3 $4" == '--approval-mode auto_edit --output-format text' && $5 == --prompt=* ]]; task=\${5#*=} ;;
    opencode) [[ $# == 6 && "$1 $2 $3 $4 $5" == 'run --pure --format default --' ]]; task=$6 ;;
    codex) [[ $# == 7 && "$1 $2 $3 $4 $5 $6" == 'exec --ephemeral --skip-git-repo-check --sandbox workspace-write --' ]]; task=$7 ;;
    claude) [[ $# == 10 && "$1 $2 $3 $4 $5 $6 $7 $8 $9" == '--print --no-session-persistence --permission-mode acceptEdits --permission-prompts none --output-format text --' ]]; task=\${10} ;;
  esac
  [[ ! -t 0 ]]
  if [[ $task == BLOCKED ]]; then exit 19; fi
  echo "full $task" >>/tmp/calls
  exit
fi
[[ $PWD == /tmp/$agent-quick.* ]]
case "$agent" in
  codex) [[ "$1 $2 $3 $4 $5 $6 $8" == 'exec --ephemeral --skip-git-repo-check --sandbox read-only --output-last-message --' ]]
         echo 'untrusted progress'
         exec >"$7" ;;
  claude) [[ "$1 $2 $3 $5 $6 $7" == '--print --no-session-persistence --tools --output-format text --' && -z "$4" ]] ;;
  gemini) [[ "$1 $2 $3 $4 $5" == '--approval-mode plan --output-format text --prompt' ]] ;;
  opencode) [[ "$1 $2 $3 $4 $5" == 'run --pure --format default --' && $OPENCODE_PERMISSION == *deny* ]] ;;
esac
prompt=\${!#}
[[ $prompt == *'.card'* ]]
echo focused >>/tmp/calls
case "$prompt" in
 *BROKEN*) echo 'touch /tmp/bad' ;;
 *MISSING*) exit 1 ;;
 *ESCALATE*) echo '<aloha-full/>' ;;
 *) printf '%s\\n' '<aloha-edit>' '.card{color:red}' '</aloha-edit>' ;;
esac
`,{mode:0o755});
    const done=completion();
    let output="";
    const term=await openGuest({cwd:dir,command:"",args:[],env:{},cols:120,rows:32},{
      onData:s=>output+=s,onExit:done.resolve},60000,{name:agent,cache});
    t.after(()=>term.close());
    const checks=[
      "set -e",
      agent+"-auto --explain 'Style .card'",
      agent+"-auto --explain 'Inspect the app'",
      "test ! -e /tmp/calls && ! command -v agy-auto",
      agent+"-quick card.css 1:1 BROKEN && exit 1",
      agent+"-auto 'MISSING card.css' && exit 2",
      "test ! -e /tmp/bad && grep -qx '.card{}' card.css",
      agent+"-auto 'Style .card'",
      "grep -q red card.css",
      agent+"-auto 'ESCALATE card.css'",
      agent+"-auto 'Inspect all routes'",
      "grep -qx 'full ESCALATE card.css' /tmp/calls",
      "grep -qx 'full Inspect all routes' /tmp/calls",
      agent+"-auto BLOCKED && exit 3 || test $? = 19",
      "test $(wc -l </tmp/calls) = 6",
      "echo GUEST'PASS'"
    ];
    term.write("("+checks.join("; ")+")\r");
    for(let i=0;i<200&&!output.includes("GUESTPASS");i++)await new Promise(r=>setTimeout(r,100));
    assert.ok(output.includes("GUESTPASS"),output.slice(-900));
    assert.ok(output.includes("Run "+agent+"-auto"));
    assert.ok(output.includes("exit 19"));
    assert.match(output,/agent requested more context/);
    const review=await prepareReview(term.baseline!,await term.review!());
    assert.deepEqual(review.files.map(f=>[f.path,f.content]),[["card.css",".card{color:red}\n"]]);
    assert.equal(readFileSync(join(dir,"card.css"),"utf8"),".card{}\n");
    term.close();
    await done.promise;
  });
}
