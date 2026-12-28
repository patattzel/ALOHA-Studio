import { crc32 } from "node:zlib";
import { fromBufferPromise } from "yauzl";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import type { SourceReport } from "../../shared/migration.js";
import { ssrfSafeFetch } from "../security/ssrf.js";

const MiB = 1024 * 1024;
const maxText = 24_000;
const clean = (s: string) =>
  s
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\s]+/gu, " ")
    .trim()
    .replace(/(?:https?:\/\/|www\.)\S+/gi, "[link]")
    .replace(/\b(?:bearer|password|secret|token|api[_-]?key)\b["'\s:=]+[^\s,;]{3,}/gi, "[redacted]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|AIza|AKIA)[\w-]{12,}/g, "[redacted]");
const allowed =
  /\.(?:html?|xhtml|etlua|shtml|ejs|erb|pug|hbs|mustache|njk|twig|php|aspx?|jsp|liquid|vue|svelte|astro|[jt]sx|mdx?|rst|txt|css|scss|less|xml|json|svg)$/i;
const excluded =
  /(^|\/)(?:\.|__MACOSX\/|node_modules\/|vendor\/|storage\/|cache\/|logs?\/|backups?\/|wp-config|(?:package(?:-lock)?|composer|tsconfig|settings|users?)\.json$|config[./]|credential|secret|id_rsa|password|AGENTS\.|CLAUDE\.|GEMINI\.)/i;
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

