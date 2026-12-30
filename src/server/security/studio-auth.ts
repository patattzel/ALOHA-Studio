import crypto from "node:crypto";
import {
  createRemoteJWKSet,
  customFetch,
  jwtVerify,
  SignJWT,
  type FetchImplementation,
  type JWTPayload
} from "jose";

export const STUDIO_COOKIE_HTTPS = "__Host-aloha_studio";
export const STUDIO_COOKIE_HTTP = "aloha_studio_sid";
// Earlier handoffs assigned an administrator role to every Studio editor.
export const LIVE_SSO_VERSION = 2;

const TYP_STUDIO_SESSION = "aloha_studio_session";
const TYP_PREVIEW = "aloha_preview";
const TYP_VISITOR = "aloha_visitor";

const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const DEFAULT_PREVIEW_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const DEFAULT_VISITOR_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const PKCE_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const DEV_AUTH_RATE_LIMIT_MAX = 10;
const DEV_AUTH_RATE_LIMIT_WINDOW_MS = 60 * 1000;

import type { PreviewPersona, StudioRole } from "../../shared/types.js";

export interface StudioUser {
  id: string;
  username: string;
  name: string;
  email?: string;
  groups?: string[];
  authMode: "oidc" | "dev" | "invite";
  role?: StudioRole;
  inviteId?: string;
}

export interface PreviewTokenPayload {
  sub?: string;
  mode?: "preview" | "live";
  commitSha?: string | null;
  persona?: PreviewPersona;
  [key: string]: unknown;
}

export interface PreviewTokenClaims extends PreviewTokenPayload {
  typ: typeof TYP_PREVIEW;
  mode: "preview";
  iat?: number;
  exp?: number;
}

export interface VisitorSsoUser {
  id: string;
  username: string;
  name: string;
  email?: string;
  role: "admin" | "member";
}

export type VisitorTokenPurpose = "visitor" | "live_handoff" | "live_sso";

export interface VisitorTokenPayload {
  siteId?: string;
  accessMode?: "password" | "only_me" | "cloudron_team" | "invite";
  version?: number;
  passwordVersion?: string;
  inviteId?: string;
  inviteRole?: string;
  inviteLabel?: string;
  ssoUser?: VisitorSsoUser;
  purpose?: VisitorTokenPurpose;
  ttlSeconds?: number;
  [key: string]: unknown;
}

export interface VisitorTokenClaims extends VisitorTokenPayload {
  typ: typeof TYP_VISITOR;
  iat?: number;
  exp?: number;
}

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  userinfoEndpoint?: string;
  jwksUri?: string;
  providerName?: string;
}

export interface StudioAuthOptions {
  env?: NodeJS.ProcessEnv;
  sessionSecret?: string | Uint8Array;
  previewSecret?: string | Uint8Array;
  visitorSecret?: string | Uint8Array;
  studioOrigin?: string;
  redirectUri?: string;
  devAuth?: boolean;
  devUsername?: string;
  devName?: string;
  devEmail?: string;
  devPassword?: string;
  oidc?: Partial<OidcConfig>;
  sessionTtlSeconds?: number;
  fetchImpl?: typeof fetch;
}

interface PendingAuthState {
  codeVerifier: string;
  nonce: string;
  oidcStateCookie: string;
  redirectUri: string;
  returnTo: string;
  createdAt: number;
}

interface OidcDiscoveryMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri: string;
}

function toSecretBytes(secret: string | Uint8Array): Uint8Array {
  if (typeof secret === "string") {
    if (secret.length === 0) {
      throw new Error("JWT signing secret must not be empty");
    }
    return new TextEncoder().encode(secret);
  }
  if (secret.byteLength === 0) {
    throw new Error("JWT signing secret must not be empty");
  }
  return secret;
}

function deriveSubKey(masterSecret: Uint8Array, purpose: string): Uint8Array {
  return new Uint8Array(
    crypto.hkdfSync(
      "sha256",
      masterSecret,
      Buffer.alloc(0),
      Buffer.from(purpose, "utf8"),
      32
    )
  );
}

function sanitizeReturnTo(raw: string | undefined): string {
  if (typeof raw !== "string") {
    return "/";
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    return "/";
  }
  return /^\/(?:[^/\\\x00-\x1f\x7f].*)?$/.test(raw) ? raw : "/";
}

