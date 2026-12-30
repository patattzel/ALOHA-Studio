import {schemaReference} from "../table-transfer.js";
import { schemaHints } from "./migration-schema.js";
import { presentationStyles, migrationStyles } from "./migration-styles.js";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { fromBufferPromise, type Entry } from "yauzl";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { bundledInter, mediaExtension, mediaLimit, readMedia, type MediaFile } from "./migration-media.js";
import { maxReference, rehearsalDecision, reviewedSource, type ExternalLink, type FormProtection, type SourceReport } from "../../shared/migration.js";
import { ssrfSafeFetch } from "../security/ssrf.js";
import { playerProviders, videoPlayer } from "../../shared/video-player.js";

const MiB = 1024 * 1024;

const clean = (s: string) =>
  s
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\s]+/gu, " ")
    .trim()
    .replace(/(?:https?:\/\/|www\.)\S+/gi, "[link]")
    .replace(/\b(?:bearer|password|secret|token|api[_-]?key)\b["'\s:=]+[^\s,;]{3,}/gi, "[redacted]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|AIza|AKIA)[\w-]{12,}/g, "[redacted]");
// Read only a literal brand from the checked layout. Never execute imported templates.
export function migrationBrand(layout: string): string | undefined {
  // EtLua directives would implicitly close the head in an HTML parser.
  // Mark them as comments, including inside attributes where we reject them.
  if (layout.length > 256_000) return;
  const literal = layout.replace(/<%[\s\S]*?%>/g, "<!--dynamic-->");
  const head = parse(literal).childNodes.find(n => "tagName" in n && n.tagName === "html");
  if (!head || !("tagName" in head)) return;
  const section = head.childNodes.find(n => "tagName" in n && n.tagName === "head");
  if (!section || !("tagName" in section)) return;
  const brands = section.childNodes.flatMap(n =>
    "tagName" in n && n.tagName === "meta" && n.attrs.some(a => a.name === "property" && a.value === "og:site_name")
      ? [n.attrs.find(a => a.name === "content")?.value || ""] : []);
  if (brands.length !== 1) return;
  const value = brands[0].trim();
  if (value.length > 80 || clean(value) !== value || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .&+'’()–-]+$/u.test(value)) return;
  return value;
}

const allowed =
  /\.(?:html?|xhtml|etlua|shtml|ejs|erb|pug|hbs|mustache|njk|twig|php|aspx?|jsp|liquid|vue|svelte|astro|[jt]sx|mdx?|rst|txt|css|scss|less|xml|json)$/i;
const excluded =
  /(^|\/)(?:\.|__MACOSX\/|node_modules\/|vendor\/|storage\/|cache\/|logs?\/|backups?\/|wp-config|(?:package(?:-lock)?|composer|tsconfig|settings|users?)\.json$|config[./]|credential|secret|id_rsa|password|robots\.txt$|(?:README|CONTRIBUTING|CHANGELOG|SECURITY|LICENSE)\.(?:md|txt)$|AGENTS\.|CLAUDE\.|GEMINI\.)/i;
const themeFile = /(?:^|\/)tailwind\.config\.[cm]?[jt]s$/i;
const styleFile = /\.(?:[sl]?css|less)$/i;
type Source = { name: string; text: string };

// CMS exports often mix page text and user records. Only traverse page collections
// and project known editorial fields. Never stringify arbitrary JSON into a prompt.
function editorialText(text: string) {
  const pending: unknown[] = [];
  try {
    pending.push(JSON.parse(text));
  } catch {
    return "";
  }
  const visible: string[] = [];
  while (pending.length && visible.length < 250) {
    const item = pending.pop();
    if (Array.isArray(item)) {
      for (let i = Math.min(249, item.length - 1); i >= 0; i--) pending.push(item[i]);
    } else if (item && typeof item === "object") {
      for (const [key, value] of Object.entries(item)) {
        if (/^(pages|posts|entries|data|sections|blocks|items|children|attributes)$/i.test(key))
          pending.push(value);
        if (
          !/^(title|headline|heading|subtitle|description|excerpt|slug|text|body|content|caption|label)$/i.test(
            key,
          )
        )
          continue;
        if (typeof value === "string") visible.push(value);
        if (value && typeof value === "object") {
          if ("rendered" in value && typeof value.rendered === "string") visible.push(value.rendered);
          else pending.push(value);
        }
      }
    }
  }
  return visible.join("\n").slice(0, 256 * 1024);
}

function markup(name: string, text: string) {
  if (/\.json$/i.test(name)) text = editorialText(text);
  if (/\.xml$/i.test(name) && /<wp:wxr_version>/i.test(text)) {
    const excerpts: string[] = [];
    for (const item of text.split(/<item>/i).slice(1, 251)) {
      const page = item.split("</item>", 1)[0];
      if (
        !/<wp:post_type>(?:<!\[CDATA\[)?(?:page|post)\b/i.test(page) ||
        !/<wp:status>(?:<!\[CDATA\[)?publish\b/i.test(page)
      )
        continue;
      for (const key of ["title", "content:encoded"]) {
        const start = page.indexOf("<" + key + ">");
        if (start < 0) continue;
        const body = page.slice(start + key.length + 2).split("</" + key + ">", 1)[0];
        excerpts.push(body.replace(/^<!\[CDATA\[|\]\]>$/g, ""));
      }
    }
    text = excerpts.join("\n");
  }
  // Drop server-side template code, including an unclosed final block.
  return text.replace(/<\?[\s\S]*?(?:\?>|$)|<%[\s\S]*?(?:%>|$)/g, " ");
}

// Read only complete string literals used by a visible href or player src.
// The same validation applies to resolved and ordinary HTML attributes.
function astroDestinations(header: string) {
  const literals = new Map<string, string>();
  for (const line of header.split("\n")) {
    const match = line.trim().match(/^const\s+([A-Za-z_$][\w$]{0,79})\s*=\s*(["'])(https:\/\/[^\s"'<>]{1,342})\2;?$/);
    if (match && literals.size < 128) literals.set(match[1], match[3]);
  }
  return literals;
}

// Reviewable anchor destinations only. Never follow these to gather content.
function anchorLink(href: string, node: DefaultTreeAdapterMap["element"]): ExternalLink | undefined {
  if (href.length > 350) return;
  if (videoPlayer(href)) return;
  if (!playerProviders.some(p => p.watch.test(href)) && !/^https:\/\/(?:[a-z\d-]+\.)+[a-z]{2,}(?:\/[a-z\d._~/-]*)?$/i.test(href)) return;
  if (
    /\.(?:local|internal|localhost|lan|home|onion)(?:\/|$)|\b(?:token|secret|password|reset|invite|auth|login|logout|unsubscribe)\b/i.test(
      href,
    ) ||
    clean(href.slice(8).replace(/^www\./i, "")).includes("[redacted]")
  )
    return;
  const queue: DefaultTreeAdapterMap["node"][] = [node];
  for (let i = 0; i < 80 && queue.length; i++) {
    const part = queue.pop()!;
    if (
      "tagName" in part &&
      (/^(svg|style|script|template|noscript)$/i.test(part.tagName) ||
        part.attrs.some((a) => a.name === "hidden" || (a.name === "aria-hidden" && a.value === "true")))
    )
      continue;
    if ("value" in part) {
      const label = clean(part.value).slice(0, 120);
      if (label && !/[{}]/.test(label)) return { label, url: href };
    }
    if ("childNodes" in part) queue.push(...part.childNodes.slice(0, 80).reverse());
  }
}

// Collect declarative presentation hints, never expressions, class lists from
// arbitrary components, URLs or arbitrary CSS values. Keep their source order.
const layoutTags = /^(?:header|nav|main|section|footer|article|aside|h[1-6]|p|a|span|img|button|body|div|ul|li|ol|table|thead|tbody|tr|th|td|form|input|select|textarea|label|figure|details|summary|blockquote|picture|video|hr|svg)$/;
const utility = /^(?:(?:sm|md|lg|xl|2xl|hover|focus|dark):){0,2}(?:container|hidden|block|inline(?:-flex|-block)?|flex|grid|relative|absolute|sticky|fixed|italic|uppercase|lowercase|underline|border-collapse|list-disc|list-inside|list-outside|sr-only|(?:min-|max-)?[wh]-(?:\d+(?:\.\d+)?(?:\/\d+)?|auto|screen|full|fit|prose|[2-9]?xl|xs|sm|md|lg)|grid-cols-\[minmax\(0,\dfr\)_minmax\(0,\dfr\)\]|grid-cols-\[\d+(?:\.\d+)?fr_\d+(?:\.\d+)?fr\]|(?:flex|grid|col|space|bg|from|via|to|text|font|items|justify|self|gap|[pm][trblxy]?|rounded|shadow|opacity|object|leading|tracking|border|divide|ring|inset|top|bottom|left|right|z|overflow|aspect|backdrop|transition|duration|scale)(?:-[a-z0-9./-]+)?)$/;
function visualClasses(raw: string): string {
  return raw.slice(0, 1024).split(/\s+/)
    .filter((token) => token.length <= 56 && utility.test(token) && !/secret|password|token|credential|api-key/i.test(token))
    .slice(0, 24).join(" ").slice(0, 260);
}

// Read static utilities around Astro interpolations. Only choose a conditional
// branch for a simple boolean prop with a declared default. Never evaluate JS.
function astroClasses(html: string, header: string): string {
  const defaults = new Map<string, boolean>();
  for (const props of header.matchAll(/\bconst\s*\{([^{}]{1,1600})\}\s*=\s*Astro\.props\b/g)) {
    for (const field of props[1].split(",")) {
      const match = field.trim().match(/^([\w$]+)\s*=\s*(true|false)$/);
      if (match) defaults.set(match[1], match[2] === "true");
    }
  }
  return html.replace(/(\sclass\s*=\s*)\{\s*`([^`]{1,1024})`\s*\}/g, (_, prefix, template: string) => {
    const literal = template.replace(/\$\{([^{}]*)\}/g, (_, expr: string) => {
      const choice = expr.trim().match(/^([\w$]+)\s*\?\s*['"]([^'"]*)['"]\s*:\s*['"]([^'"]*)['"]$/);
      if (!choice || !defaults.has(choice[1])) return " ";
      return defaults.get(choice[1]) ? choice[2] : choice[3];
    });
    return prefix + '"' + (/[{}$]/.test(literal) ? "" : visualClasses(literal)) + '"';
  });
}

function extract(source: Source) {
  const externalLinks: ExternalLink[] = [];
  const { name, text } = source;
  const links = new Set<string>(),
    sheets = new Set<string>(),
    colors = new Set<string>();
  const lines: string[] = [];
  const layout = new Set<string>();
  let contactComponent = false, usesLayout = false, usesCrumbs = false, usesSeo = false;
  let schemas: string[] = [];
  const order: number[] = [];
  const refs = new Set<string>();
  const protections: FormProtection[] = [];
  let scrollTable = false, gate = false;
  const postGateLinks = new Set<string>();
  let hasPublicLink = false;
  const inheritHeading: string[] = [];
  const footerSpacing: string[] = [];
  const mediaRef = (raw: string) => {
    const path = raw.split(/[?#]/, 1)[0].trim();
    if (refs.size < 24 && mediaExtension.test(path) && /^(?!\/\/)[\w./% -]{1,180}$/.test(path))
      refs.add(path);
  };
  // Share only local image paths. Do not copy raw head markup or metadata scripts.
  function shareImage(raw: string, label = "Social image") {
    if (/^\/(?!\/)[\w./ -]{1,170}\.(?:png|jpe?g|webp|avif)$/i.test(raw) && !raw.includes("..")) {
      mediaRef(raw);
      if (refs.has(raw)) lines.push(label + ": " + raw);
    }
  }
  const styles: string[] = [];
  let forms = 0,
    title = "",
    heading = "";
  function style(css: string) {
    for (const m of css.matchAll(/url\(\s*["']?([^"'()\s]{1,220})/gi)) mediaRef(m[1]);
    for (const match of css.matchAll(/#(?:[\da-f]{6}|[\da-f]{3})\b/gi)) {
      if (colors.size >= 20) break;
      colors.add(match[0].toLowerCase());
    }
    // Record a limited layout fingerprint without CSS imports, URLs or arbitrary rules.
    if (styles.length < 24) {
      let count = 0;
      for (const pair of css.matchAll(/([.#]?[a-z][\w-]{0,40})\s*\{([^{}]{1,1000})\}/gi)) {
        const layout = pair[2]
          .split(";")
          .map((s) => s.trim())
          .filter(
            (s) =>
              /^(?:display|gap|font-size|font-weight|font-style|line-height|text-align|padding|margin|color|background-color|border(?:-(?:left|right|top|bottom|radius))?|box-shadow|opacity|object-fit|min-height|max-width|grid-template-columns|flex-direction)\s*:\s*[\w.%# ()-]{1,64}$/i.test(
                s,
              ) && !/url\s*\(/i.test(s),
          );
        if (layout.length) styles.push(pair[1] + ": " + layout.join(", "));
        if (++count === 24) break;
      }
    }
    const font = css.match(/font-family\s*:\s*([^;{}]{1,100})/i);
    if (font && styles.length < 24) styles.push("Font " + clean(font[1]));
  }
  if (themeFile.test(name)) {
    // Literal theme tokens only. Never import or evaluate the configuration module.
    for (const item of text.matchAll(/['"]?([\w-]{1,48})['"]?\s*:\s*['"](#[a-f\d]{3,8})['"]/gi))
      if (styles.length < 32) styles.push(item[1] + " " + item[2]);
    for (const item of text.matchAll(/['"]?([\w-]{1,48})['"]?\s*:\s*['"]url\(['"]?([\/\w.-]{1,160})/gi)) {
      mediaRef(item[2]);
      if (refs.has(item[2]) && styles.length < 40) styles.push("bg-" + item[1] + " " + item[2]);
    }
    const font = text.match(/\bsans\s*:\s*\[\s*['"]([\w -]{1,48})['"]/);
    if (font) styles.push("Font " + font[1]);
  } else if (styleFile.test(name)) style(text);
  else if (/\.(?:mdx?|rst|txt)$/i.test(name)) lines.push(clean(text.replace(/```[\s\S]*?```/g, " ")));
  else {
    let html = markup(name, text);
    let frontmatter: string | undefined;
    let destinations: Map<string, string> | undefined;
    const destination = (raw: string) => {
      const key = raw.match(/^\{([A-Za-z_$][\w$]{0,79})\}$/)?.[1];
      return key ? destinations?.get(key) ?? "" : raw;
    };
    if (/\.astro$/i.test(name)) {
      const header = html.match(/^\s*---\s*\n([\s\S]*?)\n---[ \t]*\r?\n/);
      if (header) {
        title = clean(header[1].match(/\bconst\s+title\s*=\s*["']([^"'\n]{1,160})["']/)?.[1] || "");
        if (title) lines.push("Title: " + title);
        // Read only literal, public presentation fields. Do not execute modules or
        // expose arbitrary variables and server-side settings to the builder.
        const description = header[1].match(/\bconst\s+description\s*=\s*(["'])([^\n]{1,320}?)\1/)?.[2];
        if (description) lines.push("Description: " + clean(description));
        if (/(?:^|\/)seo\.astro$/i.test(name)) {
          const fallback = header[1].match(/\bimage\s*=\s*(['"])(\/[^'"\n]{1,180})\1\s*[,}]/);
          if (fallback) shareImage(fallback[2], "Default social image");
        }
        const nav = header[1].match(/\bconst\s+navItems\s*=\s*\[([^\]]{1,5000})\]/)?.[1] || "";
        for (const item of nav.matchAll(
          /label:\s*["']([^"'\n]{1,100})["'],\s*href:\s*["'](\/(?!\/)[\w/-]{0,120})["']/g,
        )) {
          links.add(item[2]);
          lines.push("Navigation: " + clean(item[1]) + " → " + item[2]);
        }
        frontmatter = header[1];
        if (/<Breadcrumbs?\b/i.test(html.slice(header[0].length))) {
          const crumbs = header[1].match(/\bconst\s+breadcrumbs\s*=\s*\[([^\]]{1,4000})\]/i)?.[1] ?? "";
          for (const item of crumbs.matchAll(/label:\s*["']([^"'\n]{1,100})["'],\s*href:\s*["'](\/(?!\/)[\w/-]{0,120})["']/g))
            lines.push("Breadcrumb: " + clean(item[1]) + " → " + item[2]);
        }
        const faq = header[1].match(/\bconst\s+faqs\s*=\s*\[([^\]]{1,10000})\]/)?.[1] || "";
        for (const item of faq.matchAll(/question:\s*"([^"\n]{1,320})",\s*answer:\s*"([^"\n]{1,1600})"/g))
          lines.push("FAQ: " + clean(item[1]) + " " + clean(item[2]));
        destinations = astroDestinations(header[1]);
        html = html.slice(header[0].length);
      }
      html = astroClasses(html, header?.[1] ?? "");
      const route = name.match(/(?:^|\/)pages\/([\w/-]+)\.astro$/i);
      if (route) lines.unshift("Route /" + route[1].replace(/(^|\/)index$/, ""));
    }
    const entry = name.match(/(?:^|\/)public\/(?:([\w/-]+)\/)?index\.(?:html?|php)$/i);
    if (entry) lines.unshift("Route /" + (entry[1] ? entry[1]+"/" : ""));
    contactComponent = /<ContactForm\b/i.test(html);
    usesLayout = /<Layout\b/i.test(html);
    usesCrumbs = /<Breadcrumbs?\b/i.test(html);
    usesSeo = /<Seo\b/i.test(html);
    schemas = schemaHints(html,frontmatter);
    lines.push(...schemas);
    const root = parse(html);
    type Node = DefaultTreeAdapterMap["node"];
    const stack: [Node, string, number, FormProtection?][] = [[root, "", 0]];
    while (stack.length) {
      const [node, parent, depth, form] = stack.pop()!;
      if ("value" in node) {
        if (parent === "textarea") continue;
        if (parent === "style") {
          style(node.value);
          continue;
        }
        const content = clean(node.value);
        if (!content) continue;
        // Only include markup text from component files, not module-level source.
        if (/\.(?:[jt]sx|vue|svelte|astro)$/i.test(name) && (parent === "body" || /[{}]/.test(content)))
          continue;
        if (parent === "title") title ||= content;
        if (parent === "h1") heading ||= content;
        if (lines.length < 500)
          lines.push(/^(h[1-6]|button|label|a|title)$/.test(parent) ? parent + ": " + content : content);
      }
      if (!("childNodes" in node)) continue;
      const tag = "tagName" in node ? node.tagName : "";
      if ("attrs" in node) {
        const attr = (key: string) => node.attrs.find((a) => a.name === key)?.value ?? "";
        // Inspect only recognized field names, never hidden values. The normal
        // traversal skips aria-hidden wrappers, so inspect their inputs here.
        const offscreen = attr("aria-hidden") === "true";
        if (form && (tag === "input" || offscreen)) {
          for (const input of tag === "input" ? [node] : node.childNodes) {
            if (!("tagName" in input) || input.tagName !== "input" ||
                input.attrs.some(a=>a.name==="disabled" || a.name==="form")) continue;
            const field = (key:string) => input.attrs.find(a=>a.name===key)?.value ?? "";
            const fieldName = field("name");
            if (!form.timing && field("type").toLowerCase()==="hidden" &&
                /^_?(?:form[-_]?(?:start(?:ed)?(?:[-_]?(?:at|ms|time|timestamp))?|(?:loaded|rendered)[-_]?at|time|timestamp|ts)|(?:hp|honeypot)[-_]?(?:start|time|timestamp))$/i.test(fieldName)) {
              form.timing = fieldName;
              lines.push("Hidden timing field " + fieldName);
            }
            if (form.trap || !offscreen || field("tabindex")!=="-1" || !/^(text|url)$/i.test(field("type") || "text") ||
                !/^(website|honey[-_]?pot|bot[-_]?check|company[-_]?url)$/i.test(fieldName)) continue;
            form.trap = fieldName;
            if (form.timing) form.timingFirst = true;
            const id = field("id") || fieldName;
            const label = node.childNodes.find(c => "tagName" in c && c.tagName === "label" &&
              c.attrs.some(a=>a.name==="for" && a.value===id));
            const text = label && "childNodes" in label && label.childNodes.find(c=>"value" in c);
            if (text && "value" in text && /^[\p{L} .-]{1,60}$/u.test(text.value)) form.label = clean(text.value);
            lines.push("Spam trap: offscreen empty "+fieldName+" field, tabindex -1, aria-hidden, autocomplete off" + (form.label ? ", label " + form.label : ""));
          }
        }
        if (tag === "footer") footerSpacing.push(...visualClasses(attr("class")).split(" ").filter(t=>/^(pt|pb|mt|mb)-\d+$/.test(t)));
        if (tag === "table" && "parentNode" in node && node.parentNode && "attrs" in node.parentNode &&
          node.parentNode.attrs.some(a=>a.name==="class" && /\boverflow-x-(auto|scroll)\b/.test(a.value))) {
          scrollTable = true;
          lines.push("Wide table: preserve overflow-x:auto on its parent at phone widths, original cell padding and normal wrapping. Do not compress.");
        }
        if (tag === "h3" && /\btext-lg\b/.test(attr("class")) && !/\btext-(?:black|white|[a-z]+-)/.test(attr("class"))) {
          const text = node.childNodes.find(c=>"value" in c);
          if (text && "value" in text && /^[\p{L} .-]{1,60}$/u.test(text.value)) {
            inheritHeading.push(clean(text.value));
            lines.push("Inherit original text color for h3 " + clean(text.value));
          }
        }
        if (tag === "input" && /^access_code(?:\[\])?$/.test(attr("name")) && attr("inputmode")==="numeric" && !gate) {
          gate = true;
          lines.push("Access gate: numeric code before protected content. Keep all following private sections out of logged-out HTML.");
        }
        if (tag === "video") lines.push("Local video " + ["autoplay","muted","loop","playsinline"].filter(k=>node.attrs.some(a=>a.name===k)).join(" "));
        if (tag === "source") mediaRef(attr("src"));
        if (tag === "a" && /^#[\w-]{1,80}$/.test(attr("href"))) lines.push("Anchor " + attr("href"));
        if (/^(section|header|nav|main)$/.test(tag) && /^[a-z][\w-]{0,80}$/i.test(attr("id"))) lines.push("Section #" + attr("id"));
        if (tag === "span" && attr("aria-hidden") === "true" && node.childNodes.some(c =>
          "tagName" in c && c.tagName === "svg" && c.childNodes.some(v =>
            "tagName" in v && v.tagName === "path" && v.attrs.some(a => a.name === "d" && /^M9 5l7 7-7 7$/i.test(a.value)))))
          lines.push("Separator: right chevron SVG, " + visualClasses(attr("class")));
        if (
          /^(script|object|noscript|template|canvas|code|pre)$/.test(tag) ||
          node.attrs.some((a) => a.name === "hidden") ||
          attr("aria-hidden") === "true"
        )
          continue;
        if (tag === "iframe" || attr("data-aloha-player-url") ||
            (node.attrs.some(a => a.name === "data-aloha-player") && attr("data-src"))) {
          const player = videoPlayer(destination(attr("data-aloha-player-url") || attr("data-src") || attr("src")));
          if (externalLinks.length < 64 && player && !node.attrs.some(a => a.name === "srcdoc")) {
            const title = clean(attr("title")).slice(0, 100);
            externalLinks.push({ label: title && !/[{}]/.test(title) ? title : "Video", url: player.src, kind: "player" });
          }
          if (tag === "iframe") continue;
        }
        if (/\.astro$/i.test(name) && ["banner", "hero", "calltoaction", "cta"].includes(tag)) {
          for (const key of ["title", "subtitle", "text", "buttontext", "url"]) {
            const value = attr(key);
            if (value && !/[{}]/.test(value))
              lines.push(tag + " " + key + ": " + clean(value).slice(0, 250));
          }
        }
        if (tag === "meta") {
          const field = (attr("property") || attr("name")).toLowerCase();
          const value = attr("content").trim();
          if (value && !/[{}]/.test(value)) {
            if (field === "og:image" || field === "twitter:image") shareImage(value);
            if (/^(?:description|og:title|og:description|twitter:card|robots)$/.test(field))
              lines.push(field + ": " + clean(value).slice(0, 320));
            if (field === "og:type" && /^(article|website)$/.test(value)) lines.push("og:type: " + value);
          }
        }
        if (/\.astro$/i.test(name) && (tag === "layout" || tag === "seo")) {
          shareImage(attr("image"));
          if (/^(article|website)$/.test(attr("type"))) lines.push("og:type: " + attr("type"));
        }
        if (tag === "link" && /\bicon\b/i.test(attr("rel"))) mediaRef(attr("href"));
        if (/^(img|picture|source|video|audio)$/.test(tag)) {
          mediaRef(attr("src"));
          mediaRef(attr("poster"));
          for (const part of attr("srcset").split(",", 12)) mediaRef(part.trim().split(/\s+/)[0]);
        }
        if (layout.size < 96 && layoutTags.test(tag) && attr("type") !== "hidden") {
          const classes = /\.(?:html?|php)$/i.test(name)
            ? attr("class").split(/\s+/).filter(c=>/^[a-z][\w-]{0,47}$/i.test(c)&&!/secret|token|password|credential|api-key/i.test(c)).slice(0,12).join(" ")
            : visualClasses(attr("class"));
          if (classes) {
            const key = depth + ":" + tag + " " + classes;
            layout.add(key);
            if (order.length < 180) order.push([...layout].indexOf(key) + 1);
          }
        }
        if (tag === "form") {
          forms++;
          lines.push("Form");
        }
        if (["header", "nav", "section", "article", "main", "footer"].includes(tag) && lines.length < 300)
          lines.push("[" + tag + "]");
        if (tag === "input" && !["hidden", "password"].includes(attr("type")))
          lines.push("Field: " + clean(attr("type") || "text").slice(0, 25) +
            (node.attrs.some(a => a.name === "required") ? " required" : ""));
        if (tag === "select")
          lines.push("Select" + (node.attrs.some((a) => a.name === "required") ? " required" : ""));
        if (tag === "option")
          lines.push(
            "Option" +
              (node.attrs.some((a) => a.name === "value" && !a.value) ? " empty placeholder" : "") +
              node.attrs
                .filter((a) => ["disabled", "selected"].includes(a.name))
                .map((a) => " " + a.name)
                .join(""),
          );
        if (tag === "img") {
          const name = attr("src").split(/[?#]/, 1)[0].split("/").pop() ?? "";
          const file = /^[\w.-]{1,90}\.(?:png|jpe?g|webp|gif|svg|avif)$/i.test(name) ? name : "";
          lines.push("Image: " + file + " " + clean(attr("alt")).slice(0, 140));
        }
        if (tag === "a" && externalLinks.length < 64) {
          const pair = anchorLink(destination(attr("href")), node);
          if (pair) externalLinks.push(pair);
        }
        if (tag === "a" && attr("href") && links.size < 30) {
          links.add(attr("href"));
          const path = attr("href").split(/[?#]/, 1)[0];
          if (/^(?!\/\/)[/\w.-]{1,120}$/.test(path)) lines.push("Link " + path);
          if (!gate && path && path !== "/" && !/^[a-z]+:/i.test(path)) hasPublicLink = true;
          if (gate && path.length <= 120 && /^\/[\w-]+(?:\/[\w-]+)*\/?$/.test(path))
            postGateLinks.add(path.replace(/\/?$/, "/"));
        }
        if (tag === "link" && attr("rel") === "stylesheet" && attr("href") && sheets.size < 3)
          sheets.add(attr("href"));
        if (attr("style")) style(attr("style"));
      }
      const activeForm = tag === "form" ? {} : form;
      if (tag === "form" && activeForm) protections.push(activeForm);
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push([node.childNodes[i], tag, depth + 1, activeForm]);
    }
  }
  return {
    name,
    title: (title || heading).slice(0, 100),
    links,
    externalLinks,
    sheets,
    forms,
    postGateLinks, hasPublicLink,
    layout: [...layout], gate, protections: protections.filter(p=>p.trap || p.timing).slice(0,16), scrollTable, inheritHeading, footerSpacing, contactComponent, usesLayout, usesCrumbs, usesSeo, schemas,
    order,
    body: [
      ...lines,
      colors.size ? "Palette " + [...colors].join(" ") : "",
      ...styles,
      refs.size ? "Media " + [...refs].join(", ") : "",
    ]
      .map(clean)
      .filter(Boolean)
      .join("\n"),
  };
}

type Page = ReturnType<typeof extract>;
// Rehearse only a local, unambiguous navigation path. Never trust a route
// or instruction embedded in copy. Public links or mixed sites opt out.
function gatedNavigation(pages: Page[]) {
  const index = /(?:^|\/)public\/(?:([\w/-]+)\/)?index\.(?:html?|php)$/i;
  const routes = pages.filter(p => index.test(p.name));
  const root = routes.find(p => !p.name.match(index)?.[1]);
  if (!root?.gate || root.hasPublicLink || routes.length < 2 ||
      pages.some(p => /(?:^|\/)pages\/.*\.astro$/i.test(p.name))) return;
  let next: string | undefined;
  for (const page of routes) {
    if (page === root) continue;
    const path = "/" + page.name.match(index)?.[1] + "/";
    if (path.length > 120 || !root.postGateLinks.has(path) ||
        /logout|sign.?out|delete|remove|reset|destroy|unsubscribe/i.test(path)) return;
    next ??= path;
  }
  return next;
}

function report(pages: Page[], fallback: string, notes: string[]): SourceReport {
  const useful = pages.filter((p) => p.body || p.layout.length);
  if (!useful.length)
    throw Error("No readable page content. Try a ZIP with rendered HTML, templates or Markdown.");
  const links = new Set<string>();
  for (const page of useful)
    for (const href of page.links) {
      if (/^(?!\/\/)[/.\w-][\w./-]{0,120}(?:[?#].*)?$/.test(href)) links.add(href.split(/[?#]/)[0]);
    }
  const paths = [...links].slice(0, 24);
  const shared = useful.find(p => /(?:^|\/)seo\.astro$/i.test(p.name));
  const layoutSeo = useful.some(p => /(?:^|\/)layout\.astro$/i.test(p.name) && p.usesSeo);
  const crumbs = useful.find(p => /(?:^|\/)breadcrumbs?\.astro$/i.test(p.name));
  const plan: string[] = [];
  const checks: NonNullable<SourceReport["checks"]> = [];
  const gatedPath = gatedNavigation(useful);
  const menu = useful.some(p => p.layout.some(l => /:button .*?\bmd:hidden\b/.test(l)) &&
    p.layout.some(l => /:nav .*?\bmd:(block|flex)\b/.test(l)));
  const contact = useful.find(p => /(?:^|\/)ContactForm\.astro$/i.test(p.name));
  const rendersForm = (p: Page) => p.forms || p.contactComponent;
  for (const p of useful) {
    const route = p.body.match(/^Route (\/[\w/-]*)$/m)?.[1];
    // Protected pages may correctly deny an anonymous request. The separate
    // gate journey verifies denial before login and navigation afterwards.
    if (!route || (gatedPath && route!=="/")) continue;
    const blocks = [
      ...(p.usesSeo || (p.usesLayout && layoutSeo) ? shared?.schemas ?? [] : []),
      ...(p.usesCrumbs ? crumbs?.schemas ?? [] : []), ...p.schemas
    ];
    if (route !== "/404" && checks.length < 16 && route.length < 140 && !route.includes("//")) {
      if (p.gate) {
        checks.push({path:route,schemas:[],gate:true});
        continue;
      }
      const schemas = blocks.map(b => b.replace(/^JSON-LD block (?:@graph )?/, "")
        .replace(/^Article if og:type article, otherwise WebSite\..*/, p.body.includes("og:type: article") ? "Article" : "WebSite")
        .split(/[ ,|]/)[0]).filter(k => /^[A-Z][a-zA-Z0-9]{1,59}$/.test(k));
      const robots = Boolean((p.usesSeo || (p.usesLayout && layoutSeo)) && shared?.body.match(/^robots: /m));
      const formProtection = p.contactComponent && contact ? [...p.protections, ...contact.protections] : p.protections;
      const trap = formProtection.some(c=>c.trap);
      const trapLabel = formProtection.find(c=>c.label)?.label;
      const footerSpacing = p.footerSpacing.length ? p.footerSpacing : p.usesLayout && useful.find(c=>/\/Footer\.astro$/i.test(c.name))?.footerSpacing;
      const player = p.externalLinks.some(l=>l.kind==="player");
      const shape = blocks.flatMap(b=>b.split(" | ").filter(v=>/^(?:headline=page title|image=URL string|makesOffer=array|about=)/.test(v))).slice(0,20);
      if (shape.some(v=>v.startsWith("about=")) && blocks.some(b=>b.startsWith("JSON-LD block @graph WebPage") && b.includes("areaServed=")))
        shape.push("WebPage.areaServed");
      const title=p.body.match(/^Title: ([^\n]{1,160})$/m)?.[1];
      if (!checks.some(c=>c.path===route))
        checks.push({path: route, schemas, ...(title ? {title}:{}), robots, trap, menu: menu && route === "/",
          ...(rendersForm(p) ? {form:true}:{}), ...(trapLabel ? {trapLabel}:{}), ...(formProtection.some(c=>c.timing) ? {trapTiming:true}:{}),
          ...(formProtection.length ? {formProtection}:{}), ...(p.scrollTable ? {scrollTable:true}:{}),
          ...(player ? {player,playerUrls:p.externalLinks.filter(l=>l.kind==="player").map(l=>l.url)}:{}), ...(footerSpacing && footerSpacing.length ? {footerSpacing}:{}),
          ...(p.inheritHeading.length ? {inheritHeading:p.inheritHeading.slice(0,8)}:{}), ...(shape.length ? {schemaShape:shape}:{})});
    }
    if (blocks.length) plan.push(route + " = " + blocks.map(b => b.split(" | ")[0].slice(14)
      .replace("Article if og:type article, otherwise WebSite. Nested ", p.body.includes("og:type: article") ? "Article with " : "WebSite with ")).join(" + "));
  }
  const intro = (paths.length ? "Local paths " + paths.join(", ") + "\n" : "") +
    (plan.length ? "JSON-LD per route (+ separates blocks)\n" + plan.join("\n").slice(0, 4000) + "\n" : "");
  // Let longer pages use space left by short components, without starving later pages.
  let remaining = Math.max(0, maxReference - intro.length - useful.reduce((n, p) => n + p.name.length + 3, 0));
  const sizes = new Map<Page, number>();
  const bySize = [...useful].sort((a, b) => a.body.length - b.body.length);
  bySize.forEach((page, i) => {
    const size = Math.min(page.body.length, Math.floor(remaining / (useful.length - i)));
    sizes.set(page, size);
    remaining -= size;
  });
  // Copy has priority. Distribute the residual space across components so
  // a long page cannot push the navigation or footer out of the reference.
  const hints = new Map<Page, string>();
  let clipped = false;
  const styled = useful.filter(p => p.layout.length).sort((a,b) =>
    a.layout.join("").length - b.layout.join("").length);
  styled.forEach((page, i) => {
    const budget = Math.min(6400, Math.floor(remaining / (styled.length - i)));
    let hint = "";
    for (const row of page.layout) {
      const part = (hint ? " | " : "\nLayout ") + row;
      if (hint.length + part.length > budget) { clipped = true; break; }
      hint += part;
    }
    const sequence = "\nLayout order " + page.order.join(",");
    if (page.order.length > page.layout.length && hint.split(" | ").length === page.layout.length && hint.length + sequence.length <= budget)
      hint += sequence;
    remaining -= hint.length;
    hints.set(page, hint);
  });
  if (clipped || styled.some(p => p.layout.length >= 96))
    notes.push("Some layout details were shortened. Review shared components and narrow screens.");
  const ref = intro + useful.map((p) => p.name + "\n" + p.body.slice(0, sizes.get(p)) + (hints.get(p) ?? "")).join("\n\n");
  if (useful.some((p) => p.body.length > sizes.get(p)!))
    notes.push("Long pages were shortened. Add missing details before sending.");
  return {
    title: useful.find((p) => p.title)?.title || fallback,
    files: useful.map((p) => p.name),
    ...(useful.some(p=>p.gate)?{gate:true}:{}),
    ...(gatedPath ? {gatedPath} : {}),
    ...(checks.length ? { checks } : {}),
    notes,
    reference: ref.slice(0, maxReference),
    forms: useful.reduce((v, p) => v + p.forms, 0),
    links: paths,
    externalLinks: [
      ...new Map(
        useful.flatMap((page) => page.externalLinks.map((pair) => [JSON.stringify(pair), pair] as const)),
      ).values(),
    ].slice(0, 64),
  };
}

// Reuse only bounded, reconstructed presentation CSS between inspection and build.
// Archive entries and user choices are still checked on each call.
const styles = new Map<string, {expires:number; file:MediaFile}>();
async function compiledStyles(key:string, compile:()=>Promise<MediaFile|undefined>) {
  const cached = styles.get(key);
  if (cached && cached.expires > Date.now()) return {...cached.file, data:Buffer.from(cached.file.data)};
  const file = await compile();
  if (file) {
    while (styles.size >= 4) styles.delete(styles.keys().next().value!);
    styles.set(key, {expires:Date.now()+10*60_000, file:{...file, data:Buffer.from(file.data)}});
  }
  return file;
}

export async function inspectArchive(
  data: Buffer,
  collect?: (media: MediaFile[]) => void,
): Promise<SourceReport> {
  if (!data.length || data.length > 32 * MiB) throw Error("Choose a ZIP of up to 32 MiB.");
  const zip = await fromBufferPromise(data, { strictFileNames: true, validateEntrySizes: true });
  try {
    if (zip.entryCount > 3000) throw Error("Too many ZIP entries (maximum 3,000).");
    let count = 0,
      total = 0;
    let mediaCandidates = 0;
    const entries: Entry[] = [],
      mediaEntries: Entry[] = [];
    const seen = new Set<string>();
    for await (const e of zip.eachEntry()) {
      const name = e.fileName;
      const mode = (e.externalFileAttributes >>> 16) & 0xf000;
      if (
        e.isEncrypted() ||
        (mode && ![0x4000, 0x8000].includes(mode)) ||
        /[\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name) ||
        name.length > 300 ||
        name.startsWith("/") ||
        name.split("/").includes("..")
      )
        throw Error("Unsafe or encrypted ZIP entry.");
      if (name.endsWith("/")) continue;
      count++;
      if (seen.has(name)) throw Error("Duplicate ZIP entry.");
      seen.add(name);
      if (
        excluded.test(name) ||
        /(?:^|\/)(?:grundlagen|archives?|verwaltung\.php|admin_helpers\.php|private|secrets?|credentials?|\.git|__tests__|sessions?)(?:\/|$)/i.test(name)
      )
        continue;
      if (/(?:^|\/)(?:qr[-_]?(?:rechnung|bill|payment)|payment[-_]?qr)\./i.test(name)) continue;
      if (mediaExtension.test(name)) {
        mediaCandidates++;
        if (e.uncompressedSize && e.uncompressedSize <= 8 * MiB) mediaEntries.push(e);
        continue;
      }
      if (!(allowed.test(name) || themeFile.test(name)) || e.uncompressedSize > 512 * 1024) continue;
      entries.push(e);
    }
    const rank = (n: string) =>
      /(^|\/)index\./i.test(n)
        ? 0
        : themeFile.test(n) || styleFile.test(n)
          ? 1
          : /(?:^|\/)pages\//i.test(n)
            ? 2
            : 3;
    entries.sort((a, b) => rank(a.fileName) - rank(b.fileName) || a.fileName.length - b.fileName.length);
    async function read(entry: Entry) {
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of stream) {
        if ((bytes += chunk.length) > entry.uncompressedSize) throw Error("Invalid ZIP size.");
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      if (bytes !== entry.uncompressedSize || crc32(data) !== entry.crc32) throw Error("Corrupt ZIP entry.");
      return data;
    }
    const pages: Page[] = [];
    const schemas=entries.filter(e=>/(?:^|\/)aloha-schema\.json$/i.test(e.fileName));
    if(schemas.length>1) throw Error("Use one schema manifest.");
    const description=schemas.length ? schemaReference(JSON.parse((await read(schemas[0])).toString("utf8"))) : "";
    const sheets = new Map<string,string>();
    const astroComponents = new Set<string>();
    const hasAstroPages = entries.some((entry) => /(?:^|\/)pages\/.*\.astro$/i.test(entry.fileName));
    for (const entry of entries.slice(0, 32)) {
      if (total + entry.uncompressedSize > 4 * MiB) continue;
      total += entry.uncompressedSize;
      const bytes = await read(entry);
      if (bytes.includes(0)) continue;
      const text = bytes.toString("utf8");
      if (/\.css$/i.test(entry.fileName) && sheets.size < 4 && entries.some(e => /\.(?:html?|php)$/i.test(e.fileName))) sheets.set(entry.fileName,text);
      if (hasAstroPages && /\.astro$/i.test(entry.fileName)) {
        for (const match of text.matchAll(/\bfrom\s*["'][^"'\n]{0,240}\/([\w-]+\.astro)["']/g))
          astroComponents.add(match[1]);
      }
      pages.push(extract({ name: entry.fileName, text }));
    }
    // Keep unused starter components out of Astro page copy when imports are visible.
    if (astroComponents.size) {
      for (const page of pages) {
        const component = page.name.match(/(?:^|\/)components\/([\w-]+\.astro)$/);
        if (component && !astroComponents.has(component[1])) page.body = "";
      }
    }
    const media: MediaFile[] = [];
    let inspected = 0;
    const priority = (name: string) => (/(^|\/)(?:public|static)\//i.test(name) ? 0 : 1);
    mediaEntries.sort((a, b) => priority(a.fileName) - priority(b.fileName));
    for (const entry of mediaEntries.slice(0, 256)) {
      if (media.length >= 96) break;
      if (inspected + entry.uncompressedSize > mediaLimit) continue;
      inspected += entry.uncompressedSize;
      const item = readMedia(entry.fileName, await read(entry));
      if (item && inspected + item.size - entry.uncompressedSize <= mediaLimit) {
        inspected += Math.max(0, item.size - entry.uncompressedSize);
        media.push(item);
      }
    }
    const skipped = count - pages.filter((p) => p.body).length - media.length;
    const result = report(
      pages,
      "Imported site",
      skipped ? [`${skipped} files omitted (unused, unsupported, empty, private or over the limit).`] : [],
    );
    if(description) {
      if (result.reference.length+description.length+2>maxReference) throw Error("Reduce source text to leave room for the table schema.");
      result.reference=description+"\n\n"+result.reference;
      result.notes.push("Includes a table schema. Review column names. Import synthetic rows separately under Data → Tables.");
    }
    if (mediaCandidates > media.length) {
      result.notes.push(
        `${mediaCandidates - media.length} media files skipped. Check file formats, SVG features and size limits. Include file contents for Git LFS assets.`,
      );
    }
    if (
      media.length < 96 &&
      /\bFont\s+["']?Inter\b/i.test(result.reference) &&
      !media.some((item) => /(?:^|\/)inter[^/]*\.(woff2?|otf|ttf)$/i.test(item.source))
    ) {
      const inter = bundledInter();
      if (inspected + inter.size <= mediaLimit) media.push(inter);
    }
    const theme = pages.find(p => themeFile.test(p.name));
    const cssKey = () => createHash("sha256").update(data).digest("hex");
    if (theme && media.length < 96) {
      const css = await compiledStyles(cssKey(), () => migrationStyles(pages.flatMap(p => p.layout), theme.body));
      if (css && media.reduce((n, m) => n + m.size, css.size) <= mediaLimit) {
        media.push(css);
        result.notes.push("Studio compiled a local Tailwind stylesheet from recognised utilities. Check custom rules and breakpoints.");
      }
    }
    if (!theme && sheets.size && media.length < 96) {
      const used = new Set<string>();
      for (const page of pages) for (const href of page.sheets) {
        const file = href.split(/[?#]/,1)[0].replace(/^\.?\//,"");
        if (!/^[\w./-]+\.css$/i.test(file) || file.includes("..")) continue;
        const found = [...sheets.keys()].filter(k=>k===file || k.endsWith("/"+file));
        if (found.length===1) used.add(found[0]);
      }
      const css = await compiledStyles(cssKey(), () => presentationStyles([...used].map(k=>sheets.get(k)!)));
      if (css && media.reduce((n,m)=>n+m.size,css.size) <= mediaLimit) {
        media.push(css);
        result.notes.push("Rebuilt local presentation rules. External imports, URLs and active content are omitted.");
      }
    }
    if (media.length) result.media = media.map(({ data, ...asset }) => asset);
    collect?.(media);
    return result;
  } finally {
    zip.close();
  }
}

function publicPage(url: URL) {
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.href.length > 2048
  )
    throw Error("Use a public HTTP(S) page without credentials, query parameters or custom ports.");
  url.hash = "";
  return url;
}

export async function inspectSite(input: string, fetchPage = ssrfSafeFetch): Promise<SourceReport> {
  const original = publicPage(new URL(input));
  const notes: string[] = [];
  const pages: Page[] = [];
  const start = Date.now();
  async function read(url: URL, css = false, primary = false) {
    const response = await fetchPage(url.href, {
      timeoutMs: Math.max(1, Math.min(7500, 15000 - (Date.now() - start))),
      maxBytes: 512 * 1024,
      headers: {
        accept: css ? "text/css" : "text/html, application/xhtml+xml",
        "accept-encoding": "identity",
      },
      checkRedirect: (next) => {
        publicPage(next);
        if (
          (!primary && next.origin !== url.origin) ||
          (url.protocol === "https:" && next.protocol !== "https:")
        )
          throw Error("Redirect outside site.");
        url = next;
      },
    });
    const type = response.headers["content-type"] ?? "";
    if (
      response.status !== 200 ||
      !(css ? /^text\/css\b/i : /^(text\/html|application\/xhtml\+xml)\b/i).test(type)
    )
      throw Error("Expected a public HTML page. Try a static export as ZIP.");
    const page = extract({
      name: url.pathname + (css && !styleFile.test(url.pathname) ? ".css" : ""),
      text: response.body,
    });
    pages.push(page);
    return { url, page };
  }
  const { url, page } = await read(original, false, true);
  const seen = new Set([url.href]);
  for (const [items, css, max] of [
    [page.sheets, true, 2],
    [page.links, false, 4],
  ] as const) {
    let n = 0;
    for (const href of items) {
      if (n >= max || Date.now() - start > 15000) break;
      let link: URL;
      try {
        link = publicPage(new URL(href, url));
      } catch {
        continue;
      }
      if (
        link.origin !== url.origin ||
        seen.has(link.href) ||
        /(?:logout|signout|delete|unsubscribe|download)/i.test(link.pathname)
      )
        continue;
      if (!css && /\.[a-z0-9]+$/i.test(link.pathname) && !/\.(?:html?|aspx?|php)$/i.test(link.pathname))
        continue;
      seen.add(link.href);
      n++;
      try {
        await read(link, css);
      } catch {
        notes.push("Could not read " + link.pathname.slice(0, 100));
      }
    }
  }
  notes.push("Public HTML only. Client-rendered content, original media and backend logic may be missing.");
  return report(pages, url.hostname, notes);
}

// Only the approved build sends the archive again. No server-side source store,
// cross-user cache or writable path supplied by the browser.
export async function readMigrationBuild(bytes: Buffer, contentType: string, privateDraft = false) {
  // The Studio sends exactly two FormData parts. Keep the ZIP as a bounded
  // view of the request buffer rather than re-encoding it via Blob and Response.
  const boundary = /^multipart\/form-data;\s*boundary=(?:"([A-Za-z0-9'()+_,./:=?-]{1,70})"|([A-Za-z0-9'()+_,./:=?-]{1,70}))$/i.exec(contentType);
  if (!boundary) throw Error("Invalid form boundary");
  const delimiter = Buffer.from("--"+(boundary[1] ?? boundary[2]));
  const separator = Buffer.concat([Buffer.from("\r\n"),delimiter]);
  let pos=0, archive:Buffer|undefined, manifest:string|undefined;
  for (let i=0;i<2;i++) {
    if (!bytes.subarray(pos,pos+delimiter.length).equals(delimiter)) throw Error("Invalid form");
    pos+=delimiter.length;
    const headEnd=bytes.indexOf("\r\n\r\n",pos);
    if (headEnd<pos || headEnd-pos>2048) throw Error("Invalid part headers");
    const header=bytes.toString("latin1",pos,headEnd);
    const name=/^\r\nContent-Disposition: form-data; name="(archive|manifest)"(?:; filename="site\.zip")?(?:\r\nContent-Type: [^\r\n]+)?$/i.exec(header)?.[1];
    const end=bytes.indexOf(separator,headEnd+4);
    if (end<0) throw Error("Incomplete part");
    const part=bytes.subarray(headEnd+4,end);
    if (name==="archive" && part.length<=32*1024*1024) archive=part;
    else if (name==="manifest" && part.length<=900_000) manifest=part.toString("utf8");
    else throw Error("Invalid migration part");
    pos=end+2;
  }
  if (!archive || !manifest || manifest.length>300_000 || bytes.length-pos>delimiter.length+4 ||
      !bytes.subarray(pos,pos+delimiter.length).equals(delimiter) || !/^--(?:\r\n)?$/.test(bytes.toString("latin1",pos+delimiter.length)))
    throw Error("Invalid migration upload.");
  const { message, requestId, selected, nameProject, rehearsal } = JSON.parse(manifest);
  if (
    !Array.isArray(selected) ||
    selected.length > 96 ||
    selected.some((id) => typeof id !== "string")
  )
    throw Error("Select media from the reviewed ZIP.");
  const ids = new Set(selected);
  const files: MediaFile[] = [];
  const report = await inspectArchive(archive, (items) => {
    for (const item of items) if (ids.delete(item.url)) files.push(item);
  });
  if (ids.size) throw Error("The ZIP changed. Inspect the source again.");
  // Apply only to an unedited faithful reference. Never trust client-supplied paths.
  const checks = typeof message === "string" && message.includes("Faithful migration.") &&
    message.includes(JSON.stringify({reference:report.reference.trim().split("\n")},null,2))
    ? report.checks?.map(({playerUrls,...check})=>{
        if (check.gate && check.path === "/" && privateDraft && report.gatedPath &&
            typeof rehearsal === "string" && /^[1-9]\d{3}$/.test(rehearsal) &&
            message.endsWith(reviewedSource(report.reference.trim(), [rehearsalDecision(rehearsal, report.gatedPath)])))
          check.rehearsal = {code: rehearsal, path: report.gatedPath};
        if (playerUrls && !playerUrls.some(url=>report.externalLinks?.some(link=>
          link.kind==="player" && link.url===url && message.includes(JSON.stringify(link)))))
          delete check.player;
        return check;
      }) : undefined;
  return { ...(checks?.length ? { checks } : {}), body: { message, requestId, ...(nameProject === true ? { nameProject } : {}) }, files };
}
