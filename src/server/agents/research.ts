import { STUDIO_VERSION } from "../version.js";
import type { RuntimeBackend } from "../runtime/launcher.js";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { ssrfSafeFetch } from "../security/ssrf.js";
import type { Research } from "../../shared/research.js";

export type Source = {
  title: string;
  url: string;
  text: string;
  accessed: string;
  hash: string;
  date?: string;
};
const headers = {
  "user-agent": "ALOHA-Studio/" + STUDIO_VERSION + " (https://github.com/patattzel/ALOHA-Studio)",
  "accept-encoding": "identity",
};
const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\s]+/gu, " ").trim();
export function publicURL(raw: string) {
  const u = new URL(raw);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    raw.length > 1600 ||
    !u.hostname.includes(".") ||
    /[?&](?:token|sig|key|pass\w*|auth\w*|code|access_token|x-amz-\w+)=/i.test(u.search)
  )
    throw Error("Use public HTTPS sources without credentials.");
  u.hash = "";
  return u.href;
}
export function parseResearch(raw: unknown): Research {
  const r = raw as Research;
  if (
    !r ||
    !["article", "report", "audit"].includes(r.mode) ||
    !["de", "en", "fr", "it"].includes(r.language) ||
    typeof r.query !== "string" ||
    r.query.length > 180 ||
    /[\r\n@]|https?:|(?:password|bearer|sk-|token=)/i.test(r.query) ||
    !Array.isArray(r.urls) ||
    r.urls.length > 6 ||
    r.urls.some((u) => typeof u !== "string") ||
    (!(r.query.trim() || r.urls.length) && r.mode !== "audit") ||
    (r.author !== undefined && (typeof r.author !== "string" || r.author.length > 80))
  )
    throw Error("Review the public search terms and add up to six HTTPS sources.");
  return {
    query: r.query.trim(),
    mode: r.mode,
    language: r.language,
    urls: [...new Set(r.urls.map(publicURL))],
    author: r.author?.trim(),
    render: r.render === true,
  };
}
export const engine = () =>
  process.env.ALOHA_SEARXNG_URL ? "SearXNG" : process.env.ALOHA_BRAVE_SEARCH_KEY ? "Brave" : "Wikipedia";