function isValidVisitorSsoUser(val: unknown): val is VisitorSsoUser {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    return false;
  }
  const u = val as Record<string, unknown>;
  return (
    typeof u.id === "string" &&
    u.id.length > 0 &&
    typeof u.username === "string" &&
    u.username.length > 0 &&
    typeof u.name === "string" &&
    (u.email === undefined || typeof u.email === "string") &&
    (u.role === "admin" || u.role === "member")
  );
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const key = "aloha-timing-safe-compare";
  const digestA = crypto.createHmac("sha256", key).update(a, "utf8").digest();
  const digestB = crypto.createHmac("sha256", key).update(b, "utf8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) {
    return out;
  }
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

export function getStudioSessionCookieName(isHttps: boolean): string {
  return isHttps ? STUDIO_COOKIE_HTTPS : STUDIO_COOKIE_HTTP;
}

export async function signPreviewToken(
  payload: PreviewTokenPayload,
  secret: string | Uint8Array,
  expiresInSeconds = DEFAULT_PREVIEW_TTL_SECONDS
): Promise<string> {
  const key = toSecretBytes(secret);
  return new SignJWT({ ...payload, typ: TYP_PREVIEW })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${Math.max(1, Math.floor(expiresInSeconds))}s`)
    .sign(key);
}

export async function verifyPreviewToken(
  token: string,
  secret: string | Uint8Array
): Promise<PreviewTokenClaims | null> {
  if (typeof token !== "string" || token.trim().length === 0) {
    return null;
  }
  try {
    const key = toSecretBytes(secret);
    const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"] });
    if (payload.typ !== TYP_PREVIEW || payload.mode !== "preview") {
      return null;
    }
    return payload as unknown as PreviewTokenClaims;
  } catch {
    return null;
  }
}

export async function signVisitorToken(
  payload: VisitorTokenPayload,
  secret: string | Uint8Array,
  expiresInSecondsOrOptions: number | { ttlSeconds?: number } = DEFAULT_VISITOR_TTL_SECONDS
): Promise<string> {
  const key = toSecretBytes(secret);
  const { ttlSeconds: payloadTtl, ...claims } = payload;
  const ttl =
    typeof expiresInSecondsOrOptions === "number"
      ? expiresInSecondsOrOptions
      : (expiresInSecondsOrOptions?.ttlSeconds ?? payloadTtl ?? DEFAULT_VISITOR_TTL_SECONDS);
  return new SignJWT({ ...claims, typ: TYP_VISITOR })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${Math.max(1, Math.floor(ttl))}s`)
    .sign(key);
}

export async function verifyVisitorToken(
  token: string,
  secret: string | Uint8Array,
  expectedPurpose?: VisitorTokenPurpose
): Promise<VisitorTokenClaims | null> {
  if (typeof token !== "string" || token.trim().length === 0) {
    return null;
  }
  try {
    const key = toSecretBytes(secret);
    const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"] });
    if (payload.typ !== TYP_VISITOR) {
      return null;
    }
    if (payload.passwordVersion !== undefined && typeof payload.passwordVersion !== "string") {
      return null;
    }
    if (
      payload.purpose !== undefined &&
      payload.purpose !== "visitor" &&
      payload.purpose !== "live_handoff" &&
      payload.purpose !== "live_sso"
    ) {
      return null;
    }
    if (payload.ssoUser !== undefined && !isValidVisitorSsoUser(payload.ssoUser)) {
      return null;
    }
    if (expectedPurpose !== undefined) {
      const actualPurpose = (payload.purpose as VisitorTokenPurpose | undefined) ?? "visitor";
      if (actualPurpose !== expectedPurpose) {
        return null;
      }
    }
    return payload as unknown as VisitorTokenClaims;
  } catch {
    return null;
  }
}

type LiveMode = "only_me" | "cloudron_team";
type LiveHandoff = { user: StudioUser; mode: LiveMode; sessionVersion: string };

// Both HTTP ports run in the same process. Keep credentials off URLs and
// expire unredeemed handoffs, including when there is no subsequent traffic.
class Transfers<T> {
  private readonly entries = new Map<string, { value: T; expires: number; timer: NodeJS.Timeout }>();

