export interface ChatFile {
  name: string;
  kind: "image" | "pdf" | "text" | "file";
  text?: string;
  images?: string[];
  data?: string;
}

export const fileLimits = { count: 5, images: 6, encoded: 1_450_000, text: 20000, bytes: 8 * 1024 * 1024 };

export function checkFiles(files: ChatFile[]) {
  const images = files.flatMap(f => f.images || []);
  const bytes = files.reduce((n,f) => n + (f.data?.length || 0),0) + images.reduce((n,s)=>n+s.length,0);
  if (files.length > fileLimits.count) throw Error("Attach up to five files.");
  if (images.length > fileLimits.images) throw Error("Use up to six images, including PDF previews.");
  if (bytes > fileLimits.encoded) throw Error("Attachments are too large. Try fewer pages or smaller files (1 MiB after conversion).");
  if (files.reduce((n,f) => n + (f.text?.length || 0),0) > fileLimits.text) throw Error("Attach up to 20,000 characters of text.");
}

export function validName(name: unknown): name is string {
  return typeof name === "string" && name.trim().length > 0 && name.length <= 160 &&
    !/[\/\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) && name !== "." && name !== "..";
}
