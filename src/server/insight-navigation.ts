import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { IncomingHttpHeaders } from "node:http";
export const remainder = "Other public pages";
export function publicPage(p: unknown): p is string {
  return (
    typeof p === "string" &&
    p.length <= 120 &&
    /^\/(?:[a-z][a-z0-9_-]*\/)*(?:[a-z][a-z0-9_-]*(?:\.html)?)?$/.test(p) &&
    !/\/(?:admin|api|users?|members?|profile|account|auth|password|invite|reset|login|logout|uploads|private|token|checkout|settings|orders?|patients?|dashboard|health|oauth|tickets?|messages?)(?:[\/._-]|$)/i.test(
      p,
    ) &&
    !/[0-9]{5,}|[a-f0-9]{16,}/i.test(p)
  );
}
export function excluded(path: string, rules: string[]) {
  return rules.some((r) =>
    r.endsWith("/*") ? path === r.slice(0, -2) || path.startsWith(r.slice(0, -1)) : r === path,
  );
}
// Only label paths from fixed published routes. Never learn page names from requests.
export function pathIndex() {
  let last = "",
    fixed = new Set<string>(["/"]);
  return (root: string | undefined, version: string) => {
    if (!root || !version) return new Set(["/"]);
    if (last === version) return fixed;
    const next = new Set(["/"]);
    const file = join(root, "app.lua");
    try {
      const s = lstatSync(file);
      if (s.isFile() && s.size <= 1024 * 1024) {
        for (const match of readFileSync(file, "utf8").matchAll(
          /\bapp:(?:get|match)\s*\(\s*(?:["'][\w.-]{1,120}["']\s*,\s*)?["']([^"'\n]{1,120})["']/g,
        )) {
          if (next.size >= 512) break;
          if (publicPage(match[1])) next.add(match[1]);
        }
      }
      const stat = join(root, "static"),
        dir = join(stat, "journal");
      if (lstatSync(stat).isDirectory() && lstatSync(dir).isDirectory()) {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (next.size >= 512) break;
          const name = "/static/journal/" + entry.name;
          if (entry.isFile() && name.endsWith(".html") && publicPage(name)) next.add(name);
        }
      }
    } catch {
      /* No published journal or app file. */
    }
    last = version;
    return (fixed = next);
  };
}
export function optedOut(h: IncomingHttpHeaders) {
  return (
    h.dnt === "1" ||
    h["sec-gpc"] === "1" ||
    h.authorization ||
    h["hx-request"] ||
    h.purpose ||
    h["sec-purpose"] ||
    /bot\b|spider|crawler|headless|preview|monitor|curl\//i.test(h["user-agent"] || "")
  );
}

export type Funnel = { id: string; steps: string[] };
export function buildFunnels(
  input: unknown,
  old: Funnel[],
  rules: string[],
  enabled: boolean,
  whole: boolean,
  paths: string[],
) {
  if (!Array.isArray(input) || input.length > 5) throw Error("Choose up to five funnels.");
  const seen = new Set<string>();
  return input.map((steps) => {
    if (
      !enabled ||
      !Array.isArray(steps) ||
      steps.length < 2 ||
      steps.length > 6 ||
      new Set(steps).size !== steps.length ||
      steps.some((p) => !publicPage(p) || excluded(p, rules) || (!whole && !paths.includes(p)))
    )
      throw Error("Use two to six different, included public paths per funnel.");
    const key = steps.join(" ");
    if (seen.has(key)) throw Error("Remove the duplicate funnel.");
    seen.add(key);
    return old.find((f) => f.steps.join(" ") === key) ?? { steps, id: randomBytes(8).toString("hex") };
  });
}

// Each id belongs to a site-wide funnel definition and is identical for every browser.
// No identifiers, URL, referrer or visitor timestamp travel with a step.
export function funnelScript(funnels: Funnel[], path: string) {
  const hits = funnels.flatMap((f) => (f.steps.includes(path) ? [[f.id, f.steps.indexOf(path)]] : []));
  if (!hits.length) return "";
  return `<script data-aloha-funnel>
  (function(){
    if(navigator.globalPrivacyControl||navigator.doNotTrack==="1"||self!==top)return;
    for(const [id,step] of ${JSON.stringify(hits)})try{
      const key="aloha.funnel."+id;
      if(Number(sessionStorage.getItem(key)||0)!==step)continue;
      sessionStorage.setItem(key,String(step+1));
      fetch("/__aloha/step",{method:"POST",credentials:"omit",referrerPolicy:"no-referrer",keepalive:true,
        headers:{"Content-Type":"application/json","X-Aloha-Funnel":"1"},body:JSON.stringify({id,step})}).catch(()=>{});
    }catch{}
  })();
  </script>`;
}