  put(key: string, value: T): void {
    if (this.entries.size >= MAX_PENDING_STATES) this.take(this.entries.keys().next().value!);
    const timer = setTimeout(() => this.entries.delete(key), 60_000).unref();
    this.entries.set(key, { value, expires: Date.now() + 60_000, timer });
  }

  take(key: string): T | undefined {
    const item = this.entries.get(key);
    if (!item) return;
    this.entries.delete(key);
    clearTimeout(item.timer);
    return item.expires > Date.now() ? item.value : undefined;
  }
}

export class StudioAuth {
  private readonly liveHandoffs = new Transfers<LiveHandoff>();
  private readonly previewSessions = new Transfers<string | null>();
  private readonly liveVersions = new Map<string, string>();
  readonly cloudron: boolean;
  private readonly env: NodeJS.ProcessEnv;
  private readonly sessionSecret: Uint8Array;
  private readonly previewSecret: Uint8Array;
  private readonly visitorSecret: Uint8Array;
  private readonly studioOrigin: string;
  private readonly defaultRedirectUri: string;
  private readonly sessionTtlSeconds: number;
  private readonly fetchImpl: typeof fetch;
  private readonly devAuthEnabled: boolean;
  private readonly devUsername: string;
  private readonly devName: string;
  private readonly devEmail: string;
  private readonly devPassword?: string;
  private readonly oidcConfig: OidcConfig | null;

  private readonly pendingStates = new Map<string, PendingAuthState>();
  private readonly devLoginAttempts = new Map<string,number[]>();
  private discoveryCache: OidcDiscoveryMetadata | null = null;
  private jwksCache: { uri: string; set: ReturnType<typeof createRemoteJWKSet> } | null = null;

  constructor(options: StudioAuthOptions = {}) {
    this.env = options.env ?? process.env;
    this.cloudron = Boolean(this.env.CLOUDRON_APP_ORIGIN);
    const rawSessionSecret =
      options.sessionSecret ??
      this.env.ALOHA_SESSION_SECRET ??
      crypto.randomBytes(32);

    const masterSecret = toSecretBytes(rawSessionSecret);
    this.sessionSecret = deriveSubKey(masterSecret, "aloha-studio-session");
    this.previewSecret = options.previewSecret
      ? toSecretBytes(options.previewSecret)
      : deriveSubKey(masterSecret, "aloha-preview-token");
    this.visitorSecret = options.visitorSecret
      ? toSecretBytes(options.visitorSecret)
      : deriveSubKey(masterSecret, "aloha-visitor-token");

    this.studioOrigin = (
      options.studioOrigin ??
      this.env.CLOUDRON_APP_ORIGIN ??
      this.env.ALOHA_STUDIO_ORIGIN ??
      "http://127.0.0.1:3000"
    ).replace(/\/+$/, "");

    this.defaultRedirectUri =
      options.redirectUri ?? `${this.studioOrigin}/auth/callback`;
    if (this.cloudron) {
      const expected = new URL(this.env.CLOUDRON_APP_ORIGIN!);
      if (expected.protocol !== "https:" || expected.origin !== this.studioOrigin ||
          this.defaultRedirectUri !== expected.origin + "/auth/callback") {
        throw Error("Cloudron Studio requires its configured HTTPS origin and callback");
      }
    }
    this.sessionTtlSeconds = options.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
    this.fetchImpl = options.fetchImpl ?? fetch;

    const issuer = options.oidc?.issuer ?? this.env.CLOUDRON_OIDC_ISSUER;
    const clientId = options.oidc?.clientId ?? this.env.CLOUDRON_OIDC_CLIENT_ID;
    const clientSecret = options.oidc?.clientSecret ?? this.env.CLOUDRON_OIDC_CLIENT_SECRET;

    if (issuer && clientId && clientSecret) {
      this.oidcConfig = {
        issuer: issuer.replace(/\/+$/, ""),
        clientId,
        clientSecret,
        authorizationEndpoint:
          options.oidc?.authorizationEndpoint ?? this.env.CLOUDRON_OIDC_AUTH_ENDPOINT,
        tokenEndpoint:
          options.oidc?.tokenEndpoint ?? this.env.CLOUDRON_OIDC_TOKEN_ENDPOINT,
        userinfoEndpoint:
          options.oidc?.userinfoEndpoint ?? this.env.CLOUDRON_OIDC_USERINFO_ENDPOINT,
        jwksUri: options.oidc?.jwksUri ?? this.env.CLOUDRON_OIDC_JWKS_URI,
        providerName:
          options.oidc?.providerName ?? this.env.CLOUDRON_OIDC_PROVIDER_NAME ?? "Cloudron"
      };
    } else {
      this.oidcConfig = null;
    }

    const envDevAuth = this.env.ALOHA_DEV_AUTH;
    this.devAuthEnabled =
      !this.cloudron && (options.devAuth ?? (envDevAuth === "1" || envDevAuth === "true"));
    this.devUsername = options.devUsername ?? this.env.ALOHA_DEV_USERNAME ?? "dev";
    this.devName = options.devName ?? this.env.ALOHA_DEV_NAME ?? "Local Developer";
    this.devEmail = options.devEmail ?? this.env.ALOHA_DEV_EMAIL ?? "dev@localhost";
    this.devPassword = options.devPassword ?? this.env.ALOHA_DEV_PASSWORD;
  }

