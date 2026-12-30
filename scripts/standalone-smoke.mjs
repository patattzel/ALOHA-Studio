// Run as aloha-studio *only* on a disposable installation. Never print credentials.
import {closeSync,constants,fstatSync,openSync,readFileSync,readSync,statSync} from "node:fs";
import assert from "node:assert/strict";
const base = "http://127.0.0.1:" + (process.env.PORT || 3000);
const file = "/var/lib/aloha-studio/studio/admin-bootstrap-password.txt";
const password = readFileSync(file,"utf8").trim();
assert.equal(statSync(file).mode & 0o777,0o600);
assert.ok(password.length >= 16);
const login = (user,secret,origin=base)=>fetch(base+"/auth/dev-login",{
  method:"POST",headers:{origin,"content-type":"application/json"},
  body:JSON.stringify({username:user,password:secret})
});
const health=await (await fetch(base+"/health")).json();
assert.ok(health.ok && health.openrestyPreview && health.openrestyLive && health.launcher);
assert.equal((await fetch(base+"/api/bootstrap")).status,401);
assert.equal((await login("admin","")).status,403);
assert.equal((await login("other",password)).status,403);
assert.equal((await login("admin",password,"https://invalid.example")).status,403);
const session = await login("admin",password);
assert.equal(session.status,200);
const headers={cookie:session.headers.get("set-cookie").split(";")[0]};
const app=await (await fetch(base+"/api/bootstrap",{headers})).json();
assert.equal(app.standalone,true);
assert.equal(app.user.role,"admin");
assert.equal(app.config.studioOriginUrl,base);
assert.equal(app.config.liveOriginUrl,base);
assert.equal((await fetch(base+"/_studio/")).status,200);
// The log may contain signed URLs, request headers or application data.
// Report only known failure classes and allowlisted Lua module locations.
function diagnostic(worker) {
  let fd;
  try {
    fd=openSync(`/run/aloha/nginx-${worker}/logs/error.log`,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
    const stat=fstatSync(fd);
    if (!stat.isFile() || stat.nlink!==1 || stat.uid!==process.getuid()) return "unavailable";
    const tail=Buffer.alloc(16384);
    const length=readSync(fd,tail,0,tail.length,Math.max(0,stat.size-tail.length));
    const log=tail.toString("utf8",0,length);
    const classes=[
      ["resty-core",/failed to load the 'resty\.core'/],
      ["missing-module",/module '[^'\n]+' not found/],
      ["sandbox",/Blocked in ALOHA Safe Mode/],
      ["permissions",/permission denied/i],
      ["nil-value",/a nil value/],
      ["runtime",/runtime error/],
      ["worker-exit",/exited on signal/]
    ].filter(([,pattern])=>pattern.test(log)).map(([name])=>name);
    const locations=log.match(/\b(?:loadkit|etlua|url|functions|application|config|auth|app|init|db|util)\.lua:\d{1,6}\b/g)||[];
    return [...classes,...new Set(locations.slice(-6))].join(",")||"no-known-error";
  } catch {
    return "unavailable";
  } finally {
    if (fd!==undefined) closeSync(fd);
  }
}
async function checkPage(worker,url) {
  let status="request-failed";
  try {
    const signal=AbortSignal.timeout(15000);
    for (let hop=0;hop<5;hop++) {
      if (new URL(url).origin!==base) { status="wrong-origin"; break; }
      const response=await fetch(url,{headers,signal,redirect:"manual"});
      status=response.status;
      await response.body?.cancel();
      if (response.ok) return;
      const location=response.headers.get("location");
      if (!location || ![301,302,303,307,308].includes(status)) break;
      url=new URL(location,url).href;
    }
  } catch { /* Never include the URL or original error. */ }
  throw new Error(`${worker} smoke failed (${status}), nginx: ${diagnostic(worker)}`);
}
await checkPage("preview",app.previewUrl);
await checkPage("live",base+"/");
console.log("PASS: login, owner, origin, preview, live, guest launcher and Studio");
