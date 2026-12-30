import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { Resvg } from "@resvg/resvg-js";
import type { SiteConfig } from "../shared/types.js";

type Branding = Pick<SiteConfig, "siteName" | "liveOriginUrl">;
type Element = DefaultTreeAdapterMap["element"];
const displayName = (site: Branding) => {
  const name = clean(site.siteName).slice(0, 100);
  return !name || /^(my aloha (app|site)|aloha studio)$/i.test(name)
    ? new URL(site.liveOriginUrl).hostname
    : name;
};
const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
const clean = (s: string) =>
  tidy(s)
    .replace(/[·•;]+/g, ",")
    .replace(/\s+,/g, ",");
const attr = (e: Element, name: string) => e.attrs.find((a) => a.name === name)?.value || "";
function textOf(element: Element): string {
  const queue = [...element.childNodes].reverse();
  let value = "";
  while (queue.length && value.length < 500) {
    const node = queue.pop()!;
    if (node.nodeName === "#text" && "value" in node) value += node.value.slice(0, 500);
    else if (
      "tagName" in node &&
      /^(span|strong|em|b|i|a|small|br|mark|time|abbr|sup|sub)$/.test(node.tagName)
    ) {
      if (node.tagName === "br") value += " ";
      queue.push(...node.childNodes.slice(0, 128).reverse());
    }
  }
  return clean(value);
}

// Only configured public identity goes into the fallback artwork. No request
// parameters, cookies, page contents or preview text are retained in this cache.
export const sharePath = (site: Branding) =>
  "/__aloha/share-" +
  createHash("sha256")
    .update(JSON.stringify([site.liveOriginUrl, site.siteName]))
    .digest("hex")
    .slice(0, 20) +
  ".png";
