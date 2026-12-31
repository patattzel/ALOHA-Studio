#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, openSync, readFileSync } from "node:fs";
import http from "node:http";
import { firefox } from "playwright-core";

// No public listener, Studio session or provider credentials in the page.
const origin = "https://preview.invalid";
const args = process.argv.slice(2);
const socketPath = args[0]?.startsWith("/") ? args.shift() : process.env.ALOHA_PREVIEW_SOCKET || "/run/aloha/sockets/preview.sock";
const [mode, target] = args;
const visual = mode === "--review";
const expected = process.env.ALOHA_IMPORT_CHECKS === undefined ? [] : JSON.parse(process.env.ALOHA_IMPORT_CHECKS);
if (!Array.isArray(expected) || expected.length > 16) throw Error("Invalid migration comparison plan");
const focused = mode === "--quick" || mode === "--flow";
if (args.length > (focused ? 2 : 1) || (mode && !visual && !focused)) {
  throw Error("Usage: aloha-ui [--quick /path | --flow NUMBER]");
}
const writable = /\/(?:checks\/test|sockets\/preview)\.sock$/.test(socketPath);
const manual = mode !== "--quick" && existsSync("ui-checks.json");
const plans = manual ? JSON.parse(readFileSync("ui-checks.json", "utf8")) : [{ path: target ?? "/" }];
if (!Array.isArray(plans) || !plans.length || plans.length > 10) throw Error("Expected 1–10 UI checks");
if (mode === "--flow") {
  if (!manual || !/^[1-9]\d*$/.test(target) || !plans[Number(target)-1]) throw Error("Select a saved ui-checks.json journey by number, starting at 1");
  plans.splice(0, plans.length, plans[Number(target)-1]);
}
if (focused && (typeof plans[0].path !== "string" || !/^\/(?![\/\\])/.test(plans[0].path))) throw Error("Expected local path");

async function serve(route, localRedirect) {
  const request = route.request();
  const url = new URL(request.url());
  const methods = writable ? ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] : ["GET", "HEAD"];
  if (url.origin !== origin || !methods.includes(request.method())) return route.abort();
  const body = request.postDataBuffer();
  if (body && body.length > 2 * 1024 * 1024) throw Error("Test request too large");
  const headers = await request.allHeaders();
  const response = await new Promise((resolve, reject) => {
    const req = http.request({
      socketPath, method: request.method(), path: url.pathname + url.search,
      headers: {
        host: url.host, "x-aloha-external-proto": "https", "x-aloha-client-ip": "127.0.0.1",
        ...Object.fromEntries(Object.entries(headers).filter(([key]) =>
          ["accept", "cookie", "content-type", "origin", "x-csrf-token"].includes(key) || key.startsWith("hx-"))),
        ...(body ? { "content-length": body.length } : {})
      },
      signal: AbortSignal.timeout(5000)
    }, resolve);
    req.on("error", reject);
    req.end(body);
  });
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response) {
    if ((bytes += chunk.length) > 8 * 1024 * 1024) throw Error("UI check response too large");
    chunks.push(chunk);
  }
  const outgoing = {};
  for (const [key, value] of Object.entries(response.headers)) {
    if (value && !["transfer-encoding", "connection", "content-length"].includes(key)) {
      outgoing[key] = Array.isArray(value) ? value.join("\n") : value;
    }
  }
  // Playwright intercepts only the first URL in a native redirect chain.
  // A new same-origin navigation goes through the socket guard again.
  if (response.statusCode >= 300 && response.statusCode < 400 && outgoing.location) {
    const target = new URL(outgoing.location, url);
    if (target.origin === "http://preview.invalid") target.protocol = "https:";
    if (target.origin !== origin || !request.isNavigationRequest() ||
        ([307,308].includes(response.statusCode) && request.method() !== "GET")) return route.abort();
    const headers = { "content-type": "text/html", "cache-control":"no-store" };
    if (outgoing["set-cookie"]) headers["set-cookie"] = outgoing["set-cookie"];
    if (localRedirect) {
      localRedirect(target.href);
      return route.fulfill({ status:200, headers, body:"<!doctype html>" });
    }
    return route.fulfill({ status:200, headers,
      body:"<!doctype html><script>location.replace(" + JSON.stringify(target.href).replaceAll("<","\\u003c") + ")</script>" });
  }
  await route.fulfill({ status: response.statusCode, headers: outgoing, body: Buffer.concat(chunks) });
}

