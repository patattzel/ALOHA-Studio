import assert from "node:assert/strict";
import {chmodSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import test from "node:test";
import {TimeMachine} from "../src/server/versioning/time-machine.js";

test("Studio replaces a read-only agent file without mutating linked files and rolls back a rejected edit", async t => {
  const root = mkdtempSync(join(tmpdir(),"studio-agent-edit-"));
  t.after(() => rmSync(root,{recursive:true, force:true}));
  const file = join(root,"ui-checks.json");
  const original = join(root,"original");
  writeFileSync(file, "[]");
  linkSync(file,original);
  chmodSync(file,0o440);
  let prepared = 0;
  const tm = new TimeMachine({appRepoDir:root,snapshotsDir:root,prepareWorkspace:async()=>{prepared++;}} as never);
  const edit = (content:string,relPath="ui-checks.json") => tm.writeRepoFileChecked({relPath,content,safeMode:true,publishMode:"safe"});
  let reject = false;
  t.mock.method(tm,"createCheckpoint",async () => {
    assert.ok(prepared);
    assert.equal(readFileSync(file,"utf8"),reject ? "invalid" : "[{}]");
    if(reject)throw Error("Invalid test plan");
    return {};
  });
  await edit("[{}]");
  assert.equal(readFileSync(original,"utf8"),"[]");
  assert.equal(statSync(file).mode & 0o777,0o660);
  reject=true;
  chmodSync(file,0o440);
  await assert.rejects(edit("invalid"),/Invalid test plan/);
  assert.equal(readFileSync(file,"utf8"),"[{}]");
  assert.equal(readdirSync(root).length,2);
  symlinkSync(original,join(root,"sym"));
  await assert.rejects(edit("invalid","sym"),/Symbolic link rejected/);
});
