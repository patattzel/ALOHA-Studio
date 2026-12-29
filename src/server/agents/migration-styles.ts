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
