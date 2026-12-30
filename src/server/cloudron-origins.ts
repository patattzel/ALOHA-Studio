// Cloudron routes the OIDC callback to the main app location. Its extra HTTP
// service supplies a hostname only, not a URL or a trusted redirect target.
export function cloudronOrigins(env: NodeJS.ProcessEnv) {
  const raw = env.CLOUDRON_APP_ORIGIN ?? "";
  const domain = env.LIVE_DOMAIN ?? "";
  const hostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
  const studio = URL.parse(raw);
  if (!studio || studio.protocol !== "https:" || !hostname.test(studio.hostname) ||
      ![studio.origin, studio.origin + "/"].includes(raw.toLowerCase())) {
    throw Error("Cloudron requires a valid HTTPS Studio location in CLOUDRON_APP_ORIGIN.");
  }
  if (!hostname.test(domain) || domain.toLowerCase() === studio.hostname) {
    throw Error("Set the Cloudron Live site domain (LIVE_DOMAIN) to a different hostname from Studio.");
  }
  return {studioOriginUrl: studio.origin, liveOriginUrl: "https://" + domain.toLowerCase()};
}
