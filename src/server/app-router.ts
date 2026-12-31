import { comingSoon, initialBlankKey } from "./coming-soon.js";
import {DraftLinks,draftCss,draftPage,localLink,loopbackPreview} from "./security/preview-links.js";
import {pathIndex} from "./insight-navigation.js";
import { countPage, countStep } from "./insights.js";
import { MetadataCache, sharePath, shareImage, withPageMetadata } from "./site-metadata.js";
import crypto from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import {scryptAsync} from "./security/scrypt.js";
import express from "express";
import type { SiteConfig } from "../shared/types.js";
import { playerProviders } from "../shared/video-player.js";
import type { EventsDb } from "./db/events-db.js";
import type { SelfHealService } from "./loops/self-heal.js";
import { parseOpenRestyErrorLine } from "./runtime/openresty-manager.js";
import { LIVE_SSO_VERSION, parseCookies, type StudioAuth, type StudioUser, type VisitorSsoUser } from "./security/studio-auth.js";
import type { SecretVault } from "./security/vault.js";

const sensitivePage = /^\/(?:login|logout|admin|account|auth|reset|invite|password)(?:[/?]|$)/i;

// Chrome can send both legacy Lax and partitioned cookies on iframe GETs,
// but only the partitioned cookie on POST. Never fall back between the jars.
const legacyPrefix = "aloha_draft_";
const framePrefix = "aloha_frame_";
const siblingPrefix = "aloha_sibling_";
const loopbackProbe = siblingPrefix + "secure_probe";
const reservedCookie = /^(?:__Host-)?aloha_(?:studio|tab|oidc_state|studio_sid|preview_token|visitor_sid|live_sso)\s*=/i;
const studioCookie = /^(?:__Host-)?aloha_(?:studio|tab|oidc_state|studio_sid|preview_token)\s*=/i;
const cloudronVisitorCookie = "__Host-aloha_visitor_sid";
const cloudronSsoCookie = "__Host-aloha_live_sso";
function cookiePrefix(preview: boolean, grant: string | null, protocol: string, links: DraftLinks): string {
  if (!preview) return "";
  if (!grant) return legacyPrefix;
  const scope = links.cookieScope(grant);
  return scope ? siblingPrefix + scope + "_" : protocol === "https:" ? framePrefix : legacyPrefix;
}

function isAppCookie(pair: string): boolean {
  return pair.indexOf("=") > 0 && !reservedCookie.test(pair) &&
    !pair.startsWith(legacyPrefix) && !pair.startsWith(framePrefix) && !pair.startsWith(siblingPrefix);
}

function appCookieHeader(header: string | undefined, prefix: string): string {
  return (header || "").split(";").map(pair => pair.trim())
    .filter(pair => pair.startsWith(prefix)).map(pair => pair.slice(prefix.length).trimStart())
    .filter(isAppCookie).join("; ");
}

function appSetCookie(cookie: string, prefix: string, split: boolean): string {
  if (split || prefix.startsWith(siblingPrefix)) cookie = cookie.replace(/;\s*domain\s*=[^;]*/gi, "");
  if (prefix !== framePrefix && !prefix.startsWith(siblingPrefix)) return prefix + cookie;
  const value = cookie.replace(/;\s*(?:SameSite\s*=[^;]*|Secure|Partitioned)\s*(?=;|$)/gi, "");
  if (prefix === framePrefix) return prefix + value + "; Secure; SameSite=None; Partitioned";
  // Keep these host-only and unreadable by scripts running on the Live host.
  const httpOnly = /;\s*HttpOnly\s*(?:;|$)/i.test(value) ? "" : "; HttpOnly";
  return prefix + value + httpOnly + "; Secure; SameSite=None";
}

async function verifyScryptPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  const salt = Buffer.from(parts[4], "hex");
  const expected = Buffer.from(parts[5], "hex");
  if (!salt.length || !expected.length) return false;
  const derived = await scryptAsync(password, salt, expected.length, { N, r, p, maxmem: 128 * 1024 * 1024 });
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

