// Run as aloha-studio *only* on a disposable installation. Never print credentials.
import {readFileSync,statSync} from "node:fs";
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
assert.ok((await fetch(app.previewUrl,{headers})).ok);
assert.ok((await fetch(base+"/",{headers})).ok);
console.log("PASS: login, owner, origin, preview, live, guest launcher and Studio");
