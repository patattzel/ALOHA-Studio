import assert from "node:assert/strict";
import { get } from "node:http";

// Simulate the two Cloudron reverse proxies without following redirects or
// contacting a real identity provider. Only use synthetic hosts and loopback.
const studio = "studio.example.invalid";
const live = "site.example.invalid";
function check(port, host, path, expected, headers = {}) {
  return new Promise((resolve, reject) => {
    get({
      hostname: "127.0.0.1", port, path,
      headers: { host, "x-forwarded-proto": "https", ...headers },
      signal: AbortSignal.timeout(6000)
    }, res => {
      let body = "";
      res.setEncoding("utf8").on("data", chunk => { body += chunk; }).on("error", reject);
      res.on("end", () => {
        if (res.statusCode !== expected) {
          reject(Error(`${host}:${port}${path} expected ${expected}, got ${res.statusCode}`));
          return;
        }
        resolve({ headers: res.headers, body });
      });
    }).on("error", reject);
  });
}

function hostCookie(headers, name) {
  const cookie = headers["set-cookie"]?.find(value => value.startsWith(name + "="));
  assert.ok(cookie, `Missing ${name}`);
  const [pair, ...attributes] = cookie.split("; ");
  for (const flag of ["Secure", "Path=/", "HttpOnly"]) {
    assert.ok(attributes.includes(flag), `${name} missing ${flag}`);
  }
  assert.ok(!attributes.some(value => /^domain=/i.test(value)), `${name} must be host-only`);
  return pair;
}

const home = await check(4300, studio, "/", 302);
assert.equal(home.headers.location, "/_studio/");
const editor = await check(4300, studio, "/_studio/", 200, {
  "sec-fetch-mode": "navigate", "sec-fetch-dest": "document"
});
const proof = editor.body.match(/<meta name="aloha-tab" content="([a-f0-9]{64})"/)?.[1];
assert.ok(proof, "Missing Studio tab proof");
const bundle = editor.body.match(/<script [^>]*src="(\/_studio\/assets\/[^"]+\.js)"/)?.[1];
assert.ok(bundle, "Missing Studio JavaScript bundle");
const script = await check(4300, studio, bundle, 200, {origin: "https://" + studio});
assert.match(script.headers["content-type"], /javascript/);
const cookie = hostCookie(editor.headers, "__Host-aloha_tab");
await check(4300, studio, "/api/bootstrap", 403, {cookie});
const tab = {cookie, "x-aloha-tab": proof, "sec-fetch-site": "same-origin"};
const bootstrap = await check(4300, studio, "/api/bootstrap", 401, tab);
const loginOptions = JSON.parse(bootstrap.body);
assert.equal(loginOptions.oidcEnabled, true);
assert.equal(loginOptions.devLoginEnabled, false);
await check(4300, studio, "/api/bootstrap", 403, {...tab, origin: "https://" + live});

const login = await check(4300, studio, "/auth/login", 302);
hostCookie(login.headers, "__Host-aloha_oidc_state");
const target = new URL(login.headers.location);
assert.equal(target.origin + target.pathname, "https://identity.example.invalid/authorize");
assert.equal(target.searchParams.get("redirect_uri"), "https://" + studio + "/auth/callback");

const site = await check(4301, live, "/", 200);
assert.ok(site.body.includes("<title>Coming soon"));
assert.ok(!site.body.includes("aloha-tab"));
await check(4301, live, "/_studio/", 404);
await check(4301, studio, "/", 421);
await check(4300, live, "/", 421);
console.log("Verified separate Cloudron Studio and Live hosts, tab checks and OIDC redirect.");