function buildPreviewScript(studioOrigin: string, split = false, expired = false): string {
  const safeStudioOrigin = JSON.stringify(studioOrigin);
  return `
<script data-aloha-runtime>
(function() {
  var STUDIO_ORIGIN = ${safeStudioOrigin};
  var draft = new URL(window.location.href).searchParams.get("__aloha_draft");
  var channel = "", lastErrAt = 0;

  function isTrustedStudioOrigin(origin) {
    if (!origin) return false;
    if (origin === STUDIO_ORIGIN) return true;
    try {
      var exp = new URL(STUDIO_ORIGIN);
      var got = new URL(origin);
      if ((exp.hostname === "127.0.0.1" || exp.hostname === "localhost") &&
          (got.hostname === "127.0.0.1" || got.hostname === "localhost") &&
          exp.port === got.port) {
        return true;
      }
    } catch (_) {}
    return false;
  }

  var expired = ${expired}, parentOrigin = STUDIO_ORIGIN;
  function notifyStudio(type) {
    if (channel) window.parent.postMessage({type:type, channel:channel, route:window.location.pathname},parentOrigin);
  }
  function expiredDraft() {
    if (expired) return;
    expired = true;
    notifyStudio("aloha:expired");
  }
  // Resolve against the real document URL. The sandbox's security origin
  // is opaque and must never authorize an external destination.
  function draftUrl(input, ws) {
    if (!draft) return null;
    try {
      var url = new URL(input, document.baseURI);
      if (ws && (url.protocol === "ws:" || url.protocol === "wss:")) url.protocol = url.protocol === "ws:" ? "http:" : "https:";
      if (url.origin !== location.origin || url.username || url.password ||
          /^\\/(?:_studio|__aloha_access)(?:\\/|$)/i.test(url.pathname) ||
          (!${split} && /^\\/(?:api|auth|ws)(?:\\/|$)/i.test(url.pathname))) return null;
      url.searchParams.delete("__aloha_preview_token");
      url.searchParams.set("__aloha_draft", draft);
      if (ws) url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      return url.href;
    } catch (_) { return null; }
  }
  if (draft && !expired) {
    var nativeFetch = window.fetch;
    window.fetch = function(input, init) {
      var isRequest = input instanceof Request;
      var url = draftUrl(isRequest ? input.url : input);
      if (!url) return nativeFetch.apply(this, arguments);
      var req = isRequest ? new Request(url, input) : url;
      // The sandbox gives this document an opaque origin. Only local, grant-
      // scoped requests can use the isolated draft cookies. Honour opt-outs.
      var credentials = init && init.credentials || (isRequest && input.credentials);
      if (credentials !== "omit") init = Object.assign({}, init, {credentials:"include"});
      return nativeFetch.call(window, req, init).then(function(response) {
        if (response.status === 403 && response.headers.get("x-aloha-draft-expired") === "1") expiredDraft();
        return response;
      });
    };
    var open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, input) {
      var args = Array.from(arguments), url = draftUrl(input);
      if (url) {
        args[1] = url;
        this.addEventListener("load", function() {
          if (this.status === 403 && this.getResponseHeader("x-aloha-draft-expired") === "1") expiredDraft();
        }, {once:true});
      }
      var result = open.apply(this,args);
      if (url && args[2] !== false) this.withCredentials = true;
      return result;
    };
    ["WebSocket","EventSource"].forEach(function(name) {
      if (!window[name]) return;
      window[name] = new Proxy(window[name], {construct:function(target,args,newTarget) {
        args[0] = draftUrl(args[0], name === "WebSocket") || args[0];
        return Reflect.construct(target,args,newTarget);
      }});
    });
    ["pushState","replaceState"].forEach(function(name) {
      var original = history[name];
      history[name] = function(state,title,input) {
        var args = Array.from(arguments);
        if (input != null) args[2] = draftUrl(input) || input;
        var result = original.apply(this,args);
        notifyStudio("aloha:route-changed");
        return result;
      };
    });
    ["popstate","hashchange","htmx:pushedIntoHistory","htmx:replacedInHistory"].forEach(function(name) {
      window.addEventListener(name, function(){ notifyStudio("aloha:route-changed"); });
    });
    document.addEventListener("click", function(event) {
      var link = event.target.closest && event.target.closest("a[href]");
      if (link && link.getAttribute("href").charAt(0) !== "#") {
        var url = draftUrl(link.href);
        if (url) link.href = url;
      }
    }, true);
  }

  function reportClientError(errorClass, message, status) {
    if (/the operation is insecure/i.test(message)) {
      var player = document.querySelector("[data-aloha-player], [data-aloha-player-url]");
      if (player && !document.querySelector("[data-aloha-player-error]")) {
        var note = document.createElement("p");
        note.setAttribute("role","alert");
        note.setAttribute("data-aloha-player-error","");
        note.textContent = "The browser restricted access in this preview. If a video cannot play, open it in the Studio player or on the provider’s website.";
        player.after(note);
      }
    }
    var now = Date.now();
    if (now - lastErrAt < 2000) return;
    lastErrAt = now;
    try {
      fetch(new URL("/__errors" + (draft ? "?__aloha_draft=" + encodeURIComponent(draft) : ""), window.location.href), {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          route: window.location.pathname || "/",
          status: status || 500,
          errorClass: String(errorClass || "BrowserError").slice(0, 80),
          message: String(message || "Preview browser error").replace(/https?:\\/\\/\\S+|[?&][^\\s]+/gi,"[url]").slice(0,160)
        })
      }).catch(function(){});
    } catch (_) {}
  }

  window.addEventListener("error", function(ev) {
    reportClientError("WindowError", ev && ev.message ? ev.message : "Script error", 500);
  });
  window.addEventListener("unhandledrejection", function(ev) {
    var reason = ev && ev.reason ? (ev.reason.message || String(ev.reason)) : "Unhandled promise rejection";
    reportClientError("UnhandledRejection", reason, 500);
  });
  document.addEventListener("htmx:responseError", function(ev) {
    var xhr = ev && ev.detail && ev.detail.xhr;
    var status = xhr ? xhr.status : 500;
    if (status >= 500) {
      reportClientError("HtmxResponseError", "HTMX request failed with status " + status, status);
    }
  });

  // Browser GET submissions replace the entire query string, including the
  // draft grant. Only restore a grant already present on the effective action.
  if (draft) document.addEventListener("submit", function(ev) {
    var form = ev.target, button = ev.submitter;
    var method = button && button.hasAttribute("formmethod") ? button.formMethod : form.method;
    var target = button && button.hasAttribute("formaction") ? button : form;
    var action = draftUrl(target === form ? form.action : target.formAction);
    if (action) target.setAttribute(target === form ? "action" : "formaction", action);
    if (method !== "get") return;
    var attach = function(data) {
      var action = button && button.hasAttribute("formaction") ? button.formAction : form.action;
      var url = new URL(action, window.location.href);
      if (url.origin === window.location.origin && url.searchParams.get("__aloha_draft") === draft) {
        data.formData.set("__aloha_draft", draft);
      }
    };
    form.addEventListener("formdata", attach, {once:true});
    setTimeout(function() { form.removeEventListener("formdata", attach); }, 0);
  }, true);

  function safeSnippet(target) {
    var copy = target.cloneNode(true);
    [copy].concat(Array.from(copy.querySelectorAll("*"))).forEach(function(el) {
      if (el.matches("input,button,option")) el.removeAttribute("value");
      if (el.matches("textarea")) el.textContent = "";
      Array.from(el.attributes).forEach(function(attr) {
        if (/__aloha_(draft|preview_token)/.test(attr.value)) el.removeAttribute(attr.name);
      });
    });
    return copy;
  }

  var pickerEnabled = false;
  var textMode = false;
  function editable(target) {
    return target && target.matches && target.matches("h1,h2,h3,h4,h5,h6,p,li,blockquote,figcaption,button,a,strong,em,small,span,label,summary,dt,dd,caption,th") &&
      !target.children.length && !target.closest("pre,code,svg,textarea,select,[contenteditable]") &&
      target.textContent.trim() && target.textContent.trim().length <= 2000;
  }
  var highlightEl = null;
  var labelEl = null;

  function ensureOverlay() {
    if (highlightEl) return;
    highlightEl = document.createElement("div");
    highlightEl.setAttribute("data-aloha-overlay", "1");
    highlightEl.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #0f766e;background:rgba(15,118,110,0.08);border-radius:6px;transition:all 60ms ease;display:none;";
    labelEl = document.createElement("div");
    labelEl.style.cssText = "position:absolute;top:-24px;left:0;background:#0f766e;color:#fff;font:600 11px/1.2 system-ui,sans-serif;padding:3px 7px;border-radius:4px;white-space:nowrap;";
    highlightEl.appendChild(labelEl);
    document.body.appendChild(highlightEl);
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return "body";
    if (el.id) return "#" + el.id;
    var parts = [];
    var cur = el;
    while (cur && cur.nodeType === 1 && cur.tagName.toLowerCase() !== "body" && parts.length < 4) {
      var seg = cur.tagName.toLowerCase();
      if (cur.getAttribute("data-aloha")) {
        seg += '[data-aloha="' + cur.getAttribute("data-aloha").replace(/"/g, "") + '"]';
        parts.unshift(seg);
        break;
      }
      if (cur.classList && cur.classList.length > 0) {
        seg += "." + Array.prototype.slice.call(cur.classList, 0, 2).join(".");
      }
      parts.unshift(seg);
      cur = cur.parentElement;
    }
    return parts.join(" > ") || el.tagName.toLowerCase();
  }

  document.addEventListener("mousemove", function(ev) {
    if (textMode) {
      ensureOverlay();
      highlightEl.style.display="none";
      if (editable(ev.target)) {
        var bounds=ev.target.getBoundingClientRect();
        Object.assign(highlightEl.style,{display:"block",left:bounds.left+"px",top:bounds.top+"px",width:bounds.width+"px",height:bounds.height+"px"});
        labelEl.textContent="Edit text";
      }
      return;
    }
    if (!pickerEnabled) return;
    var target = ev.target && ev.target.closest ? ev.target.closest("[data-aloha], section, article, form, nav, header, main, table, button, a") : ev.target;
    if (!target || target === document.body || target.hasAttribute("data-aloha-overlay")) return;
    ensureOverlay();
    var rect = target.getBoundingClientRect();
    highlightEl.style.display = "block";
    highlightEl.style.top = rect.top + "px";
    highlightEl.style.left = rect.left + "px";
    highlightEl.style.width = rect.width + "px";
    highlightEl.style.height = rect.height + "px";
    labelEl.textContent = target.getAttribute("data-aloha") || target.tagName.toLowerCase();
  }, true);

  document.addEventListener("click", function(ev) {
    if (textMode) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      var t=ev.target, r=t.getBoundingClientRect();
      window.parent.postMessage({type:"aloha:text",channel:channel, selection:editable(t)?{
        before:t.textContent.trim(), tag:t.tagName.toLowerCase(), contextId:t.closest("[id]")?.id, x:r.left, y:r.top, width:r.width,
        font:parseFloat(getComputedStyle(t).fontSize)
      }:null}, STUDIO_ORIGIN);
      return;
    }
    if (!pickerEnabled) {
      // A nested player would inherit the draft's opaque origin. Intercept
      // marked controls before Alpine or a deferred loader can start a request.
      var poster = ev.target.closest && ev.target.closest("[data-aloha-player], [data-aloha-player-url]");
      if (!poster || window.parent === window) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (!channel || !ev.isTrusted) return;
      var button = ev.target.closest("button,[role=button]");
      var frame = poster.querySelector("template")?.content.querySelector("iframe") || poster.querySelector("iframe[data-src]");
      var source = button?.dataset.alohaPlayerUrl || poster.dataset.alohaPlayerUrl ||
        button?.dataset.src || poster.dataset.src || frame?.dataset.src || frame?.getAttribute("src");
      var patterns = [${playerProviders.map(p => `[${p.embed},${p.watch}]`).join(",")}];
      if (!source || source.length > 512 || !source.startsWith("https://")) return notifyStudio("aloha:player");
      var rule = patterns.find(function(pair) { return pair[0].test(source); });
      var id = rule && rule[0].exec(source)[1];
      var watch = rule && Array.from(document.links).find(function(link) {
        var href = link.getAttribute("href");
        return href && href.length <= 350 && rule[1].exec(href)?.[1] === id;
      });
      window.parent.postMessage({type:"aloha:player", channel:channel, source:source,
        watch:watch?.getAttribute("href")}, parentOrigin);
      return;
    }
    var target = ev.target && ev.target.closest ? ev.target.closest("[data-aloha], section, article, form, nav, header, main, table, button, a") : ev.target;
    if (!target || target === document.body || target.hasAttribute("data-aloha-overlay")) return;
    ev.preventDefault();
    ev.stopPropagation();
    pickerEnabled = false;
    if (highlightEl) highlightEl.style.display = "none";
    document.body.style.cursor = "";
    var label = target.getAttribute("data-aloha") || target.tagName.toLowerCase();
    var snippet = safeSnippet(target);
    var payload = {
      type: "aloha:element-selected", channel:channel,
      element: {
        label: label,
        selector: buildSelector(target),
        route: window.location.pathname || "/",
        tagName: target.tagName.toLowerCase(),
        textSnippet: (snippet.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 140),
        htmlSnippet: (snippet.outerHTML || "").slice(0, 420)
      }
    };
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(payload, isTrustedStudioOrigin(document.referrer ? new URL(document.referrer).origin : "") ? new URL(document.referrer).origin : STUDIO_ORIGIN);
    }
  }, true);

  window.addEventListener("message", function(ev) {
    if (!isTrustedStudioOrigin(ev.origin)) return;
    var data = ev.data || {};
    if(ev.source !== window.parent || window === window.parent)return;
    if(data.type === "aloha:init" && /^[a-f0-9]{32}$/.test(data.channel)){
      channel=data.channel;
      parentOrigin=ev.origin;
      notifyStudio(expired ? "aloha:expired" : "aloha:ready");
      return;
    }
    if(!channel || channel!==data.channel)return;
    if(data.type==="aloha:read-details") {
      var headValue=function(selector,key){
        var el=document.head.querySelector(selector);
        return el ? (el.getAttribute(key || "content") || "").slice(0,512) : "";
      };
      window.parent.postMessage({
        type:"aloha:page-details",channel:channel,title:document.title.slice(0,512),
        description:headValue('meta[name="description" i]'),
        canonical:headValue('link[rel="canonical" i]',"href"),
        socialTitle:headValue('meta[property="og:title" i]'),
        socialDescription:headValue('meta[property="og:description" i]'),
        image:headValue('meta[property="og:image" i]'),
        robots:headValue('meta[name="robots" i]')
      },ev.origin);
    } else if (data.type === "aloha:toggle-picker") {
      textMode=Boolean(data.textMode);
      pickerEnabled = Boolean(data.enabled);
      document.body.style.cursor = textMode ? "text" : pickerEnabled ? "crosshair" : "";
      if (!pickerEnabled && highlightEl) highlightEl.style.display = "none";
    } else if ((data.type === "aloha:preview-theme" || data.type === "aloha:preview-theme-css") && typeof data.css === "string") {
      var styleEl = document.getElementById("aloha-live-theme-override");
      if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = "aloha-live-theme-override";
        document.head.appendChild(styleEl);
      }
      styleEl.textContent = data.css;
    }
  });
})();
</script>`;
}

