import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join } from "node:path";
import { parseFragment, serializeOuter, type DefaultTreeAdapterMap } from "parse5";
import type { MigrationAsset } from "../../shared/migration.js";

export interface MediaFile extends MigrationAsset {
  data: Buffer;
}
export const mediaExtension = /\.(?:png|jpe?g|gif|webp|avif|ico|svg|woff2?|ttf|otf|mp4|webm|mp3|wav|ogg)$/i;
export const mediaLimit = 16 * 1024 * 1024;

// Rebuild only inert vector shapes. Never copy the input XML or allow scripts,
// external resources, animation, HTML, arbitrary styles or event handlers.
function safeSvg(bytes: Buffer): Buffer | undefined {
  if (bytes.length > 512 * 1024) return;
  const fragment = parseFragment(bytes.toString("utf8"));
  const elements = fragment.childNodes.filter((n) => "tagName" in n);
  const root = elements[0];
  if (elements.length !== 1 || root?.tagName !== "svg") return;
  const tags = new Set(
    "svg g path circle rect ellipse line polyline polygon title desc defs linearGradient radialGradient stop clipPath style".split(
      " ",
    ),
  );
  const attrs = new Set(
    "xmlns viewBox width height x y d points id fill fill-rule fill-opacity stroke stroke-width stroke-linecap stroke-linejoin stroke-opacity stroke-dasharray opacity transform cx cy r rx ry x1 x2 y1 y2 offset stop-color stop-opacity gradientUnits gradientTransform clip-rule clip-path preserveAspectRatio".split(
      " ",
    ),
  );
  let count = 0;
  function inert(el: DefaultTreeAdapterMap["element"], depth: number): boolean {
    if (
      ++count > 5000 ||
      depth > 40 ||
      el.namespaceURI !== "http://www.w3.org/2000/svg" ||
      !tags.has(el.tagName)
    )
      return false;
    for (const a of el.attrs) {
      if (a.name === "xmlns" && a.value === "http://www.w3.org/2000/svg") continue;
      if (
        a.name === "style" &&
        a.value.length <= 160 &&
        a.value
          .split(";")
          .every(
            (rule) =>
              !rule.trim() ||
              /^(?:fill|stroke|opacity|stop-color|stop-opacity|mix-blend-mode):[\s#\w.-]+$/i.test(
                rule.trim(),
              ),
          )
      )
        continue;
      if (!attrs.has(a.name) || a.prefix || a.namespace || !/^[\w#.,%+() \n\t-]*$/.test(a.value))
        return false;
      if (/url/i.test(a.value) && !/^url\(#[\w-]+\)$/.test(a.value)) return false;
    }
    return el.childNodes.every((n) => {
      if ("tagName" in n) return el.tagName !== "style" && inert(n, depth + 1);
      if (!("value" in n)) return false;
      if (el.tagName !== "style") return true;
      // Simple light/dark favicon fills.
      return /^\s*path\s*\{\s*fill:\s*#[a-f0-9]{3,8};?\s*\}\s*(?:@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*path\s*\{\s*fill:\s*#[a-f0-9]{3,8};?\s*\}\s*\})?\s*$/i.test(
        n.value,
      );
    });
  }
  if (!inert(root, 0)) return;
  // Standalone images need an XML namespace even when the source was inline SVG.
  if (!root.attrs.some((a) => a.name === "xmlns"))
    root.attrs.unshift({ name: "xmlns", value: root.namespaceURI });
  const result = Buffer.from(serializeOuter(root));
  return result.length <= 512 * 1024 ? result : undefined;
}

function checked(ext: string, b: Buffer): Buffer | undefined {
  const at = (s: string, i = 0) => b.subarray(i, i + s.length).equals(Buffer.from(s, "latin1"));
  if (ext === "svg") return safeSvg(b);
  if (b.length < 12) return;
  const ok: Record<string, boolean> = {
    png: at("\x89PNG\r\n\x1a\n") && at("IHDR", 12),
    jpg: at("\xff\xd8\xff") && at("\xff\xd9", b.length - 2),
    gif: at("GIF87a") || at("GIF89a"),
    webp: at("RIFF") && at("WEBP", 8) && at("VP8", 12),
    ico: at("\0\0\x01\0") && b.readUInt16LE(4) > 0,
    avif: at("ftypavi", 4),
    woff: at("wOFF"),
    woff2: at("wOF2"),
    ttf: at("\0\x01\0\0"),
    otf: at("OTTO"),
    mp4: at("ftyp", 4) && /^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(b.toString("latin1", 8, 12)),
    webm: at("\x1a\x45\xdf\xa3") && b.subarray(0, 128).includes("webm"),
    mp3: at("ID3") || (b[0] === 255 && (b[1] & 224) === 224),
    wav: at("RIFF") && at("WAVE", 8),
    ogg: at("OggS"),
  };
  return ok[ext === "jpeg" ? "jpg" : ext] ? b : undefined;
}

export function readMedia(source: string, bytes: Buffer): MediaFile | undefined {
  const suffix = extname(source);
  const ext = suffix.slice(1).toLowerCase();
  if (!mediaExtension.test(source)) return;
  const data = checked(ext, bytes);
  if (!data) return;
  const stem =
    basename(source, suffix)
      .replace(/[^a-z0-9_-]+/gi, "-")
      .slice(0, 42) || "asset";
  const hash = createHash("sha256").update(data).digest("hex").slice(0, 24);
  return { source, url: "/static/migrated/" + stem + "-" + hash + "." + ext, size: data.length, data };
}

const interDir = new URL("../../../vendor/inter/", import.meta.url);
export function bundledInter(): MediaFile {
  const font = readMedia(
    "Studio/Inter-Latin.woff2",
    readFileSync(new URL("inter-latin-wght-normal.woff2", interDir)),
  );
  if (!font) throw Error("Missing bundled Inter font.");
  return { ...font, bundled: true };
}

// Pin each directory on Linux. No ZIP entry, model output or browser parameter
// is used as a filesystem path. Repeated imports only reuse identical files.
export function installMedia(root: string, files: MediaFile[]) {
  const handles: number[] = [];
  try {
    let parent = root;
    for (const part of ["", "static", "migrated"]) {
      const dir = join(parent, part);
      if (part) {
        try {
          mkdirSync(dir, { mode: 0o2770 });
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        }
      }
      const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      handles.push(fd);
      parent = process.platform === "linux" ? "/proc/self/fd/" + fd : dir;
    }
    const license = files.some((file) => file.bundled)
      ? { url: "/static/migrated/Inter-OFL.txt", data: readFileSync(new URL("OFL.txt", interDir)) }
      : undefined;
    for (const file of license ? [...files, license] : files) {
      const { url, data } = file;
      if (
        file !== license &&
        !("stylesheet" in file && file.stylesheet && ["Studio/Tailwind.css","Studio/Layout.css"].includes(file.source) &&
          url === "/static/migrated/" + (file.source==="Studio/Layout.css"?"layout-":"utilities-") + createHash("sha256").update(data).digest("hex").slice(0, 24) + ".css") &&
        (!/^\/static\/migrated\/[\w-]+-[a-f0-9]{24}\.[a-z0-9]+$/.test(url) || !mediaExtension.test(url))
      )
        throw Error("Invalid media path.");
      const path = join(parent, basename(url));
      let fd: number;
      try {
        fd = openSync(path, "wx", 0o640);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        const old = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const st = fstatSync(old);
          if (!st.isFile() || st.nlink !== 1 || st.size !== data.length || !readFileSync(old).equals(data))
            throw Error("An imported file conflicts with an existing file. No file was replaced.");
        } finally {
          closeSync(old);
        }
        continue;
      }
      try {
        writeFileSync(fd, data);
        fchmodSync(fd, 0o640);
      } finally {
        closeSync(fd);
      }
    }
  } finally {
    for (const fd of handles.reverse()) closeSync(fd);
  }
}
