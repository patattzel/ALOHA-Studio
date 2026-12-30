import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cloudronOrigins } from "../src/server/cloudron-origins.js";
import { createAlohaPlatform } from "../src/server/index.js";

const env = {
  CLOUDRON_APP_ORIGIN: "https://studio.example.org",
  CLOUDRON_OIDC_ISSUER: "https://my.example.org",
  LIVE_DOMAIN: "www.example.org"
};

test("Cloudron reserves its primary listener for Studio and OIDC", () => {
  const manifest = JSON.parse(readFileSync("CloudronManifest.json","utf8"));
  assert.equal(manifest.httpPort, 3000);
  assert.equal(manifest.httpPorts.LIVE_DOMAIN.containerPort, 3001);
  assert.equal(manifest.addons.oidc.loginRedirectUri, "/auth/callback");
  assert.deepEqual(cloudronOrigins({...env,LIVE_DOMAIN:"WWW.Example.org"}), {
    studioOriginUrl:env.CLOUDRON_APP_ORIGIN,liveOriginUrl:"https://www.example.org"
  });
});

test("Cloudron refuses a missing, shared or invalid Live domain before starting services", async () => {
  for (const LIVE_DOMAIN of [undefined,"","studio.example.org","STUDIO.example.org","studio.example.org.",
    "studio.example.org:443","www.example.org/path","https://www.example.org","www.example.org?x","a@b.invalid"]) {
    await assert.rejects(createAlohaPlatform({env:{...env,LIVE_DOMAIN}}), /LIVE_DOMAIN/);
  }
  for (const CLOUDRON_APP_ORIGIN of [undefined,"http://studio.example.org","https://studio.example.org/path",
    "https://a@b.invalid","https://www.example.org:8443"]) {
    assert.throws(()=>cloudronOrigins({...env,CLOUDRON_APP_ORIGIN}), /CLOUDRON_APP_ORIGIN|LIVE_DOMAIN/);
  }
  await assert.rejects(createAlohaPlatform({env}), /OIDC client/);
  await assert.rejects(createAlohaPlatform({env,devAuth:true}), /OIDC/);
});