function renderPasswordGateHtml(errorMsg?: string): string {
  const errHtml = errorMsg
    ? `<p style="color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;padding:10px 12px;border-radius:8px;font-size:14px;">${errorMsg.replace(/[<>&"]/g, "")}</p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Site Protected — Enter Password</title>
  <style>
    body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:#f8fafc; color:#0f172a; display:grid; place-items:center; min-height:100vh; padding:24px; }
    .card { width:100%; max-width:380px; background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:28px; box-shadow:0 8px 24px rgba(15,23,42,0.06); }
    h1 { margin:0 0 8px; font-size:20px; }
    p { margin:0 0 18px; color:#475569; font-size:14px; line-height:1.5; }
    input { width:100%; box-sizing:border-box; padding:10px 12px; border:1px solid #cbd5e1; border-radius:8px; font-size:15px; margin-bottom:12px; }
    button { width:100%; padding:10px 14px; border:0; border-radius:8px; background:#0f766e; color:#fff; font-weight:600; font-size:15px; cursor:pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Visitor Access Required</h1>
    <p>This site is password-protected by its owner.</p>
    ${errHtml}
    <form method="post" action="/__aloha_access/unlock">
      <input type="password" name="password" placeholder="Enter site password" required autofocus>
      <button type="submit">Unlock Site</button>
    </form>
  </div>
</body>
</html>`;
}

export interface AppRouterOptions {
  host?: string;
  port?: number;
  previewSocketPath: string;
  ensurePreview?: () => Promise<boolean>;
  getLiveSocketPath: () => string;
  liveRoot?: () => string | undefined;
  studioAuth: StudioAuth;
  isLiveAdmin?: (user: StudioUser) => boolean;
  vault: SecretVault;
  selfHeal: SelfHealService;
  eventsDb?: EventsDb;
  getSiteConfig: () => SiteConfig;
  previewErrorLogPath?: string;
}

function computePasswordVersion(hash: string): string {
  return crypto.createHash("sha256").update(hash, "utf8").digest("hex").slice(0, 16);
}

function sanitizeRelativeReturnTo(raw: unknown): string {
  if (typeof raw !== "string") return "/";
  if (/[\x00-\x1f\x7f]/.test(raw)) return "/";
  return /^\/(?:[^/\\\x00-\x1f\x7f].*)?$/.test(raw) ? raw : "/";
}

export function getTrustedClientIp(req: http.IncomingMessage): string {
  const remote = (req.socket.remoteAddress || "").replace(/^::ffff:/,"");
  const real = String(req.headers["x-real-ip"] || "").trim();
  if (process.env.CLOUDRON === "1" && net.isIP(remote) && net.isIP(real) &&
      (remote === "::1" || /^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(remote))) return real;
  return remote;
}

export class AppRouterServer {
  private readonly app = express();
  private server: http.Server | null = null;
  private boundPort = 0;
  private readonly requests = new Map<string, number>();
  private readonly upgrades = new Set<net.Socket>();

