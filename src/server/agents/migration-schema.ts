// Public presentation facts only. Never load a project's JS, resolve a variable
// outside an ld+json binding, or forward arbitrary script contents or URLs.
const schemaType = /^[A-Z][A-Za-z0-9]{1,59}$/;
const displayKey = /^(?:about|name|headline|jobTitle|description|duration|uploadDate|datePublished|dateModified|inLanguage|areaServed|telephone|email|addressLocality|addressCountry|postalCode|streetAddress|text|price|priceCurrency|position|caption)$/;
const relation = /^(?:@graph|author|publisher|logo|mainEntityOfPage|mainEntity|acceptedAnswer|address|makesOffer|itemListElement|offers|about|provider|image|location|organizer|brand|review|aggregateRating|video|breadcrumb|item)$/;
type Summary = { types: string[]; facts: string[]; graph?: boolean; articleSwitch?: boolean };

function publicField(s: Summary, key: string, value: unknown) {
  if (key === "@type" && typeof value === "string" && schemaType.test(value)) {
    if (s.types.length < 32) s.types.push(value);
    return;
  }
  if (s.facts.length >= 32 || !displayKey.test(key) || !["number", "string"].includes(typeof value)) return;
  const v = String(value).trim();
  if (!v || v.length > 360 || /[<>{}\\$\x00-\x1f]|:\/\/|(?:secret|bearer|password|token|api[_-]?key)\b/i.test(v)) return;
  s.facts.push(key + "=" + v);
}

function literalSchema(raw: string, s: Summary) {
  let remaining = 200;
  function visit(value: unknown, depth: number) {
    if (!value || typeof value !== "object" || depth > 8 || --remaining < 0) return;
    if (Array.isArray(value)) {
      for (const entry of value.slice(0, 32)) visit(entry, depth + 1);
    } else {
      for (const [k, v] of Object.entries(value)) {
        if (k === "@graph") s.graph = true;
        if (k === "about" && Array.isArray(v)) for (const a of v.slice(0,16)) publicField(s,k,a);
        if (k === "makesOffer" && Array.isArray(v)) s.facts.push("makesOffer=array");
        if (relation.test(k)) visit(v, depth + 1);
        else if (k === "@type" && Array.isArray(v)) for (const t of v.slice(0, 8)) publicField(s,k,t);
        else publicField(s,k,v);
      }
    }
  }
  try { visit(JSON.parse(raw), 0); } catch { /* No JS fallback for invalid JSON. */ }
}

// Only recognise the two common Astro patterns: an inline object passed to
// JSON.stringify, or a named literal object in frontmatter. Never evaluate JS.
function astroSchema(binding: string, header: string, s: Summary) {
  let body = binding.trim();
  if (/^[a-zA-Z_]\w{0,48}$/.test(body)) {
    const def = new RegExp("\\bconst\\s+" + body + "\\s*=\\s*\\{").exec(header);
    if (!def) return;
    body = header.slice(def.index + def[0].length - 1).split(/\n\};?[ \t]*(?:\r?\n|$)/, 1)[0] + "\n}";
  }
  if (!body.startsWith("{") || !body.endsWith("}") || body.length > 24000) return;
  // Only include quoted scalars from the object. Matching braces delimit
  // the binding even when another declaration follows on the same line.
  let depth = 0;
  for (const match of body.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\x60[^\x60]*\x60|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[{}]/g)) {
    const token = match[0];
    if (token === "{") depth++;
    if (token === "}" && --depth <= 0) break;
    if (token[0] !== '"' && token[0] !== "'") continue;
    const key = token.slice(1,-1);
    if (key !== "@type" && key !== "@graph" && key !== "makesOffer" && key !== "image" && !displayKey.test(key)) continue;
    const rest = body.slice(match.index! + token.length, match.index! + token.length + 420);
    if (key === "@graph" && /^\s*:\s*\[/.test(rest)) s.graph = true;
    if (s.facts.length < 32) {
      if (key === "about") {
        const list = rest.match(/^\s*:\s*\[([^\]]{1,400})\]/)?.[1];
        if (list && list.split(",").every(a=>!a.trim() || /^("[^"\\\n]+"|'[^'\\\n]+')$/.test(a.trim())))
          for (const part of list.matchAll(/["']([^"'\\\n]+)["']/g)) publicField(s,key,part[1]);
      }
      if (key === "makesOffer" && /^\s*:\s*\[/.test(rest)) s.facts.push("makesOffer=array");
      if (key === "headline" && /^\s*:\s*title\s*[,}]/.test(rest)) s.facts.push("headline=page title");
      if (key === "image" && /^\s*:\s*imageUrl\s*[,}]/.test(rest)) s.facts.push("image=URL string");
    }
    const literal = rest.match(/^\s*:\s*(["'])([^"'\\\n]{1,360})\1\s*[,}]/);
    if (literal) publicField(s,key,literal[2]);
    if (key === "@type" && /^\s*:\s*type\s*===?\s*['"]article['"]\s*\?\s*['"]Article['"]\s*:\s*['"]WebSite['"]/.test(rest))
      s.articleSwitch = true;
  }
}

export function schemaHints(html: string, header?: string) {
  const hints: string[] = [];
  for (const m of html.matchAll(/<script\b[^>]{0,220}?\btype\s*=\s*["']application\/ld\+json["']([\s\S]{0,32000}?)<\/script\s*>/gi)) {
    if (hints.length === 12) break;
    const s: Summary = {types:[],facts:[]};
    const binding = m[1].match(/^\s*set:html\s*=\s*\{JSON\.stringify\(([\s\S]+)\)\}\s*>\s*$/);
    if (header !== undefined && binding) astroSchema(binding[1], header, s);
    else if (/^\s*>/.test(m[1])) literalSchema(m[1].replace(/^\s*>/, ""), s);
    if (s.types.length || s.articleSwitch) {
      const kinds = [...new Set(s.types)].join(", ");
      hints.push("JSON-LD block " + (s.articleSwitch ? "Article if og:type article, otherwise WebSite. Nested " : "") +
        (s.graph ? "@graph " : "") + kinds + (s.facts.length ? " | " + s.facts.join(" | ").slice(0, 2300) : ""));
    }
  }
  return hints;
}