export async function discover(r: Research, fetchPage = ssrfSafeFetch) {
  const name = engine(),
    wiki = "https://" + r.language + ".wikipedia.org";
  const url = new URL(
    name === "SearXNG"
      ? publicURL(new URL("/search", process.env.ALOHA_SEARXNG_URL).href)
      : name === "Brave"
        ? "https://api.search.brave.com/res/v1/web/search"
        : wiki + "/w/rest.php/v1/search/page",
  );
  const auth: Record<string, string> = {};
  url.searchParams.set("q", r.query);
  if (name === "SearXNG") {
    url.searchParams.set("format", "json");
    url.searchParams.set("language", r.language);
  } else if (name === "Brave") {
    auth["X-Subscription-Token"] = process.env.ALOHA_BRAVE_SEARCH_KEY!;
    url.searchParams.set("search_lang", r.language);
  } else url.searchParams.set("limit", "6");
  const result = await fetchPage(url.href, {
    redirect: "error",
    timeoutMs: 9000,
    maxBytes: 512000,
    headers: { ...headers, ...auth, accept: "application/json" },
  });
  if (result.status !== 200) throw Error("Search unavailable");
  const data = JSON.parse(result.body),
    rows: unknown[] = data.pages ?? data.web?.results ?? data.results ?? [];
  return rows.slice(0, 12).flatMap((item: any) => {
    try {
      return [publicURL(name === "Wikipedia" ? wiki + "/wiki/" + encodeURIComponent(item.key) : item.url)];
    } catch {
      return [];
    }
  });
}
export function pdfLabel(text: string) {
  // Short title pages often start with a year and a catalogue number.
  const first = text.split("\f", 1)[0];
  const blocks = first.split(/\r?\n[ \t]*\r?\n/).map(clean).filter(Boolean);
  const heading = blocks.find((line) => line.length >= 18 && /\p{L}/u.test(line));
  const label = (clean(first).length < 200 && heading) || clean(first) || clean(text);
  return label.length <= 100 ? label : label.slice(0, 100).replace(/\s+\S*$/, "") + "…";
}
function pdf(bytes: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = execFile(
      "pdftotext",
      ["-f", "1", "-l", "16", "-layout", "-", "-"],
      { env: { PATH: process.env.PATH, LANG: "C.UTF-8" }, timeout: 8000, maxBuffer: 500000 },
      (err, out) => (err ? reject(Error("PDF unavailable")) : resolve(out)),
    );
    proc.stdin?.on("error", () => {});
    proc.stdin?.end(bytes);
  });
}
export function htmlText(html: string) {
  const stack: DefaultTreeAdapterMap["node"][] = [parse(html)];
  const parts: string[] = [];
  let title = "",
    date = "";
  while (stack.length) {
    const node = stack.pop()!;
    if ("tagName" in node) {
      if (
        /^(script|style|iframe|form|nav|footer|aside|noscript|svg|template|dialog|object|canvas|code)$/.test(
          node.tagName,
        ) ||
        node.attrs.some((a) => a.name === "hidden" || (a.name === "aria-hidden" && a.value === "true"))
      )
        continue;
      if (
        node.tagName === "meta" &&
        node.attrs.some((a) => /^(article:published_time|date|datePublished)$/i.test(a.value))
      )
        date = node.attrs.find((a) => a.name === "content")?.value.match(/^\d{4}-\d\d-\d\d/)?.[0] || date;
    }
    if (node.nodeName === "#text" && "value" in node) {
      const val = clean(node.value);
      if (node.parentNode && "tagName" in node.parentNode && node.parentNode.tagName === "title")
        title = val.slice(0, 140);
      else if (val) parts.push(val);
    }
    if ("childNodes" in node)
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  return { title, date, text: parts.join(" ") };
}
type Renderer = { runtime: RuntimeBackend; cwd: string };
type Page = { url: string; title: string; date: string; text: string; shell?: string };

// Batch small shells in one browser while keeping the launcher message
// bounded. A failed isolated run never retries in the Studio process.
async function renderPages(pages: Page[], renderer?: Renderer) {
  const pending = pages.filter(page => page.shell);
  if (!pending.length) return;
  const command = fileURLToPath(new URL("../../../scripts/research-render.mjs", import.meta.url));
  while (pending.length) {
    const batch = pending.splice(0, 6);
    const encode = () => JSON.stringify(batch.map(page => page.shell));
    while (batch.length > 1 && Buffer.byteLength(JSON.stringify(encode())) > 1_450_000) pending.unshift(batch.pop()!);
    const stdin = encode();
    try {
      let stdout: string;
      if (renderer?.runtime.kind === "native-isolated") {
        const result = await renderer.runtime.runShortTask({ command, args: [], cwd: renderer.cwd, env: {}, stdin, timeoutMs: 50000 });
        if (result.exitCode || result.timedOut) continue;
        stdout = result.stdout;
      } else {
        // Local development utilities have no launcher. Production must
        // always have the test-UID backend, even if a caller omits it.
        if (process.env.CLOUDRON_APP_ORIGIN || process.env.ALOHA_STANDALONE) continue;
        stdout = await new Promise<string>((resolve, reject) => {
          const child = execFile(process.execPath, [command], { timeout: 50000, maxBuffer: 1_000_000,
            env: { PATH: process.env.PATH, HOME: process.env.HOME, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH }
          }, (err, text) => err ? reject(err) : resolve(text));
          child.stdin?.on("error", reject);
          child.stdin?.end(stdin);
        });
      }
      const values = JSON.parse(stdout);
      if (Array.isArray(values)) batch.forEach((page, i) => {
        if (typeof values[i] === "string") page.text = values[i];
      });
    } catch { /* A broken renderer only affects pages requiring scripts. */ }
  }
}

function excerpt(input: string, query: string) {
  const full = clean(input.normalize("NFKC"));
  if (full.length < 3600) return full;
  const words = query
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 3);
  const chunks = full.slice(0, 160000).match(/.{1,800}/gu) ?? [];
  return chunks
    .map((s, i) => ({
      s,
      i,
      n: words.filter((w) => s.toLowerCase().includes(w)).length + (i === 0 ? 50 : 0),
    }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 4)
    .sort((a, b) => a.i - b.i)
    .map((t) => t.s)
    .join(" […] ");
}
async function readPage(url: string, r: Research, fetchPage = ssrfSafeFetch): Promise<Page> {
  let final = publicURL(url);
  const response = await fetchPage(final, {
    binary: true,
    timeoutMs: 9500,
    maxBytes: 3200000,
    headers: { ...headers, accept: "text/html, application/xhtml+xml, application/pdf, text/plain" },
    checkRedirect: (next) => {
      final = publicURL(next.href);
    },
  });
  if (response.status !== 200) throw Error("Source unavailable");
  const type = response.headers["content-type"] ?? "",
    buf = Buffer.from(response.body, "latin1");
  let title = "",
    date = "",
    text = "";
  if (/^application\/pdf\b/i.test(type) && buf.subarray(0, 5).toString() === "%PDF-") {
    text = await pdf(buf);
    title = pdfLabel(text);
  } else if (/^(text\/html|application\/xhtml\+xml|text\/plain)\b/i.test(type)) {
    const html = buf.toString();
    if (type.startsWith("text/plain")) text = html;
    else {
      ({ title, date, text } = htmlText(html));
      if (r.render && text.length < 200 && html.length < 400000) return {url: final, title, date, text: "", shell: html};
    }
  }
  return {url: final, title, date, text};
}

function source({url: final, title, date, text}: Page, r: Research): Source {
  if (clean(text).length < 90) throw Error("Too little readable text");
  return {
    title: title || new URL(final).hostname,
    url: final,
    date,
    accessed: new Date().toISOString().slice(0, 10),
    text: excerpt(text, r.query),
    hash: createHash("sha256").update(clean(text)).digest("hex"),
  };
}
export async function readPublic(url: string, r: Research, fetchPage = ssrfSafeFetch): Promise<Source> {
  const page = await readPage(url, r, fetchPage);
  await renderPages([page]);
  return source(page,r);
}

export async function gather(r: Research, notify: (label: string) => void, fetchPage = ssrfSafeFetch, renderer?: Renderer) {
  const found: Source[] = [],
    failures: string[] = [];
  let urls = [...r.urls],
    searchFailed = false;
  if (r.query && urls.length < 6) {
    notify("Searching " + engine());
    try {
      urls.push(...(await discover(r, fetchPage)));
    } catch {
      searchFailed = true;
    }
  }
  urls = [...new Set(urls)].slice(0, 6);
  const pages: Page[] = [];
  for (let i = 0; i < urls.length; i += 2) {
    const batch = urls.slice(i,i+2);
    notify("Reading sources " + Math.min(i + batch.length, urls.length) + " of " + urls.length);
    const items = await Promise.all(batch.map(u => readPage(u,r,fetchPage).catch(() => {
      failures.push(u);
      return null;
    })));
    for (const page of items) if (page) pages.push(page);
  }
  await renderPages(pages, renderer);
  for (const page of pages) {
    try {
      const item = source(page,r);
      if (!found.some(f => f.hash === item.hash || f.url === item.url)) found.push(item);
    } catch { failures.push(page.url); }
  }
  if (!found.length)
    throw Error(
      "No readable sources. Check your search or provide public HTTPS pages or text PDFs. No article was written.",
    );
  notify("Read " + found.length + " distinct sources");
  return { found, failures, searchFailed };
}
