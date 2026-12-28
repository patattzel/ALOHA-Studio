import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { standaloneOrigin } from "../src/server/standalone.js";
import { StudioAuth } from "../src/server/security/studio-auth.js";
import { createDefaultLauncherOptions } from "../src/server/launcher-daemon.js";

const env = {ALOHA_STANDALONE:"1"};
test("standalone uses one explicit public URL and refuses dev or mixed configuration",()=>{
  assert.equal(standaloneOrigin({},3000),undefined);
  assert.equal(standaloneOrigin(env,4321),"http://127.0.0.1:4321");
  assert.equal(standaloneOrigin({...env,ALOHA_STUDIO_ORIGIN:"https://studio.example/"},3000),"https://studio.example");
  for(const url of ["https://a:b@host","http://studio.example","file:///","https://host/path","https://host?x=1","https://host/#x"]) {
    assert.throws(()=>standaloneOrigin({...env, ALOHA_STUDIO_ORIGIN:url},3000));
  }
  for(const key of ["ALOHA_DEV_AUTH","ALOHA_DISABLE_SETPRIV","CLOUDRON_APP_ORIGIN","ALOHA_DEV_PASSWORD","CLOUDRON_OIDC_ISSUER","LIVE_DOMAIN"]) {
    assert.throws(()=>standaloneOrigin({...env,[key]:"1"},3000));
  }
});

test("local owner identity is fixed and a proxy cannot downgrade secure cookies", async()=>{
  const password=randomUUID();
  const make=(devPassword?:string)=>new StudioAuth({env,devAuth:true,devUsername:"admin",
    sessionSecret:randomUUID(),devPassword,studioOrigin:"https://studio.example"});
  const auth=make(password);
  for(const credentials of [{},{username:"admin"},{username:"admin",password:"wrong"},{username:"other",password}]) {
    await assert.rejects(auth.loginWithDevAuth(credentials));
  }
  await assert.rejects(make().loginWithDevAuth({username:"admin"}));
  const login=await auth.loginWithDevAuth({username:"admin",password});
  assert.equal(login.user.username,"admin");
  const isHttps=auth.detectHttps({headers:{"x-forwarded-proto":"http"}});
  assert.equal(isHttps,true);
  assert.match(auth.buildSessionCookieHeader(login.sessionToken,{isHttps}),/; Secure/);
});

test("native sandbox uses installed system IDs rather than fixed Cloudron groups",()=>{
  const opts=createDefaultLauncherOptions({ALOHA_APP_UID:"9010", ALOHA_APP_GID:"9010", ALOHA_CLOUDRON_GID:"9011", ALOHA_AGENT_UID:"9012", ALOHA_AGENT_GID:"9012", ALOHA_TEST_UID:"901",ALOHA_TEST_GID:"902",ALOHA_GUIDANCE_GID:"903"});
  assert.deepEqual([opts.testUid,opts.testGid,opts.guidanceGid],[901,902,903]);
});