  public isOidcConfigured(): boolean {
    return this.oidcConfig !== null;
  }

  public isDevAuthEnabled(): boolean {
    return this.devAuthEnabled;
  }

  public get standalone() { return this.env.ALOHA_STANDALONE === "1"; }

  public getAuthMode(): "oidc" | "dev" | "unconfigured" {
    if (this.oidcConfig) return "oidc";
    if (this.devAuthEnabled) return "dev";
    return "unconfigured";
  }

  public detectHttps(req?: {
    secure?: boolean;
    protocol?: string;
    headers?: Record<string, string | string[] | undefined>;
  }): boolean {
    if (this.standalone || this.studioOrigin.startsWith("https://")) return this.studioOrigin.startsWith("https://");
    if (req) {
      if (req.secure || req.protocol === "https") {
        return true;
      }
      const xfp = req.headers?.["x-forwarded-proto"];
      const xfpFirst = (Array.isArray(xfp) ? xfp[0] : xfp ?? "")
        .split(",")[0]
        .trim()
        .toLowerCase();
      if (xfpFirst === "https") {
        return true;
      }
      if (xfpFirst === "http") {
        return false;
      }
    }
    return this.studioOrigin.startsWith("https://");
  }

  public buildSessionCookieHeader(
    token: string,
    options: { isHttps?: boolean; maxAgeSeconds?: number } = {}
  ): string {
    const isHttps = options.isHttps ?? this.studioOrigin.startsWith("https://");
    const name = getStudioSessionCookieName(isHttps);
    const maxAge = Math.max(0, Math.floor(options.maxAgeSeconds ?? this.sessionTtlSeconds));
    const parts = [
      `${name}=${encodeURIComponent(token)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${maxAge}`
    ];
    if (isHttps) {
      parts.push("Secure");
    }
    return parts.join("; ");
  }

