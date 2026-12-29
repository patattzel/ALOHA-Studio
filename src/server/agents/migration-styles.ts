import { createHash } from "node:crypto";
import type { MediaFile } from "./migration-media.js";

// Only Studio's compiler sees these bounded class names and literal hex colors.
// Never pass uploaded files, paths, presets, plugins or JS to Tailwind.
export async function migrationStyles(rows: string[], palette: string): Promise<MediaFile | undefined> {
  const names = new Set<string>();
  for (const row of rows) {
    for (const token of row.split(" ").slice(1)) {
      if (token.length <= 56 && /^(?:[a-z0-9:./-]+|(?:sm:|md:|lg:|xl:)?grid-cols-\[(?:\d+(?:\.\d+)?fr_\d+(?:\.\d+)?fr|minmax\(0,1fr\)_minmax\(0,2fr\))\])$/.test(token))
        names.add(token);
      if (names.size > 768) return;
    }
  }
  if (names.size < 8) return;
  const colors: Record<string, string> = Object.create(null);
  for (const line of palette.split("\n").slice(0, 32)) {
    const pair = /^([a-z][a-z0-9-]{0,47}) (#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8}))$/i.exec(line);
    if (pair && !Object.hasOwn(Object.prototype, pair[1])) colors[pair[1]] = pair[2];
  }
  const [{ default: postcss }, { default: tailwind }] = await Promise.all([import("postcss"), import("tailwindcss")]);
  const compiler = tailwind({
    content: [{ raw: "", extension: "html" }],
    safelist: [...names].sort(),
    theme: { extend: { colors: { ...colors } } },
    plugins: [],
  });
  const result = await postcss([compiler]).process("@tailwind base; @tailwind components; @tailwind utilities;", { from: undefined });
  const data = Buffer.from(result.css);
  if (data.length > 192 * 1024 || /url\s*\(|@import/i.test(result.css)) return;
  const digest = createHash("sha256").update(data).digest("hex").slice(0, 24);
  return { source: "Studio/Tailwind.css", stylesheet: true, url: "/static/migrated/utilities-" + digest + ".css", size: data.length, data };
}

// Rebuild presentation declarations only. Do not serialize the original tree,
// comments, arbitrary at-rules, attribute selectors, paths, redirects or URLs.
export async function presentationStyles(sheets: string[]): Promise<MediaFile | undefined> {
  const {default: postcss} = await import("postcss");
  const property = /^(?:--[a-z][\w-]*|appearance|box-sizing|display|visibility|opacity|position|inset|top|right|bottom|left|z-index|isolation|float|clear|(?:min-|max-)?(?:width|height)|aspect-ratio|cursor|pointer-events|user-select|object-(?:fit|position)|color|line-height|letter-spacing|white-space|vertical-align|hyphens|word-break|gap|row-gap|column-gap|order|transform|transform-origin|box-shadow|filter|backdrop-filter|clip|clip-path|(?:align|justify|place)-(?:items|content|self)|(?:overflow|margin|padding|border|outline|flex|grid|font|text|background|list-style|transition|animation)(?:-[a-z-]+)?)$/;
  const func = /^(?:var|rgb|rgba|hsl|hsla|calc|min|max|clamp|repeat|minmax|translate[xy3d]*|scale[xy]?|rotate|blur|saturate|linear-gradient|radial-gradient|rect|inset|cubic-bezier)$/i;
  let count = 0;
  function render(group: import("postcss").Container, depth = 0): string {
    if (depth > 3) return "";
    let result = "";
    for (const r of group.nodes ?? []) {
      if (++count > 1800) break;
      if (r.type === "atrule" && r.name === "media" && r.nodes &&
          /^[\w :(),.%-]{1,120}$/.test(r.params) && !/url|import/i.test(r.params)) {
        const inner = render(r, depth + 1);
        if (inner) result += "@media " + r.params + "{" + inner + "}\n";
      }
      if (r.type !== "rule" || !/^[a-zA-Z0-9_.#* ,:>+~()\s-]{1,220}$/.test(r.selector) ||
          /(?:secret|password|token|credential|api-key|:visited|:has\()/i.test(r.selector)) continue;
      let body = "";
      for (const d of r.nodes) {
        if (d.type !== "decl" || !property.test(d.prop) || d.prop.length > 60 ||
          !/^[a-zA-Z0-9\s#'".%,()+*\/-]{1,600}$/.test(d.value) ||
          /url|image-set|expression|behavior|secret|token|credential|password|api-key|\/\*|\/\//i.test(d.prop+d.value) ||
          [...d.value.matchAll(/([a-z_-][\w-]*)\s*\(/gi)].some(m=>!func.test(m[1]))) continue;
        body += d.prop + ":" + d.value.trim() + (d.important ? "!important" : "") + ";";
      }
      if (body) result += r.selector.trim() + "{" + body + "}\n";
    }
    return result;
  }
  let result = "";
  for (const css of sheets) {
    try { result += render(postcss.parse(css)); } catch { /* Invalid CSS is optional. */ }
  }
  const data = Buffer.from(result);
  if (!data.length || data.length > 192*1024) return;
  const digest = createHash("sha256").update(data).digest("hex").slice(0,24);
  return { source:"Studio/Layout.css", stylesheet:true, url:"/static/migrated/layout-"+digest+".css",size:data.length,data };
}