function extract(source: Source) {
  const { name, text } = source;
  const links = new Set<string>(),
    sheets = new Set<string>(),
    colors = new Set<string>();
  const lines: string[] = [];
  const styles: string[] = [];
  let forms = 0,
    title = "",
    heading = "";
  function style(css: string) {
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
              /^(?:display|gap|font-size|font-weight|padding|border-radius|max-width|grid-template-columns|flex-direction)\s*:\s*[\w.%# ()-]{1,64}$/i.test(
                s,
              ) && !/url\s*\(/i.test(s),
          );
        if (layout.length) styles.push(pair[1] + " · " + layout.join(", "));
        if (++count === 24) break;
      }
    }
    const font = css.match(/font-family\s*:\s*([^;{}]{1,100})/i);
    if (font && styles.length < 24) styles.push("Font " + clean(font[1]));
  }
  if (styleFile.test(name)) style(text);
  else if (/\.(?:mdx?|rst|txt)$/i.test(name)) lines.push(clean(text.replace(/```[\s\S]*?```/g, " ")));
  else {
    const html = markup(name, text);
    const root = parse(html);
    type Node = DefaultTreeAdapterMap["node"];
    const stack: [Node, string][] = [[root, ""]];
    while (stack.length) {
      const [node, parent] = stack.pop()!;
      if ("value" in node) {
        if (parent === "style") {
          style(node.value);
          continue;
        }
        const content = clean(node.value);
        if (!content) continue;
        // Only include markup text from component files, not module-level source.
        if (/\.(?:[jt]sx|vue|svelte|astro)$/i.test(name) && (parent === "body" || /[{}]/.test(content))) continue;
        if (parent === "title") title ||= content;
        if (parent === "h1") heading ||= content;
        if (lines.length < 500)
          lines.push(/^(h[1-6]|button|label|a|title)$/.test(parent) ? parent + " · " + content : content);
      }
      if (!("childNodes" in node)) continue;
      const tag = "tagName" in node ? node.tagName : "";
      if ("attrs" in node) {
        const attr = (key: string) => node.attrs.find((a) => a.name === key)?.value ?? "";
        if (
          /^(script|iframe|object|noscript|template|textarea|canvas|code|pre)$/.test(tag) ||
          node.attrs.some((a) => a.name === "hidden") ||
          attr("aria-hidden") === "true"
        )
          continue;
        if (tag === "form") {
          forms++;
          lines.push("Form");
        }
        if (["header", "nav", "section", "article", "main", "footer"].includes(tag) && lines.length < 300)
          lines.push("[" + tag + "]");
        if (tag === "input" && !["hidden", "password"].includes(attr("type")))
          lines.push("Field · " + clean(attr("type") || "text").slice(0, 25));
        if (tag === "img") {
          const name = attr("src").split(/[?#]/, 1)[0].split("/").pop() ?? "";
          const file = /^[\w.-]{1,90}\.(?:png|jpe?g|webp|gif|svg|avif)$/i.test(name) ? name : "";
          lines.push("Image · " + file + " " + clean(attr("alt")).slice(0, 140));
        }
        if (tag === "a" && attr("href") && links.size < 30) {
          links.add(attr("href"));
          const path = attr("href").split(/[?#]/, 1)[0];
          if (/^(?!\/\/)[/\w.-]{1,120}$/.test(path)) lines.push("Link " + path);
        }
        if (tag === "link" && attr("rel") === "stylesheet" && attr("href") && sheets.size < 3)
          sheets.add(attr("href"));
        if (attr("style")) style(attr("style"));
      }
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push([node.childNodes[i], tag]);
    }
  }
  return {
    name,
    title: (title || heading).slice(0, 100),
    links,
    sheets,
    forms,
    body: [...lines, colors.size ? "Palette " + [...colors].join(" ") : "", ...styles]
      .map(clean).filter(Boolean).join("\n"),
  };
}

type Page = ReturnType<typeof extract>;
function report(pages: Page[], fallback: string, notes: string[]): SourceReport {
  const useful = pages.filter((p) => p.body);
  if (!useful.length)
    throw Error("No readable page content. Try a ZIP with rendered HTML, templates or Markdown.");
  const links = new Set<string>();
  for (const page of useful)
    for (const href of page.links) {
      if (/^(?!\/\/)[/.\w-][\w./-]{0,120}(?:[?#].*)?$/.test(href)) links.add(href.split(/[?#]/)[0]);
    }
  const cap = Math.max(600, Math.floor(maxText / useful.length));
  const paths = [...links].slice(0, 24);
  const ref =
    (paths.length ? "Local paths " + paths.join(", ") + "\n" : "") +
    useful.map((p) => p.name + "\n" + p.body.slice(0, cap)).join("\n\n");
  if (ref.length > maxText || useful.some((p) => p.body.length > cap))
    notes.push("Long pages were shortened. Add missing details before sending.");
  return {
    title: useful.find((p) => p.title)?.title || fallback,
    files: useful.map((p) => p.name),
    notes,
    reference: ref.slice(0, maxText),
    forms: useful.reduce((v, p) => v + p.forms, 0),
    links: paths,
  };
}

export async function inspectArchive(data: Buffer): Promise<SourceReport> {
  if (!data.length || data.length > 16 * MiB) throw Error("Choose a ZIP of up to 16 MiB.");
  const zip = await fromBufferPromise(data, { strictFileNames: true, validateEntrySizes: true });
  try {
    if (zip.entryCount > 3000) throw Error("Too many ZIP entries (maximum 3,000).");
    let count = 0,
      total = 0;
    const entries = [];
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
      if (excluded.test(name) || !allowed.test(name) || e.uncompressedSize > 512 * 1024) continue;
      entries.push(e);
    }
    const rank = (n: string) => (/(^|\/)index\./i.test(n) ? 0 : styleFile.test(n) ? 2 : 1);
    entries.sort((a, b) => rank(a.fileName) - rank(b.fileName) || a.fileName.length - b.fileName.length);
    const pages: Page[] = [];
    for (const entry of entries.slice(0, 32)) {
      if ((total += entry.uncompressedSize) > 4 * MiB) break;
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of stream) {
        if ((bytes += chunk.length) > entry.uncompressedSize) throw Error("Invalid ZIP size.");
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      if (bytes !== entry.uncompressedSize || crc32(data) !== entry.crc32) throw Error("Corrupt ZIP entry.");
      if (!data.includes(0)) pages.push(extract({ name: entry.fileName, text: data.toString("utf8") }));
    }
    const skipped = count - pages.filter((p) => p.body).length;
    return report(
      pages,
      "Imported site",
      skipped ? [`${skipped} files omitted (unsupported, empty, private or over the limit).`] : [],
    );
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
      headers: { accept: css ? "text/css" : "text/html, application/xhtml+xml", "accept-encoding": "identity" },
      checkRedirect: (next) => {
        publicPage(next);
        if ((!primary && next.origin !== url.origin) || (url.protocol === "https:" && next.protocol !== "https:"))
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
      if (!css && /\.[a-z0-9]+$/i.test(link.pathname) && !/\.(?:html?|aspx?|php)$/i.test(link.pathname)) continue;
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
