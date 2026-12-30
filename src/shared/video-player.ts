// Both matchers capture only the public video ID. The embed origin and path
// are always reconstructed here, never taken from an untrusted message.
export const playerProviders = [
  {
    name: "SRF",
    embed: /^https:\/\/www\.srf\.ch\/play\/embed\?urn=urn:srf:video:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/,
    watch: /^https:\/\/www\.srf\.ch\/play\/tv\/[a-z0-9-]+\/video\/[a-z0-9-]+\?urn=urn:srf:video:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/,
    playerBase: "https://www.srf.ch/play/embed?urn=urn:srf:video:"
  },
  {
    name: "YouTube",
    embed: /^https:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})$/,
    watch: /^https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})$/,
    playerBase: "https://www.youtube-nocookie.com/embed/",
    watchBase: "https://www.youtube.com/watch?v="
  },
  {
    name: "Vimeo",
    embed: /^https:\/\/player\.vimeo\.com\/video\/([0-9]{1,12})$/,
    watch: /^https:\/\/vimeo\.com\/([0-9]{1,12})$/,
    playerBase: "https://player.vimeo.com/video/",
    watchBase: "https://vimeo.com/"
  }
];

export function videoPlayer(source: unknown, watch?: unknown) {
  if (typeof source !== "string" || source.length > 350) return;
  for (const provider of playerProviders) {
    const id = provider.embed.exec(source)?.[1];
    if (!id) continue;
    const direct = typeof watch === "string" && watch.length <= 350 && provider.watch.exec(watch)?.[1] === id
      ? watch : provider.watchBase && provider.watchBase + id;
    return { name: provider.name, src: provider.playerBase + id, watch: direct };
  }
}

// An administrator may approve one additional public embed, never a host
// pattern. Do not retain fragments, user info, signed URLs or nested targets.
export function customEmbedUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 512 ||
      !/^https:\/\/[a-zA-Z0-9.-]+\/[\w./~-]+(?:\?[\w.:=&~-]+)?$/.test(value)) return;
  let url: URL;
  try { url = new URL(value); } catch { return; }
  const host = url.hostname;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
      /\.(?:localhost|local|lan|home|internal|invalid|onion|arpa)$/.test(host) ||
      /(?:^|\/)\.{1,2}(?:\/|$)/.test(value) || url.pathname.includes("//") ||
      /(?:^|\/)(?:redirect|auth|oauth|signin|login|logout|token|callback|api|_studio)(?:\/|$)/i.test(url.pathname) ||
      videoPlayer(value)) return;
  const keys = new Set<string>();
  for (const [key, param] of url.searchParams) {
    if (!/^(?:v|video|video_id|id|urn|lang|start|end|controls|autoplay|loop|mute|muted|color|title|dnt)$/.test(key) ||
        !/^[\w.:~-]{1,128}$/.test(param) || keys.has(key)) return;
    keys.add(key);
  }
  return url.href;
}

export function approvedPlayer(source: unknown, urls: readonly string[], watch?: unknown) {
  const known = videoPlayer(source, watch);
  if (known) return known;
  const src = customEmbedUrl(source);
  if (src && urls.includes(src)) return {name: new URL(src).hostname, src, watch: undefined};
}