  public buildClearSessionCookieHeader(isHttps?: boolean): string {
    const secure = isHttps ?? this.studioOrigin.startsWith("https://");
    const name = getStudioSessionCookieName(secure);
    const parts = [`${name}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
    if (secure) {
      parts.push("Secure");
    }
    return parts.join("; ");
  }

  public extractSessionToken(cookieHeader: string | undefined, secure = this.detectHttps()): string | null {
    const cookies = parseCookies(cookieHeader);
    return cookies[STUDIO_COOKIE_HTTPS] ?? (secure ? null : cookies[STUDIO_COOKIE_HTTP] ?? null);
  }

  public async signSessionToken(
    user: StudioUser,
    expiresInSeconds = this.sessionTtlSeconds
  ): Promise<string> {
    const claims: JWTPayload & {
      typ: typeof TYP_STUDIO_SESSION;
      username: string;
      name: string;
      email?: string;
      groups?: string[];
      authMode: "oidc" | "dev" | "invite";
      role?: StudioRole;
      inviteId?: string;
    } = {
      typ: TYP_STUDIO_SESSION,
      sub: user.id,
      username: user.username,
      name: user.name,
      authMode: user.authMode
    };
    if (user.email) {
      claims.email = user.email;
    }
    if (user.groups) {
      claims.groups = user.groups;
    }
    if (user.role) {
      claims.role = user.role;
    }
    if (user.inviteId) {
      claims.inviteId = user.inviteId;
    }

    if (this.cloudron || this.standalone) {
      claims.aud = this.studioOrigin;
      claims.sessionVersion = this.liveSessionVersion(user.id);
    }
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(`${Math.max(1, Math.floor(expiresInSeconds))}s`)
      .sign(this.sessionSecret);
  }

  public async verifySessionToken(token: string): Promise<StudioUser | null> {
    if (typeof token !== "string" || token.trim().length === 0) {
      return null;
    }
    try {
      const { payload } = await jwtVerify(token, this.sessionSecret, {
        algorithms: ["HS256"],
        ...(this.cloudron || this.standalone ? { audience: this.studioOrigin, requiredClaims: ["iat", "exp"] } : {})
      });
      if (
        payload.typ !== TYP_STUDIO_SESSION ||
        (this.cloudron && payload.authMode === "dev") ||
        typeof payload.sub !== "string" ||
        ((this.cloudron || this.standalone) && payload.sessionVersion !== this.liveSessionVersion(payload.sub)) ||
        typeof payload.username !== "string" ||
        typeof payload.name !== "string" ||
        (payload.authMode !== "oidc" && payload.authMode !== "dev" && payload.authMode !== "invite")
      ) {
        return null;
      }

      const role =
        payload.role === "admin" || payload.role === "editor" || payload.role === "viewer"
          ? payload.role
          : undefined;

      return {
        id: payload.sub,
        username: payload.username,
        name: payload.name,
        email: typeof payload.email === "string" ? payload.email : undefined,
        groups: Array.isArray(payload.groups)
          ? payload.groups.filter((g): g is string => typeof g === "string")
          : undefined,
        authMode: payload.authMode,
        role,
        inviteId: typeof payload.inviteId === "string" ? payload.inviteId : undefined
      };
    } catch {
      return null;
    }
  }

  public async authenticateCookieHeader(
    cookieHeader: string | undefined, secure = this.detectHttps()
  ): Promise<StudioUser | null> {
    const token = this.extractSessionToken(cookieHeader,secure);
    if (!token) {
      return null;
    }
    return this.verifySessionToken(token);
  }

  // Rotate all three Cloudron contexts together on logout. After a restart
  // or an eviction the user must also log in again through OIDC.
  public liveSessionVersion(id: string): string {
    let version = this.liveVersions.get(id);
    if (!version) {
      if (this.liveVersions.size >= 10_000) this.liveVersions.delete(this.liveVersions.keys().next().value!);
      version = crypto.randomBytes(24).toString("base64url");
      this.liveVersions.set(id, version);
    }
    return version;
  }

  public invalidateLiveSessions(id: string): void {
    this.liveVersions.delete(id);
  }

  public issueLiveHandoff(user: StudioUser, mode: LiveMode): string {
    const handle = crypto.randomBytes(32).toString("base64url");
    this.liveHandoffs.put(handle, { user, mode, sessionVersion: this.liveSessionVersion(user.id) });
    return handle;
  }

  public takeLiveHandoff(handle: string): LiveHandoff | undefined {
    const transfer = this.liveHandoffs.take(handle);
    if (transfer && transfer.sessionVersion === this.liveSessionVersion(transfer.user.id)) return transfer;
  }

  public registerPreviewPersonaSession(token: string, session: string | null): void {
    this.previewSessions.put(token, session);
  }

  public takePreviewPersonaSession(token: string): string | null | undefined {
    return this.previewSessions.take(token);
  }

  public async signPreviewToken(
    payload: PreviewTokenPayload = {},
    expiresInSeconds = DEFAULT_PREVIEW_TTL_SECONDS
  ): Promise<string> {
    if (this.cloudron || this.standalone) {
      if (!payload.sub) throw Error("Private preview requires a Studio user");
      payload = { ...payload, jti: crypto.randomUUID(), sessionVersion: this.liveSessionVersion(payload.sub) };
    }
    return signPreviewToken(payload, this.previewSecret, expiresInSeconds);
  }

  public async verifyPreviewToken(token: string): Promise<PreviewTokenClaims | null> {
    const claims = await verifyPreviewToken(token, this.previewSecret);
    if ((this.cloudron || this.standalone) && (!claims?.sub || claims.sessionVersion !== this.liveSessionVersion(claims.sub))) return null;
    return claims;
  }

  public async signVisitorToken(
    payload: VisitorTokenPayload = {},
    expiresInSecondsOrOptions: number | { ttlSeconds?: number } = DEFAULT_VISITOR_TTL_SECONDS
  ): Promise<string> {
    if (this.standalone && payload.ssoUser) {
      payload = { ...payload, sessionVersion: this.liveSessionVersion(payload.ssoUser.id) };
    }
    return signVisitorToken(payload, this.visitorSecret, expiresInSecondsOrOptions);
  }

  public async verifyVisitorToken(
    token: string,
    expectedPurpose?: VisitorTokenPurpose
  ): Promise<VisitorTokenClaims | null> {
    const claims = await verifyVisitorToken(token, this.visitorSecret, expectedPurpose);
    if (this.standalone && claims?.ssoUser && claims.sessionVersion !== this.liveSessionVersion(claims.ssoUser.id)) return null;
    return claims;
  }

  private pruneExpiredStates(): void {
    const cutoff = Date.now() - PKCE_STATE_TTL_MS;
    for (const [key, entry] of this.pendingStates.entries()) {
      if (entry.createdAt < cutoff) {
        this.pendingStates.delete(key);
      }
    }
    while (this.pendingStates.size >= MAX_PENDING_STATES) {
      const oldestKey = this.pendingStates.keys().next().value;
      if (!oldestKey) break;
      this.pendingStates.delete(oldestKey);
    }
  }

  private validateOidcEndpoints(...urls: Array<string | undefined>): void {
    if (!this.cloudron) return;
    for (const endpoint of urls) {
      if (endpoint === undefined) continue;
      const url = URL.parse(endpoint);
      if (!url || url.protocol !== "https:" || url.username || url.password || url.hash) {
        throw Error("Cloudron OIDC requires valid HTTPS endpoints");
      }
    }
  }

  private async getOidcDiscovery(): Promise<OidcDiscoveryMetadata> {
    if (!this.oidcConfig) {
      throw new Error("Cloudron OIDC is not configured");
    }

    this.validateOidcEndpoints(this.oidcConfig.issuer, this.oidcConfig.authorizationEndpoint,
      this.oidcConfig.tokenEndpoint, this.oidcConfig.userinfoEndpoint, this.oidcConfig.jwksUri);
    if (
      this.oidcConfig.authorizationEndpoint &&
      this.oidcConfig.tokenEndpoint &&
      this.oidcConfig.jwksUri
    ) {
      return {
        issuer: this.oidcConfig.issuer,
        authorization_endpoint: this.oidcConfig.authorizationEndpoint,
        token_endpoint: this.oidcConfig.tokenEndpoint,
        userinfo_endpoint: this.oidcConfig.userinfoEndpoint,
        jwks_uri: this.oidcConfig.jwksUri
      };
    }

    if (this.discoveryCache) {
      return this.discoveryCache;
    }

    const discoveryUrl = `${this.oidcConfig.issuer}/.well-known/openid-configuration`;
    const res = await this.fetchImpl(discoveryUrl, {
          signal: AbortSignal.timeout(12000), redirect:"error",
      headers: { accept: "application/json" }
    });
    if (!res.ok) {
      throw new Error(`OIDC discovery failed (${res.status}) at ${discoveryUrl}`);
    }
    const meta = (await res.json()) as Partial<OidcDiscoveryMetadata>;
    if (typeof meta.issuer !== "string" || meta.issuer.trim().length === 0) {
      throw new Error("OIDC discovery metadata is missing required issuer");
    }
    const normalizedMetaIssuer = meta.issuer.replace(/\/+$/, "");
    const normalizedExpectedIssuer = this.oidcConfig.issuer.replace(/\/+$/, "");
    if (normalizedMetaIssuer !== normalizedExpectedIssuer) {
      throw new Error(
        `OIDC discovery issuer mismatch: expected "${normalizedExpectedIssuer}", got "${normalizedMetaIssuer}"`
      );
    }

    const resolved: OidcDiscoveryMetadata = {
      issuer: normalizedMetaIssuer,
      authorization_endpoint:
        this.oidcConfig.authorizationEndpoint ?? meta.authorization_endpoint ?? "",
      token_endpoint: this.oidcConfig.tokenEndpoint ?? meta.token_endpoint ?? "",
      userinfo_endpoint: this.oidcConfig.userinfoEndpoint ?? meta.userinfo_endpoint,
      jwks_uri: this.oidcConfig.jwksUri ?? meta.jwks_uri ?? ""
    };

    if (
      !resolved.authorization_endpoint ||
      !resolved.token_endpoint ||
      !resolved.jwks_uri
    ) {
      throw new Error("OIDC discovery metadata is missing required endpoints");
    }

    this.validateOidcEndpoints(resolved.authorization_endpoint, resolved.token_endpoint, resolved.userinfo_endpoint, resolved.jwks_uri);
    this.discoveryCache = resolved;
    return resolved;
  }

  private getJwks(jwksUri: string): ReturnType<typeof createRemoteJWKSet> {
    if (this.jwksCache && this.jwksCache.uri === jwksUri) {
      return this.jwksCache.set;
    }
    const set = createRemoteJWKSet(
      new URL(jwksUri),
      this.fetchImpl === fetch
        ? undefined
        : { [customFetch]: this.fetchImpl as unknown as FetchImplementation }
    );
    this.jwksCache = { uri: jwksUri, set };
    return set;
  }

  public async createAuthorizationUrl(options?: {
    redirectUri?: string;
    returnTo?: string;
    scope?: string;
  }): Promise<{ url: string; state: string; oidcStateCookie: string }> {
    if (!this.oidcConfig) {
      throw new Error("Cloudron OIDC is not configured");
    }
    const meta = await this.getOidcDiscovery();
    this.pruneExpiredStates();

    const state = crypto.randomBytes(24).toString("base64url");
    const nonce = crypto.randomBytes(24).toString("base64url");
    const oidcStateCookie = crypto.randomBytes(24).toString("base64url");
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto
      .createHash("sha256")
      .update(codeVerifier, "ascii")
      .digest("base64url");

    const redirectUri = options?.redirectUri ?? this.defaultRedirectUri;
    if (this.cloudron && redirectUri !== this.defaultRedirectUri) throw Error("Invalid Studio OIDC redirect URI");
    const safeReturnTo = sanitizeReturnTo(options?.returnTo);
    this.pendingStates.set(state, {
      codeVerifier,
      nonce,
      oidcStateCookie,
      redirectUri,
      returnTo: safeReturnTo,
      createdAt: Date.now()
    });

    const authUrl = new URL(meta.authorization_endpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", this.oidcConfig.clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", options?.scope ?? "openid profile email");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("nonce", nonce);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    return { url: authUrl.toString(), state, oidcStateCookie };
  }

  public async handleOidcCallback(params: {
    code: string;
    state: string;
    redirectUri?: string;
    oidcStateCookie?: string;
  }): Promise<{ user: StudioUser; sessionToken: string; returnTo?: string }> {
    if (!this.oidcConfig) {
      throw new Error("Cloudron OIDC is not configured");
    }
    if (!params.code || !params.state) {
      throw new Error("Missing OIDC callback code or state");
    }

    const pending = this.pendingStates.get(params.state);
    this.pendingStates.delete(params.state);
    if (!pending || Date.now() - pending.createdAt > PKCE_STATE_TTL_MS) {
      throw new Error("Invalid or expired OIDC state");
    }

    if (typeof params.oidcStateCookie !== "string" ||
        !timingSafeStringEqual(params.oidcStateCookie, pending.oidcStateCookie)) {
      throw new Error("OIDC state cookie mismatch");
    }

    if (params.redirectUri !== undefined && params.redirectUri !== pending.redirectUri) {
      throw Error("OIDC redirect URI mismatch");
    }
    const meta = await this.getOidcDiscovery();
    const redirectUri = pending.redirectUri;

    const tokenBody = new URLSearchParams({
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: redirectUri,
      client_id: this.oidcConfig.clientId,
      client_secret: this.oidcConfig.clientSecret,
      code_verifier: pending.codeVerifier
    });

    const tokenRes = await this.fetchImpl(meta.token_endpoint, {
          signal: AbortSignal.timeout(12000), redirect:"error",
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json"
      },
      body: tokenBody.toString()
    });

    if (!tokenRes.ok) {
      await tokenRes.body?.cancel().catch(() => {});
      throw new Error(`OIDC token exchange failed (${tokenRes.status})`);
    }

    const tokenData = (await tokenRes.json()) as {
      id_token?: string;
      access_token?: string;
    };
    if (!tokenData.id_token) {
      throw new Error("OIDC token response did not contain id_token");
    }

    const jwks = this.getJwks(meta.jwks_uri);
    const { payload } = await jwtVerify(tokenData.id_token, jwks, {
      issuer: meta.issuer,
      audience: this.oidcConfig.clientId,
      requiredClaims: ["exp", "iat", "sub"]
    });

    if ((payload.azp !== undefined || (Array.isArray(payload.aud) && payload.aud.length > 1)) &&
        payload.azp !== this.oidcConfig.clientId) {
      throw Error("OIDC authorized party mismatch");
    }
    if (payload.nonce === undefined) {
      throw new Error("OIDC id_token missing required nonce claim");
    }
    if (payload.nonce !== pending.nonce) {
      throw new Error("OIDC id_token nonce mismatch");
    }

    let claims: Record<string, unknown> = { ...payload };
    if (meta.userinfo_endpoint && tokenData.access_token) {
      try {
        const uiRes = await this.fetchImpl(meta.userinfo_endpoint, {
          signal: AbortSignal.timeout(12000), redirect:"error",
          headers: {
            authorization: `Bearer ${tokenData.access_token}`,
            accept: "application/json"
          }
        });
        if (uiRes.ok) {
          const uiData = (await uiRes.json()) as Record<string, unknown>;
          if (typeof payload.sub==="string" && uiData.sub===payload.sub) claims = { ...uiData, ...claims };
        }
      } catch {
        // UserInfo enrichment is best-effort when ID token is already verified
      }
    }

    const id = typeof claims.sub === "string" ? claims.sub : "";
    if (!id) {
      throw new Error("OIDC claims missing sub");
    }
    const email = typeof claims.email === "string" ? claims.email : undefined;
    const username =
      (typeof claims.preferred_username === "string" && claims.preferred_username) ||
      (email ? email.split("@")[0] : id);
    const name =
      (typeof claims.name === "string" && claims.name) || username;
    const groups = Array.isArray(claims.groups)
      ? claims.groups.filter((g): g is string => typeof g === "string")
      : undefined;

    const user: StudioUser = {
      id,
      username,
      name,
      email,
      groups,
      authMode: "oidc"
    };

    const sessionToken = await this.signSessionToken(user);
    return {
      user,
      sessionToken,
      returnTo: sanitizeReturnTo(pending.returnTo)
    };
  }

  public async loginWithDevAuth(credentials?: {
    username?: string;
    password?: string;
  }, clientIp="local"): Promise<{ user: StudioUser; sessionToken: string }> {
    if (!this.devAuthEnabled) {
      throw new Error("Local dev authentication (ALOHA_DEV_AUTH) is disabled");
    }

    const now = Date.now();
    const cutoff = now - DEV_AUTH_RATE_LIMIT_WINDOW_MS;
    const attempts=(this.devLoginAttempts.get(clientIp) || []).filter(n=>n>cutoff);
    if(attempts.length>=DEV_AUTH_RATE_LIMIT_MAX)throw Error("Too many dev login attempts. Try again after 60 seconds.");
    if(this.devLoginAttempts.size>=4096)this.devLoginAttempts.delete(this.devLoginAttempts.keys().next().value!);
    this.devLoginAttempts.set(clientIp,[...attempts,now]);

    if (this.standalone && (credentials?.username !== "admin" || !this.devPassword || this.devPassword.length < 16)) {
      throw Error("Invalid owner credentials");
    }
    if (this.devPassword !== undefined && this.devPassword.length > 0) {
      const provided = credentials?.password ?? "";
      if (!timingSafeStringEqual(provided, this.devPassword)) {
        throw new Error(this.standalone ? "Invalid owner credentials" : "Invalid dev login credentials");
      }
    }

    const username =
      credentials?.username?.trim() || this.devUsername;
    const user: StudioUser = {
      id: `dev:${username}`,
      username,
      name: username === this.devUsername ? this.devName : username,
      email: this.devEmail,
      authMode: "dev"
    };

    const sessionToken = await this.signSessionToken(user);
    return { user, sessionToken };
  }
}