  async waitUntilIdle(socket: string): Promise<void> {
    const deadline = Date.now() + 5000;
    while (this.requests.get(socket)) {
      if (Date.now() >= deadline) throw new Error("Previous release is still serving requests. Try publishing again.");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }

  private readonly ipWindows = new Map<string, number[]>();

  private comingSoon(config: SiteConfig): boolean {
    if (config.accessMode !== "public") return false;
    return Boolean(this.options.eventsDb?.getSetting<string>(initialBlankKey));
  }

  constructor(private readonly options: AppRouterOptions) {
    this.app.disable("x-powered-by");
    this.setupRoutes();
  }

  getPort(): number {
    return this.boundPort;
  }

  getExpressApp(): express.Express {
    return this.app;
  }

  private checkIpRateLimit(bucket: string, ip: string, maxRequests: number, windowMs: number): boolean {
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = this.ipWindows.get(key) ?? [];
    const active = prev.filter((t) => t > cutoff);
    if (active.length >= maxRequests) {
      this.ipWindows.set(key, active);
      return false;
    }
    active.push(now);
    this.ipWindows.set(key, active);
    if (this.ipWindows.size > 5000) {
      const oldest = this.ipWindows.keys().next().value;
      if (oldest) this.ipWindows.delete(oldest);
    }
    return true;
  }

  private readonly grants = new DraftLinks();

  private async previewClaims(token: string | undefined | null) {
    const claims = token ? await this.options.studioAuth.verifyPreviewToken(token) : null;
    // Recheck the signed Studio subject on every draft request. A redeemed
    // invitation can expire or be revoked before the draft handle expires.
    if (claims?.sub?.startsWith("invite:")) {
      const invite = this.options.eventsDb?.getInviteById(claims.sub.slice(7), "studio");
      if (!invite || invite.revokedAt || !(Date.parse(invite.expiresAt) > Date.now())) return null;
    }
    return claims;
  }

  private readonly pageNames = pathIndex();
  private readonly metadata = new MetadataCache();
  // The Cloudron site is reached through its own trusted HTTP port. Never
  // infer this origin from Forwarded headers or a caller-supplied Host.
  private acceptsHost(req: http.IncomingMessage): boolean {
    if (!this.options.studioAuth.cloudron) return true;
    const site = this.options.getSiteConfig();
    const live = new URL(site.liveOriginUrl);
    const host = req.headers.host?.toLowerCase();
    return req.headersDistinct.host?.length === 1 && live.protocol === "https:" && live.hostname !== new URL(site.studioOriginUrl).hostname &&
      (host === live.host || (!live.port && host === live.hostname + ":443"));
  }

  private get visitorCookie(): string {
    return this.options.studioAuth.cloudron ? cloudronVisitorCookie : "aloha_visitor_sid";
  }

  private get ssoCookie(): string {
    return this.options.studioAuth.cloudron ? cloudronSsoCookie : "aloha_live_sso";
  }

  private ssoIdentity(user: StudioUser): VisitorSsoUser {
    return {
      id: user.id, username: user.username, name: user.name, email: user.email,
      role: this.options.isLiveAdmin?.(user) ? "admin" : "member"
    };
  }

  private async resolveIdentity(req: http.IncomingMessage, config: SiteConfig, cookie?: string) {
    const auth = this.options.studioAuth;
    if (!auth.cloudron) {
      const user = await auth.authenticateCookieHeader(req.headers.cookie, auth.detectHttps(req));
      if (user) return user.authMode === "invite" ? null : this.ssoIdentity(user);
    }
    const claims = cookie ? await auth.verifyVisitorToken(cookie, "live_sso") : null;
    if (!claims?.ssoUser || claims.version !== LIVE_SSO_VERSION || claims.accessMode !== config.accessMode) return null;
    if (!auth.cloudron) return claims.ssoUser;
    if (claims.aud !== config.liveOriginUrl || claims.sessionVersion !== auth.liveSessionVersion(claims.ssoUser.id)) return null;
    // Re-evaluate assignments on every request, including WebSocket upgrades.
    const groups = Array.isArray(claims.groups) ? claims.groups.filter(g => typeof g === "string") : [];
    const { id, username, name, email } = claims.ssoUser;
    return this.ssoIdentity({ id, username, name, email, authMode: "oidc", groups });
  }

  private setupRoutes(): void {
    this.app.use((req, res, next) => {
      if (!this.acceptsHost(req)) return res.sendStatus(421);
      if (/^\/_studio(?:\/|$)/i.test(req.path)) return res.sendStatus(404);
      if (req.get("service-worker") || req.get("sec-fetch-dest") === "serviceworker") return res.sendStatus(403);
      if (!/^\/(?![\/\\])/.test(req.originalUrl)) return res.sendStatus(400);
      // Multiple grants must never turn an intended draft write into a Live write.
      const { __aloha_preview_token: token, __aloha_draft: grant } = req.query;
      const query = new URL(req.originalUrl, "http://localhost").searchParams;
      if (query.has("__aloha_preview_token") || query.has("__aloha_draft")) {
        if (query.getAll("__aloha_preview_token").length + query.getAll("__aloha_draft").length !== 1 ||
            (token === undefined && grant === undefined)) return res.sendStatus(403);
        res.set("Referrer-Policy", "no-referrer").set("Cache-Control", "private, no-store");
        if (token !== undefined && (typeof token !== "string" || !token || req.method !== "GET" || grant !== undefined)) {
          return res.sendStatus(403);
        }
        if (grant !== undefined && (typeof grant !== "string" || !grant)) return res.sendStatus(403);
      }
      if (!this.options.studioAuth.cloudron) {
        if (this.options.studioAuth.standalone && /^\/__aloha_access(?:\/|$)/i.test(req.path)) {
          res.set("Referrer-Policy", "no-referrer").set("Cache-Control", "private, no-store")
            .set("Content-Security-Policy", "frame-ancestors 'none'");
        }
        return next();
      }
      // Ignore all legacy preview and Studio credentials even if copied or
      // shadowed by a parent-domain cookie. Live sessions are host-only.
      req.headers.cookie = (req.headers.cookie || "").split(";").map(c => c.trim())
        .filter(c => c && !studioCookie.test(c)).join("; ");
      if (!req.headers.cookie) delete req.headers.cookie;
      if (/^\/__aloha_access(?:\/|$)/i.test(req.path)) {
        res.set("Referrer-Policy", "no-referrer").set("Cache-Control", "private, no-store")
          .set("Content-Security-Policy", "frame-ancestors 'none'");
      }
      next();
    });
    this.app.post("/__aloha/step", express.json({limit:"256b"}), (req,res)=>{
      const config=this.options.getSiteConfig();
      const db=this.options.eventsDb;
      if(db && config.accessMode==="public" && req.get("origin")===new URL(config.liveOriginUrl).origin &&
         req.get("x-aloha-funnel")==="1" && !req.headers.cookie && !req.headers.authorization) {
        try { countStep(db,req.body,req.headers); } catch { /* analytics are optional */ }
      }
      res.set("Cache-Control","no-store").status(204).end();
    });
    // Allow studio owners opening "Live Site" in a new tab to clear any active preview cookie cleanly
    this.app.use((req, res, next) => {
      if (req.method === "GET" && req.query.__aloha_live === "1") {
        const isHttps = this.options.studioAuth.detectHttps(req);
        if (!this.options.studioAuth.cloudron) res.append(
          "Set-Cookie",
          `aloha_preview_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? "; Secure" : ""}`
        );
        const cleanUrl = new URL(req.originalUrl || "/", "http://localhost");
        cleanUrl.searchParams.delete("__aloha_live");
        cleanUrl.searchParams.delete("__aloha_preview_token");
        cleanUrl.searchParams.delete("__aloha_draft");
        const qs = cleanUrl.searchParams.toString();
        res.redirect(302, sanitizeRelativeReturnTo(`${cleanUrl.pathname}${qs ? `?${qs}` : ""}`));
        return;
      }
      next();
    });

    // 1. Capture frontend & HTMX runtime errors safely (requires Preview authorization + rate limit)
    this.app.post(
      "/__errors",
      express.json({ limit: "16kb" }),
      async (req, res) => {
        const cookies = parseCookies(req.headers.cookie);
        const queryToken = typeof req.query.__aloha_preview_token === "string" ? req.query.__aloha_preview_token : null;
        const grant = typeof req.query.__aloha_draft === "string" ? req.query.__aloha_draft : "";
        const previewToken = queryToken ?? (grant ? this.grants.resolve(grant) : cookies.aloha_preview_token);
        const previewClaims = await this.previewClaims(previewToken);
        if (!previewClaims) {
          res.status(403).json({ error: "Preview authorization required" });
          return;
        }
        if (grant && req.headers.origin === "null") res.set("Access-Control-Allow-Origin", "null").set("Access-Control-Allow-Credentials","true").vary("Origin");
        const clientIp = getTrustedClientIp(req);
        if (!this.checkIpRateLimit("errors", clientIp, 10, 60_000)) {
          res.status(429).json({ error: "Too many error reports" });
          return;
        }

        const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
        const route = typeof body.route === "string" ? body.route.split(/[?#]/)[0].slice(0, 180) : "/";
        const status = typeof body.status === "number" ? body.status : 500;
        const errorClass = typeof body.errorClass === "string" ? body.errorClass.slice(0, 80) : "BrowserError";
        const message = typeof body.message==="string" && /^(?:TypeError|ReferenceError|SyntaxError|RangeError|Script error|ResizeObserver|Uncaught (?:TypeError|ReferenceError|SyntaxError|RangeError))/.test(body.message) ? body.message.split(/[:(]/)[0].slice(0,32) : "Preview browser error";

        await this.options.selfHeal
          .reportError({
            source: "browser",
            route,
            statusCode: status,
            errorClass,
            observeOnly: true,
            message
          })
          .catch(() => undefined);

        res.status(204).end();
      }
    );

    // 2. Password visitor unlock endpoint for accessMode === "password"
    this.app.post(
      "/__aloha_access/unlock",
      express.urlencoded({ extended: false, limit: "4kb" }),
      async (req, res) => {
        const clientIp = getTrustedClientIp(req);
        if (!this.checkIpRateLimit("unlock", clientIp, 8, 60_000)) {
          res.status(429).type("html").send(renderPasswordGateHtml("Too many unlock attempts. Please wait a minute."));
          return;
        }

        const password = typeof req.body?.password === "string" ? req.body.password : "";
        const storedHash = this.options.vault.getSecret("SITE_VISITOR_PASSWORD_HASH");
        if (!storedHash) {
          res.redirect("/");
          return;
        }
        const ok = await verifyScryptPassword(password, storedHash);
        if (!ok) {
          res.status(401).type("html").send(renderPasswordGateHtml("Incorrect password. Please try again."));
          return;
        }
        const passwordVersion = computePasswordVersion(storedHash);
        const visitorJwt = await this.options.studioAuth.signVisitorToken({
          accessMode: "password",
          purpose: "visitor",
          passwordVersion
        });
        const isHttps = this.options.studioAuth.detectHttps(req);
        res.append(
          "Set-Cookie",
          `${this.visitorCookie}=${encodeURIComponent(visitorJwt)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${isHttps ? "; Secure" : ""}`
        );
        res.redirect("/");
      }
    );

    // 2b. Cross-origin Cloudron SSO handoff exchange for only_me / cloudron_team on LIVE_DOMAIN
    this.app.get("/__aloha_access/sso", async (req, res) => {
      const token = typeof req.query.token === "string" ? req.query.token : "";
      const auth = this.options.studioAuth;
      const config = this.options.getSiteConfig();
      res.set("Cache-Control","private, no-store").set("Referrer-Policy","no-referrer");
      const handoff = auth.cloudron && token && req.method === "GET" ? auth.takeLiveHandoff(token) : undefined;
      const legacy = !auth.cloudron && token ? await auth.verifyVisitorToken(token, "live_handoff") : null;
      const identity = handoff?.mode === config.accessMode && handoff.user.authMode === "oidc"
        ? this.ssoIdentity(handoff.user)
        : legacy?.version === LIVE_SSO_VERSION && legacy.accessMode === config.accessMode ? legacy.ssoUser : null;
      if (!identity || (config.accessMode !== "cloudron_team" &&
          !(config.accessMode === "only_me" && identity.role === "admin"))) {
        res.status(403).type("html").send(
          `<!doctype html><html><body style="font-family:system-ui;padding:40px"><h2>SSO Handoff Invalid or Expired</h2><p>Please sign in again through ALOHA Studio.</p></body></html>`
        );
        return;
      }

      const liveSsoJwt = await this.options.studioAuth.signVisitorToken(
        {
          accessMode: config.accessMode === "only_me" ? "only_me" : "cloudron_team",
          purpose: "live_sso",
          version: LIVE_SSO_VERSION,
          ssoUser: identity,
          ...(handoff ? {
            aud: config.liveOriginUrl, sessionVersion: handoff.sessionVersion, groups: handoff.user.groups
          } : {})
        },
        43_200
      );
      const isHttps = this.options.studioAuth.detectHttps(req);
      res.append(
        "Set-Cookie",
        `${this.ssoCookie}=${encodeURIComponent(liveSsoJwt)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200${isHttps ? "; Secure" : ""}`
      );
      res.redirect(sanitizeRelativeReturnTo(req.query.returnTo));
    });

    // 2c. Live-app invite link redemption
    this.app.get("/__aloha_access/invite/:token", async (req, res) => {
      const clientIp = getTrustedClientIp(req);
      if (!this.checkIpRateLimit("invite", clientIp, 12, 60_000)) {
        res.status(429).type("html").send(
          `<!doctype html><html><body style="font-family:system-ui;padding:40px"><h2>Too Many Attempts</h2><p>Please wait a minute and try again.</p></body></html>`
        );
        return;
      }
      if (!this.options.eventsDb) {
        res.status(404).type("html").send(
          `<!doctype html><html><body style="font-family:system-ui;padding:40px"><h2>Invites Unavailable</h2></body></html>`
        );
        return;
      }
      const token = String(req.params.token ?? "").trim();
      const redeemed = token ? this.options.eventsDb.redeemInvite(token, "live") : { ok: false as const, reason: "Invalid invite link" };
      if (!redeemed.ok) {
        res.status(403).type("html").send(
          `<!doctype html><html><body style="font-family:system-ui;padding:40px;max-width:460px;margin:auto"><h2>Invite Link Invalid</h2><p>${redeemed.reason.replace(/[<>&"]/g, "")}</p></body></html>`
        );
        return;
      }

      const invite = redeemed.invite;
      const ttlSeconds = Math.max(300, Math.min(30 * 24 * 3600, Math.floor((new Date(invite.expiresAt).getTime() - Date.now()) / 1000)));
      const visitorJwt = await this.options.studioAuth.signVisitorToken(
        {
          accessMode: "invite",
          purpose: "visitor",
          inviteId: invite.id,
          inviteRole: invite.role,
          inviteLabel: invite.label
        },
        ttlSeconds
      );
      const isHttps = this.options.studioAuth.detectHttps(req);
      res.append(
        "Set-Cookie",
        `${this.visitorCookie}=${encodeURIComponent(visitorJwt)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttlSeconds}${isHttps ? "; Secure" : ""}`
      );
      res.redirect("/");
    });

    // 3. Main dual-origin proxy handler to OpenResty Preview / Live Unix sockets
    this.app.use(async (req, res) => {
      // Anti-spoofing: strip any client-sent X-Aloha-* and X-Forwarded-Host headers
      for (const headerName of Object.keys(req.headers)) {
        const lower = headerName.toLowerCase();
        if (lower.replaceAll("_","-").startsWith("x-aloha-") || lower === "x-forwarded-host") {
          delete req.headers[headerName];
        }
      }

      const clientIp = getTrustedClientIp(req);
      const externalProto = this.options.studioAuth.detectHttps(req) ? "https" : "http";
      const config = this.options.getSiteConfig();
      const cookies = parseCookies(req.headers.cookie);

      // Verify Preview Token (query param or cookie)
      const queryToken = typeof req.query.__aloha_preview_token === "string" ? req.query.__aloha_preview_token : null;
      const cookieToken = cookies.aloha_preview_token ?? null;
      const incoming=typeof req.query.__aloha_draft==="string"?req.query.__aloha_draft:"";
      const previewToken = queryToken ?? (incoming ? this.grants.resolve(incoming) : cookieToken);
      const previewClaims = await this.previewClaims(previewToken);
      const previewAuthorized = Boolean(previewClaims);

      if (previewAuthorized || config.accessMode !== "public" || sensitivePage.test(req.path)) {
        res.set("X-Robots-Tag", "noindex, nofollow");
        if (this.options.studioAuth.cloudron) res.set("Cache-Control", "private, no-store");
      }
      if ((queryToken || incoming) && !previewClaims) {
        if (req.headers.origin === "null") {
          res.set("Access-Control-Allow-Origin","null").set("Access-Control-Allow-Credentials","true").set("Access-Control-Expose-Headers","X-Aloha-Draft-Expired").vary("Origin");
        }
        res.status(403).set("Cache-Control","no-store").set("X-Aloha-Draft-Expired","1")
          .set("Content-Security-Policy", "sandbox allow-scripts; frame-ancestors " + new URL(config.studioOriginUrl).origin)
          .type("html").send("Reload the draft in Studio." + buildPreviewScript(config.studioOriginUrl, false, true));
        return;
      }
      const grant = previewClaims && incoming ? incoming : "";
      const cloudron = this.options.studioAuth.cloudron;
      if (queryToken && previewClaims && !cloudron) {
        const isHttps = this.options.studioAuth.detectHttps(req);
        res.append(
          "Set-Cookie",
          `aloha_preview_token=${encodeURIComponent(queryToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200${isHttps ? "; Secure" : ""}`
        );
      }

      if (queryToken && previewClaims && req.method === "GET" &&
          (cloudron || ["iframe","document"].includes(req.get("sec-fetch-dest") || ""))) {
        // Chromium keys partitioned cookies differently on a same-site iframe
        // navigation and a fetch from its opaque document. Select one jar on
        // entry using browser metadata, never from the later request or URL.
        // Isolate it by Studio session, including after logout or account changes.
        const iframe = req.get("sec-fetch-dest") === "iframe";
        const local = !cloudron && iframe && loopbackPreview(config.liveOriginUrl) && !!previewClaims.sub;
        const sibling = cloudron && iframe && req.get("sec-fetch-site") === "same-site";
        const sameOrigin = this.options.studioAuth.standalone && iframe &&
          req.get("sec-fetch-site") === "same-origin" && config.liveOriginUrl.startsWith("https:");
        const version = local && previewClaims.sub && !this.options.studioAuth.standalone
          ? this.options.studioAuth.liveSessionVersion(previewClaims.sub) : previewClaims.sessionVersion;
        const scope = (local || sibling || sameOrigin) && typeof version === "string"
          ? crypto.createHash("sha256").update(version).digest("hex").slice(0,32) : "";
        const handle = this.grants.issue(queryToken, scope, local);
        if (local) {
          // Chrome and Firefox accept Secure on HTTP loopback. WebKit may
          // reject it and use Lax even in the sandbox. Probe without app data.
          res.append("Set-Cookie", loopbackProbe + "=1; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=60");
        }
        if (cloudron || local || sameOrigin) {
          // Studio cannot set the scoped draft cookie before frame navigation.
          // Consume the server-side transfer once and never place it in a URL.
          const session = this.options.studioAuth.takePreviewPersonaSession(queryToken);
          if (session !== undefined) {
            const value = encodeURIComponent(session ?? "") + "; Path=/; Max-Age=" + (session ? 43200 : 0) + "; HttpOnly; Secure";
            res.append("Set-Cookie", appSetCookie("aloha_app_sid=" + value, cookiePrefix(true,handle,"https:",this.grants), true));
            if (cloudron) res.append("Set-Cookie", legacyPrefix + "aloha_app_sid=" + value + "; SameSite=Lax");
          }
        }
        const url=new URL(req.originalUrl,"http://localhost");
        url.searchParams.delete("__aloha_preview_token");
        url.searchParams.set("__aloha_draft",handle);
        res.set("Referrer-Policy","no-referrer").set("Cache-Control","no-store").redirect(303,sanitizeRelativeReturnTo(url.pathname+url.search));
        return;
      }
      if (grant && req.method === "GET") this.grants.bindLoopbackCookies(grant, cookies[loopbackProbe] === "1");
      if(grant && req.headers.origin==="null"){
        if (req.headers["sec-fetch-mode"] === "cors") res.set("Access-Control-Allow-Credentials","true");
        res.set("Access-Control-Allow-Origin","null").set("Vary","Origin")
          .set("Access-Control-Expose-Headers", "HX-Redirect, HX-Location, HX-Push-Url, HX-Replace-Url, HX-Trigger, HX-Trigger-After-Settle, HX-Trigger-After-Swap, HX-Retarget, HX-Reswap, HX-Reselect, HX-Refresh");
        if(req.method==="OPTIONS"){
          res.set("Access-Control-Allow-Methods","GET,HEAD,POST,PUT,DELETE,PATCH");
          res.set("Access-Control-Allow-Headers","Content-Type, HX-Request, HX-Target, HX-Trigger, HX-Trigger-Name, HX-Current-URL, HX-Boosted, HX-Prompt, HX-History-Restore-Request, X-Requested-With, X-CSRF-Token");
          res.sendStatus(204); return;
        }
      }
      if ((req.method === "GET" || req.method === "HEAD") && req.path.startsWith("/__aloha/share-") && req.path === sharePath(config)) {
        if (config.accessMode !== "public" && !previewAuthorized) { res.sendStatus(404); return; }
        res.type("png").set("Cache-Control", "private, max-age=300").send(shareImage(config));
        return;
      }
      const trustedUserHeaders = await this.accessHeaders(req, config, previewClaims,res);
      if (!trustedUserHeaders) return;
      // A draft can change without the published revision changing. Existing sites
      // have no initial marker and must always keep serving their own home page.
      if (!previewAuthorized && this.comingSoon(config)) {
        if (req.method !== "GET" && req.method !== "HEAD") { res.sendStatus(404); return; }
        res.set("Cache-Control", "no-store").set("X-Robots-Tag", "noindex, nofollow")
          .set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
          .type("html").send(comingSoon);
        return;
      }
      if (previewAuthorized && this.options.ensurePreview && !await this.options.ensurePreview()) {
        res.set("Cache-Control", "no-store").status(503).type("text")
          .send("Preview unavailable. Wait a few seconds, then choose Reload preview in Studio.");
        return;
      }
      // Turbo changes when a checkpoint is released. Only preview users see raw writes.
      const socketPath = previewAuthorized ? this.options.previewSocketPath : this.options.getLiveSocketPath();
      this.requests.set(socketPath, (this.requests.get(socketPath) ?? 0) + 1);
      try {
        await this.proxyToOpenResty(req, res, {
          socketPath, grant,
          studioOrigin: config.studioOriginUrl,
          site:config,
          previewAuthorized,
          trustedUserHeaders: {
            ...trustedUserHeaders,
            "x-aloha-client-ip": clientIp,
            "x-aloha-external-proto": externalProto
          }
        });
      } finally {
        this.requests.set(socketPath, this.requests.get(socketPath)! - 1);
      }
    });
  }

  private async accessHeaders(req:http.IncomingMessage & {originalUrl?:string},config:SiteConfig,
      previewClaims:Awaited<ReturnType<StudioAuth["verifyPreviewToken"]>>,res?:express.Response,onLiveInvite?:(id:string)=>void):Promise<Record<string,string>|null> {
      const previewAuthorized=!!previewClaims;
      const cookies=parseCookies(req.headers.cookie);

      let trustedUserHeaders: Record<string, string> = {};
      if (previewAuthorized && previewClaims?.persona && previewClaims.persona !== "guest") {
        trustedUserHeaders["x-aloha-preview-persona"] = previewClaims.persona;
      }
      if (!previewAuthorized) {
        if (config.accessMode === "password") {
          const visitorJwt = cookies[this.visitorCookie];
          const visitorValid = visitorJwt
            ? await this.options.studioAuth.verifyVisitorToken(visitorJwt, "visitor")
            : null;
          const storedHash = this.options.vault.getSecret("SITE_VISITOR_PASSWORD_HASH");
          const expectedVersion = storedHash ? computePasswordVersion(storedHash) : undefined;
          if (!visitorValid || visitorValid.accessMode !== "password" || !expectedVersion || visitorValid.passwordVersion !== expectedVersion) {
            res?.status(401).type("html").send(renderPasswordGateHtml());
            return null;
          }
        } else if (config.accessMode === "invite") {
          const visitorJwt = cookies[this.visitorCookie];
          const visitorValid = visitorJwt
            ? await this.options.studioAuth.verifyVisitorToken(visitorJwt, "visitor")
            : null;
          const invite = visitorValid?.inviteId ? this.options.eventsDb?.getInviteById(visitorValid.inviteId,"live") : null;
          if (visitorValid?.accessMode !== "invite" || !invite || invite.revokedAt || !(Date.parse(invite.expiresAt)>Date.now())) {
            res?.status(403).type("html").send(
              `<!doctype html><html><body style="font-family:system-ui;padding:40px;max-width:460px;margin:auto">` +
                `<h2>Invite Required</h2><p>This site is restricted to invited visitors. Ask the site owner for a valid invite link.</p>` +
                `</body></html>`
            );
            return null;
          }
          onLiveInvite?.(invite.id);
          if (visitorValid.inviteRole) trustedUserHeaders["x-aloha-invite-role"] = String(visitorValid.inviteRole);
          if (visitorValid.inviteLabel) trustedUserHeaders["x-aloha-invite-label"] = String(visitorValid.inviteLabel);
        } else if (config.accessMode === "only_me" || config.accessMode === "cloudron_team") {
          const ssoUser = await this.resolveIdentity(req, config, cookies[this.ssoCookie]);
          if (!ssoUser || (config.accessMode === "only_me" && ssoUser.role !== "admin")) {
            const handoffUrl = `${config.studioOriginUrl.replace(/\/+$/, "")}/auth/live-handoff?returnTo=${encodeURIComponent(req.originalUrl || "/")}`;
            res?.set("Cache-Control", "private, no-store").set("Content-Security-Policy", "frame-ancestors 'none'").status(403).type("html").send(
              `<!doctype html><html><body style="font-family:system-ui;padding:40px;max-width:460px;margin:auto">` +
                `<h2>Private ALOHA Site</h2><p>Access is restricted to ${config.accessMode === "only_me" ? "the site owner" : "authorized Cloudron team members"}.</p>` +
                `<p><a href="${handoffUrl.replace(/"/g, "&quot;")}" style="display:inline-block;padding:10px 16px;background:#0f766e;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Sign in via ALOHA Studio</a></p>` +
                `</body></html>`
            );
            return null;
          }

          trustedUserHeaders = {
            "x-aloha-cloudron-user": ssoUser.username,
            "x-aloha-cloudron-email": ssoUser.email ?? `${ssoUser.username}@cloudron.local`,
            "x-aloha-cloudron-name": ssoUser.name,
            "x-aloha-cloudron-role": ssoUser.role
          };
        }
      }

      for (const [key, value] of Object.entries(trustedUserHeaders)) {
        if (/[\x00-\x1f\x7f]/.test(value)) {
          res?.sendStatus(403);
          return null;
        }
        // Node's request headers use Latin-1 as a byte container. Lua expects UTF-8.
        if (res) trustedUserHeaders[key] = Buffer.from(value).toString("latin1");
      }
      return trustedUserHeaders;
  }

  private async proxyToOpenResty(
    req: express.Request,
    res: express.Response,
    opts: {
      socketPath: string;
      studioOrigin: string;
      site: SiteConfig;
      previewAuthorized: boolean;
      grant:string;
      trustedUserHeaders: Record<string, string>;
    }
  ): Promise<void> {
    // Remove preview query parameters before passing URL to app
    let targetPath = req.originalUrl || "/";
    if (opts.grant || targetPath.includes("__aloha_preview_token=") || targetPath.includes("aloha_preview=")) {
      const u = new URL(targetPath, "http://localhost");
      u.searchParams.delete("__aloha_preview_token");
      u.searchParams.delete("aloha_preview");
      u.searchParams.delete("__aloha_draft");
      targetPath = `${u.pathname}${u.search}`;
    }

    const draftBase=new URL(opts.site.liveOriginUrl);
    draftBase.pathname=targetPath.split("?")[0];
    const forwardHeaders: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase().replaceAll("_", "-");
      if (this.options.studioAuth.cloudron && (lower === "forwarded" || lower === "x-forwarded-proto")) continue;
      if (lower === "connection" || lower === "accept-encoding" || lower === "content-length" || lower === "x-forwarded-host") {
        continue;
      }
      forwardHeaders[k] = v;
    }
    const prefix = cookiePrefix(opts.previewAuthorized, opts.grant, draftBase.protocol, this.grants);
    forwardHeaders.cookie = appCookieHeader(req.headers.cookie, prefix);
    if (opts.previewAuthorized) {
      delete forwardHeaders.authorization;
      delete forwardHeaders.referer;
      delete forwardHeaders["hx-current-url"];
    }
    if (this.options.studioAuth.cloudron) forwardHeaders["x-forwarded-proto"] = "https";
    forwardHeaders["accept-encoding"] = "identity";
    for (const [k, v] of Object.entries(opts.trustedUserHeaders)) {
      forwardHeaders[k] = v;
    }

    const maxBytes = 10 * 1024 * 1024;
    const tooLarge = () => {
      if (!res.headersSent) res.status(413).set("Connection","close").end("Request too large");
      else res.destroy();
    };
    if (Number(req.headers["content-length"]) > maxBytes) return tooLarge();
    if (req.headers["content-length"]) forwardHeaders["content-length"]=req.headers["content-length"];
    delete forwardHeaders["transfer-encoding"];
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const upstreamReq = http.request(
        {
          socketPath: opts.socketPath,
          agent: false,
          path: targetPath,
          method: req.method,
          headers: forwardHeaders
        },
        (upstreamRes) => {
          const status = upstreamRes.statusCode ?? 502;
          delete upstreamRes.headers["cross-origin-opener-policy"];
          delete upstreamRes.headers["service-worker-allowed"];
          res.set("Cross-Origin-Opener-Policy","unsafe-none");
          if(opts.previewAuthorized) {
            delete upstreamRes.headers["x-frame-options"];
            delete upstreamRes.headers["referrer-policy"];
            res.set("Referrer-Policy","no-referrer");
            delete upstreamRes.headers["content-security-policy"];
            res.set("Content-Security-Policy","sandbox allow-scripts allow-forms allow-same-site-none-cookies; frame-ancestors "+new URL(opts.studioOrigin).origin);
          }
          if (opts.previewAuthorized || opts.site.accessMode !== "public" || status >= 400 || sensitivePage.test(targetPath)) {
            delete upstreamRes.headers["x-robots-tag"];
            res.setHeader("X-Robots-Tag","noindex, nofollow");
          }
          if (this.options.studioAuth.cloudron || this.options.studioAuth.standalone || opts.previewAuthorized) {
            delete upstreamRes.headers["clear-site-data"];
            if (opts.previewAuthorized) {
              delete upstreamRes.headers["cross-origin-resource-policy"];
              for (const name of Object.keys(upstreamRes.headers)) {
                if (name.startsWith("access-control-") || name === "vary") delete upstreamRes.headers[name];
              }
            }
          }
          if (opts.grant || ((this.options.studioAuth.cloudron || this.options.studioAuth.standalone) &&
              (opts.previewAuthorized || opts.site.accessMode !== "public" || sensitivePage.test(targetPath)))) {
            delete upstreamRes.headers["cache-control"];
            delete upstreamRes.headers.etag;
            delete upstreamRes.headers["last-modified"];
            res.set("Cache-Control","private, no-store");

          }
          const cookies = upstreamRes.headers["set-cookie"];
          if (cookies) {
            const appCookies = cookies.map(cookie => cookie.trimStart()).filter(isAppCookie);
            if (appCookies.length) res.append("Set-Cookie", appCookies.map(cookie => appSetCookie(cookie, prefix, this.options.studioAuth.cloudron)));
            delete upstreamRes.headers["set-cookie"];
          }
          const ct = String(upstreamRes.headers["content-type"] ?? "").toLowerCase();
          const disp = String(upstreamRes.headers["content-disposition"] ?? "").toLowerCase();
          const isHtml = ct.includes("text/html") && !disp.includes("attachment");

          if (status >= 500 && !targetPath.startsWith("/__errortest/")) {
            void this.options.selfHeal
              .reportError({
                source: "nginx",
                route: targetPath.split("?")[0] || "/",
                statusCode: status,
                errorClass: `HTTP_${status}`,
                message: `App route ${targetPath.split("?")[0]} returned status ${status}`,
                observeOnly: opts.previewAuthorized
              })
              .catch(() => undefined);
          }

          const rewriteLocation = (value: string | string[] | undefined): string | string[] | undefined => {
            if (!value) return value;
            const host = req.headers.host;
            const secure = host && this.options.studioAuth.detectHttps(req);
            const fix = (loc: string) => {
              // OpenResty can generate absolute HTTP redirects behind TLS.
              // Normalize first, then apply the same origin check as draft links.
              const target = secure && loc.startsWith("http://" + host + "/") ? "https:" + loc.slice(5) : loc;
              return opts.grant ? localLink(target,draftBase,opts.grant,this.options.studioAuth.cloudron) : target;
            };
            return Array.isArray(value) ? value.map(fix) : fix(value);
          };

          if (opts.grant) {
            for (const name of ["hx-redirect","hx-location","hx-push-url","hx-replace-url"]) {
              const value = upstreamRes.headers[name];
              if (typeof value !== "string" || value === "false" || value === "true") continue;
              if (name === "hx-location" && value.trim().startsWith("{")) {
                try {
                  const details = JSON.parse(value);
                  if (typeof details.path === "string") details.path = rewriteLocation(details.path);
                  upstreamRes.headers[name] = JSON.stringify(details);
                } catch { delete upstreamRes.headers[name]; }
              } else upstreamRes.headers[name] = rewriteLocation(value);
            }
          }
          const isSse = ct.includes("text/event-stream");
          const css=Boolean(opts.grant && ct.includes("text/css") && !disp.includes("attachment"));
          if (!isHtml && !css) {
            res.status(status);
            for (const [k, v] of Object.entries(upstreamRes.headers)) {
              const lower = k.toLowerCase();
              if (v !== undefined && lower !== "transfer-encoding") {
                res.setHeader(k, lower === "location" ? (rewriteLocation(v) ?? v) : v);
              }
            }
            if (isSse) {
              res.setHeader("cache-control", "no-cache, no-transform");
              res.setHeader("x-accel-buffering", "no");
              res.setHeader("connection", "keep-alive");
              req.socket.setTimeout(0);
              res.flushHeaders();
              const abortUpstream = () => {
                upstreamReq.destroy();
                done();
              };
              res.once("close", abortUpstream);
              upstreamRes.once("end", () => {
                res.off("close", abortUpstream);
                if (!res.writableEnded) res.end();
                done();
              });
              upstreamRes.on("error", () => {
                res.off("close", abortUpstream);
                if (!res.writableEnded) res.end();
                done();
              });
              upstreamRes.on("data", (chunk: Buffer) => {
                if (!res.writableEnded) {
                  if(!res.write(chunk)){upstreamRes.pause();res.once("drain",()=>upstreamRes.resume());}
                }
              });
              return;
            }
            upstreamRes.on("error", () => { if (!res.writableEnded) res.destroy(); done(); });
            upstreamRes.once("end", done);
            upstreamRes.pipe(res);
            return;
          }

          const htmlChunks: Buffer[] = [];
          let bytes=0;
          upstreamRes.on("error",()=>{if(!res.writableEnded)res.destroy();done()});
          upstreamRes.on("data",(d:Buffer)=>{
            bytes+=d.length;
            if(bytes>maxBytes){
              res.status(502).end("Page exceeds rendering limit");
              upstreamRes.destroy();done();return;
            }
            htmlChunks.push(d);
          });
          upstreamRes.once("end", async () => {
            if(settled)return;
            const rawHtml = Buffer.concat(htmlChunks).toString("utf8");
            if(css){
              res.status(status).type("text/css").send(draftCss(rawHtml,draftBase,opts.grant,this.options.studioAuth.cloudron));
              done();return;
            }
            const isRawOpenResty500 =
              opts.previewAuthorized &&
              status >= 500 &&
              !targetPath.startsWith("/__errortest/") &&
              (rawHtml.includes("<center>openresty</center>") || rawHtml.includes("500 Internal Server Error"));

            if (isRawOpenResty500) {
              let errorTail = "";
              if (this.options.previewErrorLogPath) {
                try {
                  const file=await open(this.options.previewErrorLogPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
                  let logContent="";
                  try{
                    const stat = await file.stat();
                    if (!stat.isFile() || stat.nlink !== 1) throw Error("Invalid preview diagnostics file");
                    const b=Buffer.alloc(16384);
                    const {bytesRead}=await file.read(b,0,b.length,Math.max(0,stat.size-b.length));
                    logContent=b.toString("utf8",0,bytesRead);
                  }finally{await file.close()}
                  // Keep file and line information without request URLs, SQL, tokens or submitted values.
                  const lines = logContent
                    .split(/\r?\n/)
                    .map(line => parseOpenRestyErrorLine(line)?.message)
                    .filter(Boolean)
                    .slice(-8);
                  errorTail = lines.join("\n").slice(-1600);
                } catch {
                  // ignore log read failure
                }
              }
              const esc = (s: string) =>
                s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
              const script = buildPreviewScript(opts.studioOrigin);
              const calmHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Updating preview</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#f7f4ee;color:#1f1d1a;font-family:system-ui,-apple-system,sans-serif;}
    .card{max-width:640px;width:100%;background:#fffdf9;border:1px solid #e6dfd3;border-radius:14px;padding:24px;box-shadow:0 8px 24px rgba(31,29,26,0.06);}
    .badge{display:inline-flex;align-items:center;gap:8px;padding:4px 10px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:12px;font-weight:600;margin-bottom:12px;}
    h1{margin:0 0 8px;font-size:18px;letter-spacing:-0.01em;}
    p{margin:0 0 14px;font-size:13.5px;line-height:1.5;color:#57534e;}
    pre{margin:0;padding:12px;border-radius:8px;background:#151412;color:#fca5a5;font-size:11.5px;line-height:1.45;overflow:auto;max-height:240px;white-space:pre-wrap;word-break:break-word;}
    .meta{margin-top:12px;font-size:12px;color:#78716c;display:flex;justify-content:space-between;align-items:center;gap:10px;}
    button{padding:6px 12px;border-radius:7px;border:1px solid #d6cfc2;background:#fff;color:#1f1d1a;font-size:12px;font-weight:500;cursor:pointer;}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">Retrying preview</div>
    <h1>Waiting for a valid Lua/template build…</h1>
    <p>Your AI CLI is currently editing files, or there is a temporary syntax/runtime error on <code>${esc(targetPath.split("?")[0] || "/")}</code>. This preview will refresh automatically the moment the route returns a valid page.</p>
    ${errorTail ? `<pre>${esc(errorTail)}</pre>` : ""}
    <div class="meta">
      <span>Checking automatically every 2s…</span>
      <button type="button" onclick="location.reload()">Retry now</button>
    </div>
  </div>
  <script>
    setInterval(function() {
      fetch(window.location.href, { cache: "no-store", credentials: "same-origin" })
        .then(function(r) { if (r.status < 500) window.location.reload(); })
        .catch(function() {});
    }, 2000);
  </script>
  ${script}
</body>
</html>`;
              const calmBuf = Buffer.from(calmHtml, "utf8");
              res.status(status);
              res.setHeader("content-type", "text/html; charset=utf-8");
              res.setHeader("cache-control", "no-store");
              res.setHeader("content-length", String(calmBuf.length));
              res.end(calmBuf);
              done();
              return;
            }

            const fragment = !!req.headers["hx-request"] && !/<(?:!doctype|html|head|body)\b/i.test(rawHtml);
            let script = opts.previewAuthorized && !fragment ? buildPreviewScript(opts.studioOrigin, this.options.studioAuth.cloudron) : "";
            if(this.options.eventsDb && status===200 && !opts.previewAuthorized && opts.site.accessMode==="public" &&
              !sensitivePage.test(targetPath) && !/noindex|none/i.test(String(upstreamRes.headers["x-robots-tag"]||"")) &&
              !/<meta\b[^>]*\b(?:noindex|none)\b/i.test(rawHtml)){
              try {
                script += countPage(this.options.eventsDb,req.method,targetPath,req.headers,Date.now(),opts.site.liveOriginUrl,
                  ()=>this.pageNames(this.options.liveRoot?.(),opts.site.publishedCommitSha||""));
              }catch{/* Counting must never interfere with serving a page. */}
            }
            let page = rawHtml;
            if (status === 200 && req.method === "GET" && !req.headers["hx-request"] &&
                (opts.previewAuthorized || opts.site.accessMode === "public") &&
                !req.headers.authorization && !upstreamRes.headers["content-encoding"] &&
                !sensitivePage.test(targetPath)) {
              const cacheable = !opts.previewAuthorized && !req.headers.cookie && !cookies && !targetPath.includes("?") &&
                !/private|no-store|no-cache/i.test(upstreamRes.headers["cache-control"] ?? "");
              try { page = withPageMetadata(rawHtml, opts.site, targetPath, cacheable ? this.metadata : undefined); }
              catch { /* Malformed page metadata must never interrupt a response. */ }
            }
            if (opts.grant) {
              try{page=draftPage(page,draftBase,opts.grant,this.options.studioAuth.cloudron,fragment)}
              catch{res.status(502).end("Unable to prepare this preview.");done();return;}
            }
            const injected = !script ? page : opts.grant && /<head(?:\s[^>]*)?>/i.test(page)
              ? page.replace(/<head(?:\s[^>]*)?>/i, head => head + script)
              : page.includes("</body>")
              ? page.replace("</body>", () => `${script}</body>`)
              : `${page}${script}`;
            const outBuf = Buffer.from(injected, "utf8");

            res.status(status);
            for (const [k, v] of Object.entries(upstreamRes.headers)) {
              const lower = k.toLowerCase();
              if (v !== undefined && lower !== "transfer-encoding" && lower !== "content-length") {
                res.setHeader(k, lower === "location" ? (rewriteLocation(v) ?? v) : v);
              }
            }
            if (opts.previewAuthorized || opts.site.accessMode !== "public" || status >= 400 || sensitivePage.test(targetPath))
              res.setHeader("X-Robots-Tag","noindex, nofollow");
            res.setHeader("content-length", String(outBuf.length));
            res.end(outBuf);
            done();
          });
        }
      );

      upstreamReq.on("error", (err) => {
        if (res.headersSent && !res.writableEnded) res.destroy();
        if (!res.headersSent && !settled) {
          res.status(502).type("html").send(
            `<!doctype html><html><body style="font-family:system-ui;padding:40px"><h2>App starting or unavailable</h2><p>${err.message.replace(/[<>&"]/g, "")}</p></body></html>`
          );
        }
        done();
      });

      const abort=()=>{upstreamReq.destroy();done();};
      res.once("close",abort);
      req.once("aborted",abort);
      req.once("error",abort);
      let received=0;
      req.on("data",(chunk:Buffer)=>{
        if(settled) return;
        received+=chunk.length;
        if(received>maxBytes){tooLarge();abort();return;}
        if(!upstreamReq.write(chunk))req.pause();
      });
      upstreamReq.on("drain",()=>req.resume());
      if(req.readableEnded)upstreamReq.end();
      else req.once("end",()=>{if(!settled)upstreamReq.end();});
    });
  }

  async handleUpgrade(req: http.IncomingMessage, clientSocket: Duplex, head: Buffer): Promise<void> {
    try {
      if (!this.acceptsHost(req)) {
        clientSocket.end("HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\n\r\n");
        return;
      }
      const config = this.options.getSiteConfig();
      const cookies = parseCookies(req.headers.cookie);
      const urlObj = new URL(req.url || "/", "http://localhost");
      const queryToken = urlObj.searchParams.get("__aloha_preview_token");
      const grant = urlObj.searchParams.get("__aloha_draft");
      const cloudron = this.options.studioAuth.cloudron;
      if ((cloudron && queryToken !== null) || grant === "" || queryToken === "" ||
          (grant !== null && queryToken !== null) || urlObj.searchParams.getAll("__aloha_preview_token").length > 1 ||
          urlObj.searchParams.getAll("__aloha_draft").length > 1 ||
          !/^\/(?![\/\\])/.test(req.url || "") || /^\/_studio(?:\/|$)/i.test(urlObj.pathname)) {
        clientSocket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
      }
      const previewToken = queryToken ?? (grant ? this.grants.resolve(grant) : cloudron ? null : cookies.aloha_preview_token);
      const previewClaims = await this.previewClaims(previewToken);
      const previewAuthorized = Boolean(previewClaims);

      let liveInvite: string | undefined;
      const trusted = await this.accessHeaders(req,config,previewClaims,undefined,id => { liveInvite = id; });
      const privateDraft = grant && previewAuthorized && req.headers.origin === "null";
      if (!trusted || (!previewAuthorized && this.comingSoon(config)) || ((grant || queryToken) && !previewAuthorized) ||
          (req.headers.origin && !privateDraft && req.headers.origin !== new URL(config.liveOriginUrl).origin)) {
        clientSocket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
      }
      trusted["x-aloha-client-ip"]=getTrustedClientIp(req);
      trusted["x-aloha-external-proto"]=this.options.studioAuth.detectHttps(req)?"https":"http";
      if (previewAuthorized && this.options.ensurePreview && !await this.options.ensurePreview()) {
        clientSocket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        return;
      }
      const socketPath = previewAuthorized ? this.options.previewSocketPath : this.options.getLiveSocketPath();
      urlObj.searchParams.delete("__aloha_preview_token");
      urlObj.searchParams.delete("__aloha_draft");
      urlObj.searchParams.delete("aloha_preview");
      const targetPath = `${urlObj.pathname}${urlObj.search}`;

      const prefix = cookiePrefix(previewAuthorized, grant, new URL(config.liveOriginUrl).protocol, this.grants);
      const filteredCookie = appCookieHeader(req.headers.cookie, prefix);

      const headerLines: string[] = [`${req.method || "GET"} ${targetPath} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1];
        const lower = name.toLowerCase().replaceAll("_", "-");
        if (lower.startsWith("x-aloha-") || lower === "x-forwarded-host" || lower === "cookie") continue;
        if (cloudron && (lower === "forwarded" || lower === "x-forwarded-proto")) continue;
        if (previewAuthorized && (lower === "authorization" || lower === "referer" || lower === "hx-current-url")) continue;
        headerLines.push(`${name}: ${value}`);
      }
      if (cloudron) headerLines.push("X-Forwarded-Proto: https");
      for(const [key,val] of Object.entries(trusted)) headerLines.push(key+": "+val);
      if (filteredCookie) headerLines.push(`Cookie: ${filteredCookie}`);
      headerLines.push("", "");

      const upstream = net.createConnection({ path: socketPath }, () => {
        upstream.write(headerLines.join("\r\n"));
        if (head && head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      const draftInvite = previewClaims?.sub?.startsWith("invite:") ? previewClaims.sub.slice(7) : undefined;
      const inviteId = draftInvite || liveInvite;
      if (inviteId && this.options.eventsDb) {
        upstream.once("close", this.options.eventsDb.watchInvite(inviteId, draftInvite ? "studio" : "live", () => upstream.destroy()));
      }
      this.upgrades.add(upstream);
      this.requests.set(socketPath, (this.requests.get(socketPath) ?? 0) + 1);
      upstream.once("close", () => {
        this.upgrades.delete(upstream);
        this.requests.set(socketPath, this.requests.get(socketPath)! - 1);
      });
      upstream.on("error", () => {
        if (!clientSocket.destroyed) {
          clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
          clientSocket.destroy();
        }
      });
      clientSocket.on("error", () => upstream.destroy());
      clientSocket.on("close", () => upstream.destroy());
      upstream.on("close", () => {
        if (!clientSocket.destroyed) clientSocket.destroy();
      });
    } catch {
      if (!clientSocket.destroyed) {
        clientSocket.write("HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n");
        clientSocket.destroy();
      }
    }
  }

  async start(): Promise<{ port: number }> {
    if (this.server) return { port: this.boundPort };
    const host = this.options.host ?? "0.0.0.0";
    const port = this.options.port ?? 3001;

    this.server = http.createServer(this.app);
    this.server.on("upgrade", (req, socket, head) => {
      void this.handleUpgrade(req, socket, head);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, host, () => resolve());
    });
    const addr = this.server.address() as AddressInfo;
    this.boundPort = addr.port;
    return { port: this.boundPort };
  }

  async stop(): Promise<void> {
    for (const upstream of this.upgrades) upstream.destroy();
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.boundPort = 0;
    await new Promise<void>((resolve, reject) => {
      srv.close((err) => (err ? reject(err) : resolve()));
      srv.closeAllConnections?.();
    });
  }
}