// Serialized into the page by Playwright. Inspect the actual rendered controls,
// including clipped controls inside a container with no document overflow.
function measureLayout(imagesOff = false) {
  const errors = new Set();
  const small = [];
  const root = document.documentElement;
  // Keep a landmark and the last two elements. Use sibling positions (1-based),
  // never page text, attributes, custom tag names or CSS from the app.
  const tags = new Set("a article aside button div fieldset figure footer form h1 h2 h3 header img input label li main nav ol p section select span summary svg table tbody td textarea th tr ul video".split(" "));
  const positions = new WeakMap();
  const part = el => {
    const parent = el.parentElement;
    const tag = tags.has(el.localName) ? el.localName : "element";
    if (!parent || parent.children.length === 1) return tag;
    if (!positions.has(el)) Array.from(parent.children).forEach((child,i) => positions.set(child, i+1));
    return tag + "[" + positions.get(el) + "]";
  };
  const label = el => {
    const parent = el.parentElement;
    const region = parent?.closest("header,nav,main,aside,form,footer");
    return (region && region !== parent ? part(region) + "…" : "") +
      (parent && parent !== document.body ? part(parent) + ">" : "") + part(el);
  };
  const sizeOf = box => Math.round(box.width) + "×" + Math.round(box.height);
  const overhang = (r, box, vertical = false) => (vertical ? ["top","bottom"] : ["left","right"])
    .map((edge,i) => [edge, Math.ceil((r[edge]-box[edge]) * (i ? 1 : -1))])
    .filter(([,px]) => px > 0).map(([edge,px]) => edge + " +" + px + "px").join(" ");
  if (root.scrollWidth > innerWidth + (imagesOff ? 0 : 1)) {
    // A scrollable table can extend beyond the viewport without widening the page.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let widest = innerWidth, culprit = "";
    for (let i=0, el; i<2000 && (el=walker.nextNode()); i++) {
      const box = el.getBoundingClientRect();
      if (box.right <= widest || box.right > root.scrollWidth + 1 || !box.height) continue;
      let parent = el.parentElement;
      while (parent && parent !== document.body && getComputedStyle(parent).overflowX === "visible") parent = parent.parentElement;
      if (parent !== document.body) continue;
      widest = box.right;
      culprit = " near " + label(el) + " (" + sizeOf(box) + ")";
    }
    errors.add("Horizontal overflow " + root.scrollWidth + "px (+" + (root.scrollWidth-innerWidth) + "px)" + culprit);
  }
  if (imagesOff) return [...errors][0];
  const controls = document.querySelectorAll(
    'a[href],button,select,textarea,input:not([type=hidden]),[role=button],summary,[contenteditable=true]'
  );
  if (controls.length > 1500) errors.add("Too many controls to inspect safely on one page");
  for (const el of [...controls].slice(0, 1500)) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
        el.closest("[inert],[aria-hidden=true]") || el.disabled || getComputedStyle(el).pointerEvents === "none") continue;
    const name = label(el);
    const inline = el.matches("a") && el.closest("p,blockquote") && !el.closest("nav");
    let container = el.parentElement;
    let scrollable = false;
    while (container && container !== document.body) {
      const style = getComputedStyle(container);
      const box = container.getBoundingClientRect();
      if (["auto", "scroll"].includes(style.overflowX) && container.scrollWidth > container.clientWidth) scrollable = true;
      if (!scrollable && ["hidden", "clip"].includes(style.overflowX) && (r.right > box.right + 2 || r.left < box.left - 2))
        errors.add(name + " clipped horizontally by " + label(container) + " " + overhang(r, box));
      if (["hidden", "clip"].includes(style.overflowY) && (r.top < box.top - 2 || r.bottom > box.bottom + 2))
        errors.add(name + " clipped vertically by " + label(container) + " " + overhang(r, box, true));
      container = container.parentElement;
    }
    if (!scrollable && (r.left < -2 || r.right > innerWidth + 2))
      errors.add(name + " outside viewport " + overhang(r, {left:0, right:innerWidth}));
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    if (!inline && !scrollable && x >= 0 && x < innerWidth && y >= 0 && y < innerHeight) {
      const top = document.elementFromPoint(x, y);
      if (top && !el.contains(top) && !top.contains(el) && !Array.from(el.labels ?? []).some(label => label.contains(top))) {
        let blocker = top;
        while (blocker && !["fixed","sticky"].includes(getComputedStyle(blocker).position)) blocker = blocker.parentElement;
        errors.add(name + " covered by " + (blocker ? getComputedStyle(blocker).position + " " + label(blocker) : label(top)) +
          " at " + Math.round(x) + "," + Math.round(y));
      }
    }
    if (innerWidth <= 768 && !inline) {
      // Include the associated label in the tappable area of a checkbox/radio.
      const associated = el.matches('input[type="checkbox"],input[type="radio"]') && el.labels?.[0];
      const target = associated ? associated.getBoundingClientRect() : r;
      const size = Math.min(target.width, target.height);
      const detail = name + (associated ? " via " + label(associated) : "") + " " + sizeOf(target);
      if (size < 44) small.push(detail);
      // WCAG 2.5.8 permits small, well-spaced targets. Reject very small or crowded controls.
      if (size < 18 || (size < 24 && [...controls].some(other => {
        if (other === el || !other.checkVisibility()) return false;
        const b = other.getBoundingClientRect();
        return b.width && b.height && Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom)) < 12;
      }))) errors.add("Touch target too small: " + detail + (size < 18 ? "" : " crowded") + " (aim 44×44)");
    }
  }
  const textRects = [];
  for (const el of document.querySelectorAll("h1,h2,h3,p,button,nav a,label")) {
    const style = getComputedStyle(el);
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
        el.closest("[inert],[aria-hidden=true]") || !el.clientWidth) continue;
    // Screen-reader labels deliberately occupy a clipped pixel. A class name
    // alone must never exempt a visible label from the overflow checks.
    if (el.matches("label") && style.position === "absolute" && el.clientWidth <= 1 &&
        el.clientHeight <= 1 && style.overflow === "hidden" &&
        style.clip === "rect(0px, 0px, 0px, 0px)") continue;
    // Compare text runs, not entire cards that intentionally contain other elements.
    if (el.matches("h1,h2,h3,p") && textRects.length < 250 && el.textContent.trim()) {
      const range = document.createRange();
      range.selectNodeContents(el);
      for (const box of range.getClientRects()) {
        if (textRects.length >= 250) break;
        if (box.width < 8 || box.height < 8) continue;
        for (const other of textRects) {
          if (other.el === el || el.contains(other.el) || other.el.contains(el)) continue;
          const width = Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left);
          const height = Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top);
          if (width > 8 && height > Math.min(box.height, other.box.height) * 0.45)
            errors.add(label(el) + " text overlaps " + label(other.el) + " " + sizeOf({width, height}));
        }
        textRects.push({ box, el });
      }
    }
    if (style.textOverflow === "ellipsis" || (style.webkitLineClamp && style.webkitLineClamp !== "none")) continue;
    if ((["hidden", "clip"].includes(style.overflowX) && el.scrollWidth > el.clientWidth + 2) ||
        (["hidden", "clip"].includes(style.overflowY) && el.scrollHeight > el.clientHeight + 2))
      errors.add(label(el) + " text clipped " + el.scrollWidth + "×" + el.scrollHeight + " in " + el.clientWidth + "×" + el.clientHeight);
  }
  return { errors: [...errors].slice(0, 8), small: small.slice(0, 4) };
}