let last: { key: string; png: Buffer } | undefined;
export function shareImage(site: Branding) {
  const key = sharePath(site);
  if (last?.key === key) return last.png;
  const host = new URL(site.liveOriginUrl).hostname;
  const seed = createHash("sha256").update(key).digest();
  const [paper, ink, paint] = [
    ["#f4ead6", "#242f35", "#bf431d"],
    ["#e6ead9", "#133830", "#367356"],
    ["#eceafa", "#2f2450", "#6e4ac5"],
    ["#f7e9ed", "#501827", "#a82e50"],
    ["#e7eff6", "#122e50", "#2855ac"],
  ][seed[0] % 5];
  const name = displayName(site);
  const lines: string[] = [];
  for (const word of name.split(" ")) {
    const prev = lines.at(-1);
    if (prev && prev.length + word.length < 17) lines[lines.length - 1] += " " + word;
    else lines.push(word);
  }
  if (lines.length > 4) lines[3] += "…";
  const rows = lines.slice(0, 4);
  const size = Math.min(108, Math.floor(745 / Math.max(...rows.map((l) => l.length))));
  // Draw the site's own line pattern rather than storing or fetching a template.
  const count = 7 + (seed[3] % 13);
  const shapes = Array.from({ length: count }, (_, i) => {
    const offset = (i * 420) / count;
    const stroke = i === 0 || i === count - 1 ? ink : paint;
    const width = Math.max(6, 240 / count);
    const d =
      seed[2] % 3 === 0
        ? `M${800 + offset} -20 Q ${1310 - offset} 190 ${950 + offset} 335 T ${1140 - offset * 0.35} 660`
        : seed[2] % 3 === 1
          ? `M${1000 + offset} -20 C ${460 + offset} 170 ${1460 + offset} 440 ${725 + offset} 680`
          : `M${825 + offset} -20 V ${140 + offset * 0.3} L${1210 - offset * 0.9} ${300 + offset * 0.48} V680`;
    return `<path fill="none" stroke="${stroke}" stroke-width="${width}" d="${d}"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
    <rect width="1200" height="630" fill="${paper}"/>${shapes}
    <g fill="${ink}" font-family="Inter" font-weight="650">
    ${rows.map((row, i) => `<text x="60" y="${295 + (i - (rows.length - 1) / 2) * size * 1.08}" font-size="${size}" letter-spacing="-1">${escape(row)}</text>`).join("")}
    <text x="65" y="560" font-size="28">${escape(host.slice(0, 42))}</text></g></svg>`;
  const png = new Resvg(svg, {
    font: {
      loadSystemFonts: false,
      fontFiles: [fileURLToPath(new URL("../../vendor/inter/Inter-Latin-650.ttf", import.meta.url))],
    },
  })
    .render()
    .asPng();
  last = { key, png };
  return png;
}

type HeadPatch = { start: number; end: number; html: string };
function applyPatches(html: string, patches: HeadPatch[]) {
  for (const p of patches) html = html.slice(0, p.start) + p.html + html.slice(p.end);
  return html;
}

// Per-router cache of small head edits for anonymous, public documents.
// The key includes the entire source digest. No response bodies are retained.
export class MetadataCache extends Map<string, HeadPatch[]> {
  remember(key: string, patches: HeadPatch[]) {
    if (patches.length > 64 || patches.reduce((n, p) => n + p.html.length, 0) > 16_384) return;
    if (this.size >= 64) this.delete(this.keys().next().value!);
    this.set(key, patches);
  }
}

export function withPageMetadata(html: string, site: Branding, target: string, cache?: MetadataCache): string {
  if (html.length > 1_000_000 || !/<head[\s>]/i.test(html)) return html;
  const origin = new URL(site.liveOriginUrl).origin;
  if (!URL.canParse(target, origin)) return html;
  const page = new URL(target, origin);
  if (page.origin !== origin || page.pathname.startsWith("//")) return html;
  const canonical = origin + page.pathname;
  const identity = cache && createHash("sha256")
    .update(JSON.stringify([canonical, site.liveOriginUrl, site.siteName])).update(html).digest("hex");
  const stored = identity && cache?.get(identity);
  if (stored) return applyPatches(html, stored);
  const root = parse(html, { sourceCodeLocationInfo: true });
  const elements: Element[] = [];
  const stack: DefaultTreeAdapterMap["node"][] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if ("tagName" in n) {
      if (
        /^(script|style|template|noscript|form|nav|footer|aside|dialog|svg)$/.test(n.tagName) ||
        n.attrs.some((a) => a.name === "hidden") ||
        attr(n, "aria-hidden") === "true"
      )
        continue;
      elements.push(n);
    }
    if ("childNodes" in n) for (let i = n.childNodes.length - 1; i >= 0; i--) stack.push(n.childNodes[i]);
  }
  const head = elements.find((e) => e.tagName === "head");
  const end = head?.sourceCodeLocation?.endTag?.startOffset;
  if (!head || end === undefined) return html;
  const meta = new Map<string, string>();
  let authoredCanonical = "";
  const empty = new Map<string, Element>();
  const patches: HeadPatch[] = [];
  let title = "",
    titleEl: Element | undefined;
  for (const n of head.childNodes) {
    if (!("tagName" in n)) continue;
    if (n.tagName === "title") {
      titleEl = n;
      title = textOf(n);
    }
    if (n.tagName === "link" && attr(n, "rel").toLowerCase() === "canonical") {
      const raw = attr(n, "href");
      const url = new URL(URL.canParse(raw, canonical) ? raw : canonical, canonical);
      authoredCanonical = /^https?:$/.test(url.protocol) ? url.href : canonical;
      const loc = n.sourceCodeLocation;
      if (loc && raw !== authoredCanonical)
        patches.push({
          start: loc.startOffset,
          end: loc.endOffset,
          html: `<link rel="canonical" href="${escape(authoredCanonical)}">`,
        });
    }
    if (n.tagName !== "meta") continue;
    const key = (attr(n, "name") || attr(n, "property")).toLowerCase();
    let value = tidy(attr(n, "content"));
    if (["og:image", "twitter:image", "og:url"].includes(key) && value) {
      const loc = n.sourceCodeLocation?.attrs?.content;
      const url = URL.canParse(value, canonical) ? new URL(value, canonical) : undefined;
      if (!url || !/^https?:$/.test(url.protocol)) value = "";
      else if (loc && url.origin === origin && !/^https?:\/\//i.test(value)) {
        value = url.href;
        patches.push({ start: loc.startOffset, end: loc.endOffset, html: `content="${escape(value)}"` });
      }
    }
    if (!value) empty.set(key, n);
    else if (!meta.has(key)) meta.set(key, value);
  }
  if (/\b(noindex|none)\b/i.test(meta.get("robots") || "")) return html;
  const additions: string[] = [];
  const heading = elements.find((e) => e.tagName === "h1");
  const headline = heading && textOf(heading);
  const brand = displayName(site);
  if (
    !title ||
    (headline && (title === brand || /^(home|startseite|index|untitled)(?: [|·-] .+)?$/i.test(title)))
  ) {
    title = headline && headline !== brand ? [headline, brand].filter(Boolean).join(" | ") : brand;
    const tag = "<title>" + escape(title) + "</title>";
    const loc = titleEl?.sourceCodeLocation;
    if (loc) patches.push({ start: loc.startOffset, end: loc.endOffset, html: tag });
    else additions.push(tag);
  }
  const intro = elements
    .filter((e) => e.tagName === "p")
    .slice(0, 12)
    .map(textOf)
    .find((s) => s.length >= 30);
  const description = meta.get("description") || (intro || headline || title).slice(0, 160);
  const featured = elements.find(
    (n) =>
      n.tagName === "img" &&
      n.attrs.some((a) => a.name === "data-share") &&
      /^\/static\/[a-z0-9_/-][a-z0-9_./-]*\.(?:png|jpe?g|webp)$/i.test(attr(n, "src")) &&
      !attr(n, "src").includes(".."),
  );
  const image =
    meta.get("og:image") ||
    meta.get("twitter:image") ||
    (featured && origin + attr(featured, "src")) ||
    origin + sharePath(site);
  if (!authoredCanonical) additions.push(`<link rel="canonical" href="${escape(canonical)}">`);
  const pairs: Record<string, string> = {
    description,
    "og:type": "website",
    "og:site_name": brand,
    "og:url": authoredCanonical ? new URL(authoredCanonical, canonical).href : canonical,
    "og:title": title,
    "og:description": description,
    "og:image": image,
    "twitter:card": "summary_large_image",
    "twitter:title": meta.get("og:title") || title,
    "twitter:description": meta.get("og:description") || description,
    "twitter:image": image,
  };
  if (featured && image === origin + attr(featured, "src"))
    Object.assign(pairs, {
      "og:image:alt": attr(featured, "alt"),
      "twitter:image:alt": attr(featured, "alt"),
    });
  if (image === origin + sharePath(site))
    Object.assign(pairs, {
      "og:image:width": "1200",
      "og:image:height": "630",
      "og:image:alt": brand,
      "twitter:image:alt": brand,
    });
  for (const [key, value] of Object.entries(pairs)) {
    if (meta.has(key) || !value) continue;
    const tag = `<meta ${key.startsWith("og:") ? "property" : "name"}="${key}" content="${escape(value)}">`;
    const loc = empty.get(key)?.sourceCodeLocation;
    if (loc) patches.push({ start: loc.startOffset, end: loc.endOffset, html: tag });
    else additions.push(tag);
  }
  patches.push({ start: end, end, html: additions.join("\n") });
  patches.sort((a, b) => b.start - a.start);
  if (identity) cache?.remember(identity, patches);
  return applyPatches(html, patches);
}