// Fail early on phone/desktop regressions. Preserve fixture order for saved
// multi-step plans and the canonical screenshot order for vision providers.
const widths = focused ? [390, 1366] : visual && !manual
  ? [320, 1366, 390, 375, 430, 768] : [320, 375, 390, 430, 768, 1366];
const captures = [];

const pages = [];

const fixtures = width => ({
  width: String(width), email: "rider-" + width + "@example.invalid",
  name: "Sam Rivera " + width, member: "member@example.invalid", admin: "admin@example.invalid",
  password: "Sample-Only-07!"
});
// Run in the test sandbox after the homepage has installed the app's schema.
// Leave registration journeys in control of the first account unless they request fixtures.
const rehearsal = process.env.ALOHA_REHEARSAL_POSTGRES;
if (rehearsal && !/^postgresql:\/\/rehearsal:[0-9a-f]{48}@127\.0\.0\.1:\d{5}\/(?:rehearsal|journey_[0-9a-f]{24})$/.test(rehearsal))
  throw Error("Expected disposable PostgreSQL credentials");
async function seedMembers() {
  if (!visual || !socketPath.endsWith("/checks/test.sock") ||
      (!rehearsal && !existsSync("../scratch/test.db")) || !existsSync("app.lua")) return false;
  if (manual && !/{{(member|admin)}}/.test(JSON.stringify(plans))) return false;
  if (!manual && !/auth\.mount_routes\s*\(/.test(readFileSync("app.lua", "utf8"))) return false;
  const { randomBytes, scryptSync } = await import("node:crypto");
  const seed = role => {
    const salt = randomBytes(16);
    const hash = scryptSync(fixtures(390).password, salt, 64).toString("hex");
    const encoded = ["scrypt",16384,8,1,salt.toString("hex"),hash].join("$");
    return [fixtures(390)[role], "Demo " + role, role, encoded, new Date().toISOString()];
  };
  const insert = "INSERT INTO _aloha_users (email,display_name,role,password_hash,email_verified,created_at) VALUES ";
  if (rehearsal) {
    const { Client } = await import("pg");
    const db = new Client({ connectionString: rehearsal, connectionTimeoutMillis: 3000, statement_timeout: 5000 });
    try {
      await db.connect();
      if (!(await db.query("SELECT to_regclass('public._aloha_users') AS users")).rows[0].users) return false;
      for (const role of ["member","admin"]) await db.query(insert+"($1,$2,$3,$4,1,$5)", seed(role));
      return true;
    } finally { await db.end(); }
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync("../scratch/test.db");
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='_aloha_users'").get()) return false;
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2000");
    for (const role of ["member","admin"]) db.prepare(insert+"(?,?,?,?,1,?)").run(...seed(role));
    return true;
  } finally { db.close(); }
}
const members = await seedMembers();
// The lock belongs to the shared open file description and expires with
// this process, including on cancellation. Agent and test UIDs both use it.
const lock = "/run/aloha/browser.lock";
if (existsSync(lock)) {
  const fd = openSync(lock, "r");
  const held = spawnSync("/usr/bin/flock", ["-w", "60", "3"], { stdio:["ignore","ignore","inherit",fd], timeout:62000 });
  if (held.status !== 0) throw Error("Another browser check is still running. Retry shortly.");
}
const browser = await firefox.launch({
  env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: "/tmp" },
  firefoxUserPrefs: {
    "media.peerconnection.enabled": false,
    "dom.ipc.processPrelaunch.enabled": false,
    "dom.ipc.processCount": 1
  }
});
if (!focused && !plans.some(p => p.path === "/")) plans.unshift({ path: "/" });

async function capture(page, width) {
  if (!visual || captures.some(s => s.width === width)) return;
  for (const quality of [55, 28, 12]) {
    const image = await page.screenshot({ type: "jpeg", quality, animations: "disabled" });
    if (image.length <= 67000) {
      const data = image.toString("base64");
      captures.push({width, data});
      return;
    }
  }
  throw Error("Screenshot too large for visual review");
}

// A separate clean page keeps app code away from the comparison data.
// Decode only after the last candidate context closes to avoid overlapping tabs.
async function sampleScreenshots() {
  if (!captures.length) return;
  const sampler = await browser.newPage();
  try {
    for (const image of captures) {
      image.pixels = await sampler.evaluate(async jpeg => {
        const buffer = Uint8Array.from(atob(jpeg), c => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([buffer], { type: "image/jpeg" }));
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 32;
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bitmap, 0, 0, 32, 32);
        bitmap.close();
        return btoa(String.fromCharCode(...ctx.getImageData(0,0,32,32).data.filter((_, i) => i % 4 !== 3)));
      }, image.data);
    }
  } finally { await sampler.close(); }
}

// Only an independently reviewed timing field warrants waiting past the
// anti-spam interval. Leave navigation and unrelated journeys at four seconds.
const routePath = path => path.split(/[?#]/, 1)[0].replace(/\/$/, "") || "/";
const timedRoutes = new Set(expected.filter(c => c.trapTiming === true).map(c => routePath(c.path)));
const stepTimeout = path => timedRoutes.has(routePath(path)) ? 8000 : 4000;
function diagnosticPath(path) {
  const route = path.split(/[?#]/, 1)[0];
  return /^\/[\w./-]{0,139}$/.test(route) ? route : "(local route)";
}
const publicLink = /^(?:(?:header|main|section|article|footer|nav|aside|div|ul|li) *[> ] *){0,4}a\[href=(["'])\/(?!\/)[\w./-]{0,99}\1\]$/;

// Never forward a Playwright call log. It can include DOM fragments, selectors,
// filled values and the entire text of an overlay intercepting a tap.
class CheckIssue extends Error {}
function safeReason(error) {
  if (error instanceof CheckIssue) return error.message;
  if (error.message.includes("strict mode violation")) return "strict mode violation (multiple matches)";
  if (error.name === "TimeoutError") {
    const reason = error.message.includes("intercepts pointer events") ? " (covered by another element)"
      : error.message.includes("element is not enabled") ? " (disabled)"
      : error.message.includes("element is not visible") ? " (hidden)" : "";
    return "Timeout " + (/Timeout (\d+ms) exceeded/.exec(error.message)?.[1] ?? "") + " exceeded" + reason;
  }
  if (/invalid selector|while parsing .*selector/i.test(error.message)) return "invalid selector";
  return "Browser action failed";
}

// Explicit journeys can bypass the mobile menu entirely. Rehearse only the
// reviewed route, in a fresh session, with no requests allowed during taps.
async function rehearseMenu(path) {
  const context = await browser.newContext({
    viewport:{width:375,height:800}, hasTouch:true, reducedMotion:"reduce",
    serviceWorkers:"block", acceptDownloads:false
  });
  let failure = "load the mobile navigation";
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(2200);
    let loading = true;
    await context.routeWebSocket("**/*", ws => ws.close());
    await context.route("**/*", route => {
      const req = route.request();
      const asset = ["script","stylesheet","image","font"].includes(req.resourceType());
      const document = req.resourceType() === "document" && req.url() === origin + path;
      return loading && req.method() === "GET" && (document || asset) && req.frame() === page.mainFrame()
        ? serve(route).catch(() => route.abort()) : route.abort();
    });
    const response = await page.goto(origin + path, {timeout:5500});
    loading = false;
    if (!response?.ok()) throw Error();
    // Keep the exact element handle. Never turn an app-provided ID into a
    // selector, follow a destination, or activate a submit or unrelated button.
    const toggle = (await page.evaluateHandle(() => [...document.querySelectorAll(
      'header button[aria-controls][aria-expanded="false"],nav button[aria-controls][aria-expanded="false"]'
    )].find(button => {
      if (button.form || button.disabled || button.closest("form,a,[inert],[aria-hidden=true]") ||
          !button.checkVisibility({opacityProperty:true, visibilityProperty:true})) return false;
      const panel = document.getElementById(button.getAttribute("aria-controls"));
      return panel && !panel.contains(button) && panel.querySelector("a[href]") &&
        (panel.matches('nav,[role=navigation]') || panel.querySelector('nav,[role=navigation]') ||
          /menu|menü|navigation|nav/i.test([button.id,button.getAttribute("aria-label"),panel.id].join(" ")));
    }))).asElement();
    const id = await toggle?.getAttribute("aria-controls");
    for (const open of toggle ? [true,false] : [true]) {
      if (toggle) {
        failure = open ? "make the menu toggle tappable" : "keep the menu toggle tappable to close it";
        await toggle.tap();
        failure = open
          ? "opening must show the controlled links and set aria-expanded=true. Remove conflicting static hidden classes when using x-show"
          : "closing must hide the controlled links and reset aria-expanded=false";
      } else failure = "show navigation links directly or provide a working menu toggle with aria-controls and aria-expanded";
      await page.waitForFunction(({toggle, id, open}) => {
        if (toggle && toggle.getAttribute("aria-expanded") !== String(open)) return false;
        const links = toggle ? document.getElementById(id)?.querySelectorAll("a[href]") ?? []
          : document.querySelectorAll('nav a[href],header a[href],[role=navigation] a[href]');
        const visible = [...links].some(link => {
          // A brand link back to this page does not replace missing navigation.
          if (!toggle && link.origin === location.origin &&
              link.pathname.replace(/\/$/,"") === location.pathname.replace(/\/$/,"") &&
              link.search === location.search && !link.hash) return false;
          const box = link.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 &&
            (!open || !link.closest("[inert],[aria-hidden=true]")) &&
            link.checkVisibility({opacityProperty:true, visibilityProperty:true});
        });
        return visible === open;
      }, {toggle,id,open});
    }
    console.log(toggle ? "PASS 375px mobile menu open and close" : "PASS 375px direct navigation", path);
  } catch {
    return "375px mobile menu: " + failure;
  } finally { await context.close(); }
}

// This check submits two synthetic values only to the disposable test app.
// Never navigate to a URL supplied by the model outside the guarded socket,
// run page scripts, take screenshots or print the code or browser diagnostics.
async function rehearseGate({code, path}) {
  if (!socketPath.endsWith("/checks/test.sock") || !/^[1-9]\d{3}$/.test(code) ||
      !/^\/[\w-]+(?:\/[\w-]+)*\/$/.test(path)) throw new CheckIssue("Invalid private gate check");
  const context = await browser.newContext({ javaScriptEnabled:false, serviceWorkers:"block", acceptDownloads:false });
  let failure = "protect the imported subpage before login";
  try {
    let redirect, allowPost = false;
    await context.route("**/*", route => {
      const req = route.request();
      if (req.resourceType() !== "document" || req.frame() !== req.frame().page().mainFrame() ||
          !(req.method() === "GET" || (allowPost && req.method() === "POST"))) return route.abort();
      allowPost = false;
      return serve(route, url => {redirect = url;}).catch(() => route.abort());
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    const navigate = async (url) => {
      for (let hop=0; hop<4; hop++) {
        redirect = undefined;
        const response = await page.goto(url, { waitUntil:"domcontentloaded" });
        if (!redirect) return response.status();
        url = redirect;
      }
      throw Error();
    };
    const locked = () => page.evaluate(() => [...document.forms].some(f =>
      f.querySelector('input[inputmode="numeric"],input[type="password"]') &&
      !f.querySelector('textarea,input[type="email"]')));
    const denied = async () => {
      const status = await navigate(origin + path);
      if (![401,403].includes(status) && (status !== 200 || !await locked())) throw Error();
      if (await page.locator("video, form textarea").count()) throw Error();
    };
    await denied();
    for (const correct of [false,true]) {
      failure = correct ? "accept the approved test code and retain access on reload" :
        "reject the incorrect test code and keep protected navigation locked";
      if (await navigate(origin + "/") !== 200 || !await locked()) throw Error();
      const value = correct ? code : (code[0] === "1" ? "2" : "1") + code.slice(1);
      allowPost = true;
      const [submitted] = await Promise.all([
        page.waitForNavigation({ waitUntil:"domcontentloaded", timeout:stepTimeout("/") }),
        page.evaluate(value => {
          const fields = [...document.querySelectorAll('form input[inputmode="numeric"],form input[type="password"]')];
          const form = fields[0]?.form;
          if (!form || form.method !== "post" || new URL(form.action).origin !== location.origin ||
              ![1,4].includes(fields.length) || fields.some(el=>el.form!==form)) throw Error();
          fields.forEach((el,i)=>{ el.value = fields.length===1 ? value : value[i]; });
          form.requestSubmit(form.querySelector('button:not([type]),button[type="submit"],input[type="submit"]') ?? undefined);
        },value)
      ]);
      if (allowPost || !submitted || !(correct ? submitted.ok() : [200,401,403,422].includes(submitted.status()))) throw Error();
      if (redirect) await navigate(redirect);
      if (await navigate(origin + "/") !== 200 || (await locked()) === correct) throw Error();
      if (!correct) await denied();
    }
    failure = "link and serve the protected subpage after login";
    const linked = await page.evaluate(path => [...document.links].some(a =>
      a.origin === location.origin && a.pathname.replace(/\/?$/, "/") === path),path);
    if (!linked || await navigate(origin + path) !== 200 || await locked() ||
        new URL(page.url()).pathname.replace(/\/?$/, "/") !== path || !(await page.locator("body").innerText()).trim())
      throw Error();
    console.log("PASS Private gate rehearsal");
  } catch {
    throw new CheckIssue("Migration comparison failed. " + failure);
  } finally { await context.close(); }
}

async function audit(width, plan, discover) {
  if (typeof plan.path !== "string" || !/^\/(?![\/\\])/.test(plan.path)) throw Error("Expected local path");
  const context = await browser.newContext({
    viewport: { width, height: width === 320 ? 640 : 844 }, hasTouch: width <= 768,
    reducedMotion: "reduce", serviceWorkers: "block", acceptDownloads: false
  });
  const failures = new Set();
  const warnings = new Set();
  const metrics = {width, path:diagnosticPath(plan.path).slice(0,120), ms:0, bytes:0, warnings:[], controls:0, steps:0, fields:0};
  pages.push(metrics);
  let page, socketFailure, action, link;
  const atRoute = message => {
    const url = new URL(page.url());
    const current = diagnosticPath(url.pathname);
    return url.origin === origin && current !== diagnosticPath(plan.path) ? "on " + current + " " + message : message;
  };
  const perform = async (kind, run) => {
    action = "step " + (++metrics.steps) + " " + kind;
    await run();
    action = undefined;
  };
  try {
    await context.routeWebSocket("**/*", ws => ws.close());
    await context.route("**/*", route => serve(route).catch(error => {
      if (["ECONNREFUSED", "ENOENT", "EACCES"].includes(error.code)) {
        socketFailure = socketPath.endsWith("/sockets/preview.sock")
          ? "Preview unavailable. Choose Reload preview in Studio, then retry."
          : "Test worker unavailable.";
      }
      return route.abort().catch(() => {});
    }));
    page = await context.newPage();
    page.setDefaultTimeout(4000);
    page.on("pageerror", err => failures.add(["TypeError","ReferenceError","SyntaxError","RangeError"].includes(err.name) ? err.name : "Page script error"));
    page.on("requestfailed", req => failures.add("Failed " + req.resourceType()));
    let denialRequest;
    page.on("response", res => {
      if (res.status() === 401 && res.request() === denialRequest) return;
      if (res.status() >= 400) failures.add(res.status() + " " + res.request().resourceType());
    });
    const start = Date.now();
    const response = await page.goto(origin + plan.path);
    await page.waitForLoadState("load");
    metrics.ms = Date.now() - start;
    if (metrics.ms > 2000) warnings.add("Load above 2 seconds");
    const steps = plan.steps ?? [];
    if (!Array.isArray(steps) || steps.length > 30) throw new CheckIssue("Expected up to 30 steps");
    page.setDefaultTimeout(stepTimeout(plan.path));
    // A leading visibility assertion marks readiness for apps that fetch their initial data.
    // Desktop and mobile navigation can coexist in the DOM. Find a visible
    // match before choosing the first element, including during hydration.
    const expectVisible = locator => locator.filter({ visible: true }).first().waitFor({ state: "visible" });
    const ready = steps[0]?.visible && !steps[0].click && !steps[0].fill && !steps[0].select;
    if (ready) {
      await perform("visible", () => expectVisible(page.locator(steps[0].visible)));
    }
    const audit = await page.evaluate(() => {
      const issues = [];
      if (!document.title.trim()) issues.push("Missing page title");
      if (!document.querySelector('meta[name="robots" i][content*="noindex" i]')) {
        const title=document.title.trim();
        if (/^(home|untitled|startseite|my aloha app)$/i.test(title)) issues.push("Use a descriptive page title");
        if (document.querySelectorAll("h1").length!==1) issues.push("Review the main heading");
        const description=document.querySelector('meta[name="description" i]')?.content;
        if (description!==undefined && (!description.trim() || description.length>190)) issues.push("Review the page description");
        if (document.querySelectorAll('meta[name="description" i]').length>1 ||
            document.querySelectorAll('link[rel="canonical" i]').length>1 ||
            document.querySelectorAll('meta[property="og:title" i]').length>1) issues.push("Review duplicate page metadata");
        const visible=[...document.querySelectorAll("main h2,main h3,main p,main small")].filter(e=>e.checkVisibility());
        if(visible.filter(e=>/^\s*(?:0\d|section \d+)(?:\s|$)/i.test(e.innerText)).length>=3)
          issues.push("Review repeated section numbers");
        if(visible.filter(e=>/[·•]|;\s/.test(e.innerText)).length>=3)
          issues.push("Simplify repeated punctuation in page copy");
        if([...document.querySelectorAll("main section,main div")].some(group=>{
          const items=[...group.children];
          return items.length>=3 && getComputedStyle(group).display==="grid" &&
            items.every(item=>item.matches("article,.card,[class$='-card']") && item.querySelector("h2,h3") &&
              !item.querySelector("a,button,input,form"));
        }))issues.push("Consider a simpler layout for repeated cards without actions");
      }
      if (!document.documentElement.lang) issues.push("Missing document language");
      if (document.querySelector("img:not([alt])")) issues.push("Image without alt text");
      const controls = [...document.querySelectorAll("a[href],button,input:not([type=hidden]),select,textarea,[role=button]")].filter(el=>el.checkVisibility());
      if (controls.some(el=>!(el.textContent.trim() || el.labels?.length || el.getAttribute("aria-label") ||
          el.getAttribute("aria-labelledby") || el.title || el.querySelector("img[alt]") || el.matches("input[type=submit]"))))
        issues.push("Check control names or labels");
      return {issues, controls:controls.length, bytes:performance.getEntriesByType("resource")
        .concat(performance.getEntriesByType("navigation")).reduce((total,r)=>total+r.decodedBodySize,0)};
    });
    metrics.bytes = audit.bytes;
    metrics.controls = audit.controls;
    if (audit.bytes > 2*1024*1024) warnings.add("Page exceeds 2 MiB");
    audit.issues.forEach(issue=>warnings.add(issue));
    if (!response?.ok()) throw new CheckIssue("Page did not load");
    const inspect = async () => {
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const layout = await page.evaluate(measureLayout);
      for (const message of layout.errors) failures.add(atRoute(message));
      if (layout.small.length) warnings.add("Consider 44px targets for " + layout.small.join(", "));
      if (layout.small.length) console.log("Consider 44px targets", width, layout.small.join(", "));
    };
    await inspect();
    const click = selector => perform(width <= 768 ? "tap" : "click", async () => {
      // A bare local href is a destination check. It can occur in the menu,
      // the body and the footer. Keep all other action selectors strict.
      const localLink = /^a\[href=(["'])\/(?!\/)[\w./-]*\1\]$/.test(selector);
      link = typeof selector === "string" && selector.length <= 140 && publicLink.test(selector) ? selector : undefined;
      const matches = page.locator(selector);
      const el = localLink ? matches.filter({ visible: true }).first() : matches;
      if (width <= 768) await el.tap();
      else await el.click();
      link = undefined;
    });
    for (const step of ready ? steps.slice(1) : steps) {
      const expand = value => value.replace(/{{(width|email|password|member|admin|name)}}/g, (_,k) => fixtures(width)[k]);
      if (step.fill) await perform("fill", () => page.locator(step.fill).fill(expand(step.value)));
      else if (step.select) await perform("select", () => page.locator(step.select).selectOption({value: expand(step.value)}));
      else if (step.click) await click(step.click);
      else if (step.visible) await perform("visible", () => expectVisible(page.locator(step.visible)));
      else if (step.text) await perform("text", () => expectVisible(page.getByText(expand(step.text))));
      else throw new CheckIssue("Unknown UI step " + (metrics.steps+1));
    }
    if (plan.click) await click(plan.click);
    action = "final visible";
    await expectVisible(page.locator(plan.visible || "body"));
    action = "final text";
    if (plan.text) await expectVisible(page.getByText(plan.text));
    action = "settling";
    if (steps.length || plan.click) await page.waitForLoadState("networkidle");
    else await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    action = undefined;
    await inspect();
    if (plan.path === "/") await capture(page, width);

    // The only automatic submission uses a disposable standard login.
    // These contexts have no Studio cookies or live services.
    if (!focused && !manual && writable) {
      const fields = page.locator('form input:is(:not([type]),[type=text],[type=search],[type=email]):visible:enabled:not([readonly]),form textarea:visible:enabled:not([readonly])');
      const n = Math.min(3, await fields.count());
      for (let i = 0; i < n; i++) {
        const field = fields.nth(i);
        metrics.fields++;
        const value = (await field.getAttribute("type")) === "email" ? fixtures(width).email : fixtures(width).name;
        await field.fill(value);
        if (!await field.inputValue()) failures.add("Form field did not accept input");
      }
      if (n) await inspect();
      const menu = page.locator('header button[aria-expanded=false][aria-controls]:visible,nav button[aria-expanded=false][aria-controls]:visible').first();
      if (await menu.count() && await menu.isEnabled() && await menu.evaluate(el => !el.form)) {
        const id = await menu.getAttribute("aria-controls");
        if (width <= 768) await menu.tap();
        else await menu.click();
        await page.waitForFunction(id => document.getElementById(id)?.checkVisibility({ visibilityProperty: true }), id, { timeout: 2500 });
        await inspect();
      }
    }
    if (!manual && members && plan.path === "/login" && width === 390 &&
        await page.locator('form[action="/login"] #login-email').count()) {
      // Exercise the SDK rejection path using only the seeded disposable user.
      page.once("request", req => { denialRequest = req; });
      const denied = await page.evaluate(async email => {
        const form = document.querySelector('form[action="/login"]');
        const body = new URLSearchParams(new FormData(form));
        body.set("email", email);
        body.set("password", "invalid-test-value");
        return (await fetch("/login", { method: "POST", body, redirect: "manual" })).status;
      }, fixtures(width).member);
      if (denied !== 401) throw new CheckIssue("Expected the SDK to reject an invalid login");
      console.log("PASS invalid login rejected");
      await perform("login email", () => page.fill("#login-email", fixtures(width).member));
      await perform("login password", () => page.fill("#login-password", fixtures(width).password));
      await click('form[action="/login"] button[type="submit"]');
      action = "login redirect";
      await page.waitForURL(url => url.pathname !== "/login");
      action = undefined;
      await inspect();
    }
    if (failures.size) throw new CheckIssue("");
    console.log("PASS", width, diagnosticPath(plan.path));
    if (discover) return await page.evaluate(() => [...new Set(
      [...document.querySelectorAll('nav a[href],header a[href],[role=navigation] a[href]')]
        .map(a => new URL(a.href, location.href))
        .filter(url => url.origin === location.origin && !url.search && url.pathname !== "/" &&
          !/logout|sign.?out|delete|remove|reset|destroy|unsubscribe/i.test(url.pathname))
        .map(url => url.pathname)
    )].slice(0, 3));
    return [];
  } catch (error) {
    // A tap can fail after scrolling an initially clear control under a sticky
    // header. Keep the initial findings and inspect the failure state too.
    if (action) {
      const current = await page.evaluate(measureLayout).catch(() => null);
      for (const message of current?.errors ?? []) failures.add(atRoute(message));
    }
    if (page) await capture(page, width).catch(() => {});
    const reason = socketFailure || safeReason(error);
    const causes = [...failures];
    if (reason) causes.unshift(action ? atRoute(action + (link ? " " + link : "") + ": " + reason) : reason);
    const issue = new CheckIssue(width + "px " + diagnosticPath(plan.path) + " " + causes.join(", ").slice(0,850));
    issue.causes = causes.slice(0, 9);
    throw issue;
  } finally {
    metrics.warnings = [...warnings];
    await context.close();
  }
}
try {
  const findings = new Set();
  const failuresByCause = new Map();
  for (const width of widths) {
    const queue = [...plans];
    for (const plan of queue) {
      let links;
      try { links = await audit(width, plan, !focused && !manual && plan.path === "/"); }
      catch(error) {
        if (!expected.length || !error.causes) throw error;
        const path = diagnosticPath(plan.path);
        for (const cause of error.causes) {
          const routes = failuresByCause.get(cause) ?? new Map();
          const sizes = routes.get(path) ?? new Set();
          routes.set(path, sizes.add(width+"px"));
          failuresByCause.set(cause, routes);
        }
        continue;
      }
      if (!manual && members && width === 390 && plan.path === "/" && !links.includes("/login")) links.push("/login");
      for (const path of links) queue.push({ path });
    }
  }

  if (expected.length) {
    // This plan comes from the reviewed archive, never from generated browser tests.
    // Only read server-rendered pages over the existing local socket.
    const ctx = await browser.newContext({ javaScriptEnabled:false, serviceWorkers:"block", viewport:{width:1366,height:844} });
    try {
      await ctx.route("**/*", route => {
        const req = route.request();
        return req.method() === "GET" && ["document","stylesheet"].includes(req.resourceType()) &&
          req.frame() === req.frame().page().mainFrame() ? serve(route).catch(() => route.abort()) : route.abort();
      });
      const page = await ctx.newPage();
      const errors = [];
      for (const {rehearsal, ...check} of expected) {
        if (!/^\/(?!\/)[a-zA-Z0-9_/-]{0,139}$/.test(check.path)) throw Error("Invalid migration path");
        try {
        const response = await page.goto(origin + check.path,{timeout:5500});
        if (!response?.ok()) { errors.push(check.path + " unavailable"); continue; }
        const missing = await page.evaluate(({schemas, title, robots, trap, menu, gate, schemaShape=[], footerSpacing=[], trapLabel, trapTiming, formProtection, inheritHeading=[], player}) => {
          const failures = [];
          if (title && !document.title.trim().includes(title.trim())) failures.push("missing original page title");
          if (gate && (!document.querySelector('form input[inputmode="numeric"],form input[type="password"]') ||
            document.querySelectorAll("h1").length>1 || document.querySelector("video,form textarea")))
            failures.push("show only the server-side code gate before login");
          const blocks = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
          const types = new Set(), nodes = [];
          for (const block of blocks) {
            if (!block.textContent.trim()) { failures.push("empty JSON-LD"); continue; }
            try {
              const root = JSON.parse(block.textContent);
              for (const item of [root, ...[root].flat(), ...[root?.["@graph"] ?? []].flat()])
                { nodes.push(item); for (const type of [item?.["@type"]].flat()) types.add(type); }
            } catch { failures.push("invalid JSON-LD"); }
          }
          if (blocks.length < schemas.length) failures.push("expected " + schemas.length + " JSON-LD blocks");
          for (const schema of schemas) if (!types.has(schema)) failures.push("missing JSON-LD " + schema);
          const site = nodes.find(o=>["WebSite","Article"].includes(o?.["@type"]));
          const web = nodes.find(o=>o?.["@type"]==="WebPage");
          const subjects = schemaShape.filter(k=>k.startsWith("about=")).map(k=>k.slice(6));
          if (schemaShape.includes("headline=page title") && (!site?.headline || site.headline!==document.title))
            failures.push("JSON-LD headline must match the title");
          if (schemaShape.includes("image=URL string") && (typeof site?.image!=="string" || !/^https?:\/\//i.test(site.image)))
            failures.push("JSON-LD image must be a URL string");
          if (subjects.length && !nodes.some(n=>Array.isArray(n?.about) && subjects.every((v,i)=>n.about[i]===v)))
            failures.push("restore ordered JSON-LD about list");
          if (schemaShape.includes("WebPage.areaServed") && !web?.areaServed) failures.push("missing JSON-LD WebPage.areaServed");
          if (schemaShape.includes("makesOffer=array") && !nodes.some(n=>Array.isArray(n?.makesOffer) && n.makesOffer.length))
            failures.push("JSON-LD makesOffer must remain an array");
          const footer = document.querySelector("footer");
          for (const cls of footerSpacing) if (!footer?.classList.contains(cls))
            failures.push("restore footer spacing " + cls);
          const headings = [...document.querySelectorAll("h3")];
          for (const label of inheritHeading) {
            const h = headings.find(e=>e.textContent.trim()===label);
            if (!h || getComputedStyle(h).color!==getComputedStyle(h.parentElement).color)
              failures.push("restore inherited h3 color");
          }
          if (formProtection || trap || trapLabel || trapTiming) {
            const forms = [...document.forms].map(form=>[...form.querySelectorAll("input")].filter(input=>input.form===form));
            // Old plans used booleans and only recognized form_start.
            for (const field of formProtection ?? [{label:trapLabel, timing:trapTiming && "form_start"}]) {
              const needsTrap = formProtection ? !!field.trap : trap || trapLabel;
              const matchesTrap = input => field.trap ? input.name===field.trap :
                /^(website|honeypot|botcheck|company_url)$/.test(input.name);
              const matchesTiming = input => input.name===field.timing && input.type==="hidden" && !input.matches(":disabled");
              const candidates = forms.filter(inputs=>!needsTrap || inputs.some(matchesTrap));
              if (needsTrap && !candidates.length) {
                failures.push(field.label ? "restore original spam trap label" : "missing offscreen spam trap");
                continue;
              }
              const inputs = candidates.find(inputs=>!field.timing || inputs.some(matchesTiming));
              if (!inputs) { failures.push("restore hidden "+field.timing+" field"); continue; }
              forms.splice(forms.indexOf(inputs),1);
              if (!needsTrap) continue;
              const input = inputs.find(matchesTrap);
              if (input.value || input.matches(":disabled") || ((trap || field.trap) && input.tabIndex!==-1))
                failures.push("restore empty offscreen spam trap");
              if (field.label && ![...input.labels??[]].some(l=>l.textContent.trim()===field.label))
                failures.push("restore original spam trap label");
              if (field.timing && (inputs.findIndex(matchesTiming)<inputs.indexOf(input))!==!!field.timingFirst)
                failures.push("place original trap "+(field.timingFirst ? "after " : "before ")+field.timing);
            }
          }
          if (player) {
            const box = document.querySelector("[data-aloha-player]");
            const rect = box?.getBoundingClientRect();
            if (!box?.querySelector("button") && !box?.matches("button")) failures.push("missing data-aloha-player load button");
            if (!rect?.height || Math.abs(rect.width/rect.height-16/9)>.05) failures.push("retain 16:9 poster");
            if (document.querySelector("iframe[src^='http'],iframe[src^='//']")) failures.push("external player loaded before consent");
          }
          if (robots && !document.querySelector('meta[name="robots" i]')?.content.trim()) failures.push("missing robots metadata");
          if (menu && [...document.querySelectorAll("header button,nav button")].some(e =>
              e.getClientRects().length && /menu|menü|navigation/i.test([e.id,e.getAttribute("aria-label"),e.getAttribute("aria-controls")].join(" "))))
            failures.push("mobile menu button also visible at desktop width");
          return failures;
        },check);
        if (check.menu) {
          const problem = await rehearseMenu(check.path);
          if (problem) missing.push(problem);
        }
        if (check.scrollTable) {
          await page.setViewportSize({width:375,height:800});
          const overflow = await page.evaluate(measureLayout, true);
          if (overflow) missing.push("375px " + overflow.replace(/^Horizontal/, "horizontal") + " with images disabled. Reserve space for images.");
          const kept = await page.evaluate(()=>[...document.querySelectorAll("table")].some(t=>{
            const box=t.parentElement, cell=t.querySelector("th,td");
            return box && cell && /^(auto|scroll)$/.test(getComputedStyle(box).overflowX) &&
              getComputedStyle(t).tableLayout!=="fixed" && getComputedStyle(cell).wordBreak!=="break-all" &&
              parseFloat(getComputedStyle(cell).fontSize)>=14;
          }));
          await page.setViewportSize({width:1366,height:844});
          if (!kept) missing.push("restore locally scrollable mobile table, auto layout and normal cell type");
        }
        if (missing.length) errors.push(check.path + " " + missing.join(", "));
        else if (rehearsal && check.gate && check.path === "/") await rehearseGate(rehearsal);
        } catch (error) { errors.push(check.path+" "+safeReason(error)); }
      }
      if (errors.length) findings.add("Migration comparison failed. " + errors.join(". ").slice(0,4000));
      else console.log("PASS Migration comparison on " + expected.length + " routes");
    } finally { await ctx.close(); }
  }
  for (const [cause, routes] of failuresByCause) {
    const where = [...routes].map(([path, sizes]) => [...sizes].join(",") + " " + path);
    findings.add(where.join("; ") + " " + cause);
  }
  if (findings.size) throw Error([...findings].join("\n").slice(0,7800));
  // Check only the disposable database. Never open a user-selected preview DB.
  if (visual && !rehearsal && socketPath.endsWith("/checks/test.sock") && existsSync("../scratch/test.db")) {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync("../scratch/test.db", {readOnly: true});
    try {
      db.exec("PRAGMA trusted_schema=OFF");
      if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok" ||
          db.prepare("PRAGMA foreign_key_check").get()) throw Error("SQLite integrity or foreign key check failed");
      console.log("PASS SQLite integrity and foreign keys");
    } finally { db.close(); }
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  if (visual) {
    try { await sampleScreenshots(); }
    catch {
      console.error("Unable to compare screenshots");
      process.exitCode = 1;
    }
    console.log("ALOHA_EVIDENCE=" + JSON.stringify({ images: captures.filter(c => c.pixels).sort((a,b) => a.width-b.width), pages }));
  }
  await browser.close();
}
