import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_REDIRECT_HOPS = 5;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

export class SsrfBlockedError extends Error {
  public readonly code: string;

  constructor(message: string, code = "SSRF_BLOCKED") {
    super(message);
    this.name = "SsrfBlockedError";
    this.code = code;
  }
}

export interface ValidatedOutboundUrl {
  url: URL;
  allowedByAllowlist: boolean;
  resolvedIps: string[];
}

export interface SsrfFetchOptions {
  binary?: boolean;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  redirect?: "error";
  checkRedirect?: (next: URL) => void;
  maxBytes?: number;
}

export interface SsrfFetchResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let result = 0;
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (octet < 0 || octet > 255) {
      return null;
    }
    result = ((result << 8) | octet) >>> 0;
  }
  return result;
}

function isBlockedIpv4Uint32(ip: number): boolean {
  const a = (ip >>> 24) & 0xff;
  const b = (ip >>> 16) & 0xff;
  const c = (ip >>> 8) & 0xff;

  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918 / Docker / Cloudron)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224 && a <= 239) return true; // 224.0.0.0/4 (multicast)
  if (a >= 240) return true; // 240.0.0.0/4 (reserved / 255.255.255.255 broadcast)

  return false;
}

function parseIpv6ToBigInt(rawIp: string): bigint | null {
  if (rawIp.includes("%")) {
    return null;
  }
  let addr = rawIp.toLowerCase();

  // Convert trailing embedded IPv4 dotted quad if present (e.g., ::ffff:127.0.0.1)
  const lastColon = addr.lastIndexOf(":");
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes(".")) {
    const ipv4Part = addr.slice(lastColon + 1);
    const v4 = parseIpv4ToUint32(ipv4Part);
    if (v4 === null) {
      return null;
    }
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonIndex = addr.indexOf("::");
  let groups: string[];

  if (doubleColonIndex !== -1) {
    if (addr.indexOf("::", doubleColonIndex + 2) !== -1) {
      return null; // Multiple :: occurrences
    }
    const leftRaw = addr.slice(0, doubleColonIndex);
    const rightRaw = addr.slice(doubleColonIndex + 2);
    const left = leftRaw.length > 0 ? leftRaw.split(":") : [];
    const right = rightRaw.length > 0 ? rightRaw.split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) {
      return null;
    }
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    groups = addr.split(":");
    if (groups.length !== 8) {
      return null;
    }
  }

  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) {
      return null;
    }
    value = (value << 16n) | BigInt(Number.parseInt(group, 16));
  }
  return value;
}

function isBlockedIpv6BigInt(val: bigint): boolean {
  // Unspecified ::/128, Loopback ::1/128, and deprecated IPv4-compatible ::/96
  if (val >> 32n === 0n) {
    return true;
  }
  // IPv4-mapped IPv6 ::ffff:0:0/96
  if (val >> 32n === 0xffffn) {
    return true;
  }
  // IPv6 ULA fc00::/7
  if (val >> 121n === 0x7en) {
    return true;
  }
  // Link-local fe80::/10
  if (val >> 118n === 0x3fan) {
    return true;
  }
  // Deprecated site-local fec0::/10
  if (val >> 118n === 0x3fbn) {
    return true;
  }
  // Multicast ff00::/8
  if (val >> 120n === 0xffn) {
    return true;
  }
  // Discard-only 100::/64
  if (val >> 64n === 0x0100000000000000n) {
    return true;
  }
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (val >> 32n === 0x0064ff9b0000000000000000n || val >> 80n === 0x0064ff9b0001n) {
    return true;
  }
  // Teredo 2001::/32
  if (val >> 96n === 0x20010000n) {
    return true;
  }
  // Benchmarking 2001:2::/48
  if (val >> 80n === 0x200100020000n) {
    return true;
  }
  // Documentation 2001:db8::/32
  if (val >> 96n === 0x20010db8n) {
    return true;
  }
  // 6to4 2002::/16 — check embedded IPv4
  if (val >> 112n === 0x2002n) {
    const embeddedV4 = Number((val >> 80n) & 0xffffffffn);
    if (isBlockedIpv4Uint32(embeddedV4)) {
      return true;
    }
  }
  // Outside Global Unicast 2000::/3
  if (val >> 125n !== 1n) {
    return true;
  }

  return false;
}

export function isBlockedIp(rawIp: string): boolean {
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, "");
  if (!trimmed) {
    return true;
  }
  if (trimmed.includes("%")) {
    return true;
  }
  const family = net.isIP(trimmed);
  if (family === 4) {
    const parsed = parseIpv4ToUint32(trimmed);
    return parsed === null || isBlockedIpv4Uint32(parsed);
  }
  if (family === 6) {
    const parsed = parseIpv6ToBigInt(trimmed);
    return parsed === null || isBlockedIpv6BigInt(parsed);
  }
  return true;
}

function unbracketHost(hostname: string): string {
  const lower = hostname.toLowerCase();
  if (lower.startsWith("[") && lower.endsWith("]")) {
    return lower.slice(1, -1);
  }
  return lower;
}

function isAllowedInternalHost(url: URL, allowedInternalHosts?: string[]): boolean {
  if (!allowedInternalHosts || allowedInternalHosts.length === 0) {
    return false;
  }

  const hostUnbracketed = unbracketHost(url.hostname);
  const hostLower = url.hostname.toLowerCase();
  const effectivePort = url.port || (url.protocol === "https:" ? "443" : "80");

  for (const rawEntry of allowedInternalHosts) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry || entry.includes("*")) {
      continue;
    }

    if (entry.startsWith("[")) {
      const bracketMatch = entry.match(/^(\[[^\]]+\])(?::(\d+))?$/);
      if (!bracketMatch) continue;
      const entryHost = bracketMatch[1];
      const entryPort = bracketMatch[2];
      if (hostLower === entryHost) {
        if (!entryPort || effectivePort === entryPort) {
          return true;
        }
      }
      continue;
    }

    const firstColon = entry.indexOf(":");
    const lastColon = entry.lastIndexOf(":");
    if (firstColon !== -1 && firstColon === lastColon) {
      const entryHost = entry.slice(0, firstColon);
      const entryPort = entry.slice(firstColon + 1);
      if (/^\d+$/.test(entryPort) && hostUnbracketed === entryHost && effectivePort === entryPort) {
        return true;
      }
    } else if (hostUnbracketed === entry || hostLower === entry) {
      return true;
    }
  }

  return false;
}

export async function validateOutboundUrl(
  rawUrl: string,
  allowedInternalHosts?: string[]
): Promise<ValidatedOutboundUrl> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(`Invalid URL: ${rawUrl}`, "INVALID_URL");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfBlockedError(
      `Unsupported URL scheme "${url.protocol}": only http: and https: are allowed`,
      "INVALID_SCHEME"
    );
  }

  if (url.username || url.password) throw new SsrfBlockedError("Credentials in URL are not permitted");
  if (!url.hostname) {
    throw new SsrfBlockedError("URL hostname is empty", "INVALID_HOST");
  }

  if (isAllowedInternalHost(url, allowedInternalHosts)) {
    return { url, allowedByAllowlist: true, resolvedIps: [] };
  }

  const host = unbracketHost(url.hostname);

  if (host === "localhost" || host.endsWith(".localhost")) {
    throw new SsrfBlockedError(`Blocked loopback hostname: ${host}`);
  }

  if (net.isIP(host) !== 0) {
    if (isBlockedIp(host)) {
      throw new SsrfBlockedError(`Blocked private or reserved IP address: ${host}`);
    }
    return { url, allowedByAllowlist: false, resolvedIps: [host] };
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new SsrfBlockedError(`DNS lookup failed for ${host}: ${msg}`, "DNS_FAILURE");
  }

  if (!addresses || addresses.length === 0) {
    throw new SsrfBlockedError(`DNS lookup returned no addresses for ${host}`, "DNS_EMPTY");
  }

  const resolvedIps: string[] = [];
  for (const record of addresses) {
    resolvedIps.push(record.address);
    if (isBlockedIp(record.address)) {
      throw new SsrfBlockedError(
        `Blocked outbound request to ${host}: resolved to private/reserved IP ${record.address}`
      );
    }
  }

  return { url, allowedByAllowlist: false, resolvedIps };
}

interface PinnedHopResponse {
  status: number;
  headers: Record<string, string>;
  location?: string;
  body: string;
}

// Let Node try all vetted addresses (including IPv4 on v6-less hosts).
// Using one lookup callback also avoids replaying POSTs on application errors.
export function pinnedOptions(target: ValidatedOutboundUrl): https.RequestOptions & {autoSelectFamily:true} {
  const { url, resolvedIps, allowedByAllowlist } = target;
  const literal = net.isIP(unbracketHost(url.hostname));
  const addresses = resolvedIps.map(address => ({address, family: net.isIP(address)}));
  if (addresses.some(a => !a.family) || (!literal && !allowedByAllowlist && !addresses.length))
    throw new SsrfBlockedError("Missing verified IP address");
  const lookup: net.LookupFunction = (_hostname, options, callback) => {
    if (options.all) process.nextTick(() => callback(null, addresses));
    else process.nextTick(() => callback(null, addresses[0].address, addresses[0].family));
  };
  return {
    agent: false,
    autoSelectFamily: true,
    ...(addresses.length ? {lookup} : {}),
    ...(url.protocol === "https:" && !literal ? {servername:url.hostname} : {})
  };
}

function performPinnedHttpRequest(params: {
  binary?: boolean;
  validated: ValidatedOutboundUrl;
  method: string;
  headers: Record<string, string>;
  body?: string;
  maxBytes: number;
  signal: AbortSignal;
}): Promise<PinnedHopResponse> {
  const { validated, method, headers, body, maxBytes, signal } = params;

  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new Error("Outbound fetch aborted")
    );
  }

  const requestHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!/^(?:host|content-length|transfer-encoding|connection|upgrade|trailer|expect|proxy-authorization)$/i.test(k)) {
      requestHeaders[k] = v;
    }
  }

  const hasBody = body !== undefined && method !== "GET" && method !== "HEAD";
  if (hasBody) {
    const hasLengthOrChunked = Object.keys(requestHeaders).some((k) => {
      const lower = k.toLowerCase();
      return lower === "content-length" || lower === "transfer-encoding";
    });
    if (!hasLengthOrChunked) {
      requestHeaders["content-length"] = String(Buffer.byteLength(body, "utf8"));
    }
  }

  const isHttps = validated.url.protocol === "https:";
  const reqOptions: https.RequestOptions = {
    ...pinnedOptions(validated), method, headers: requestHeaders, signal
  };

  return new Promise<PinnedHopResponse>((resolve, reject) => {
    let settled = false;

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      if (signal.aborted && signal.reason instanceof Error) {
        reject(signal.reason);
      } else {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };

    const req = (isHttps ? https : http).request(validated.url, reqOptions, (res) => {
      const status = res.statusCode ?? 0;
      const responseHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) {
        if (v !== undefined) {
          responseHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
        }
      }

      if (REDIRECT_STATUS_CODES.has(status)) {
        const rawLoc = res.headers.location;
        const location = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc;
        settled = true;
        res.destroy();
        req.destroy();
        resolve({ status, headers: responseHeaders, location, body: "" });
        return;
      }

      const declaredLen = responseHeaders["content-length"];
      if (declaredLen !== undefined) {
        const parsedLen = Number.parseInt(declaredLen, 10);
        if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
          settled = true;
          res.destroy();
          req.destroy();
          reject(
            new SsrfBlockedError(
              `Response size (${parsedLen} bytes) exceeds limit (${maxBytes} bytes)`,
              "MAX_BYTES_EXCEEDED"
            )
          );
          return;
        }
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let ended = false;

      res.on("data", (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
          settled = true;
          res.destroy();
          req.destroy();
          reject(
            new SsrfBlockedError(
              `Response size exceeds limit (${maxBytes} bytes)`,
              "MAX_BYTES_EXCEEDED"
            )
          );
          return;
        }
        chunks.push(buf);
      });

      res.on("end", () => {
        ended = true;
        if (settled) return;
        settled = true;
        resolve({
          status,
          headers: responseHeaders,
          body: Buffer.concat(chunks).toString(params.binary ? "latin1" : "utf8")
        });
      });

      res.on("error", fail);
      res.on("close", () => {
        if (!settled && !ended) {
          fail(new Error("Response stream closed prematurely"));
        }
      });
    });

    req.on("error", fail);

    if (hasBody && body.length > 0) {
      req.write(body, "utf8");
    }
    req.end();
  });
}

export async function ssrfSafeFetch(
  rawUrl: string,
  options: SsrfFetchOptions = {},
  allowedInternalHosts?: string[]
): Promise<SsrfFetchResponse> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120_000 ||
      !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > 16 * 1024 * 1024)
    throw new SsrfBlockedError("Invalid fetch limits", "INVALID_LIMIT");
  let method = (options.method ?? "GET").toUpperCase();
  let body: string | undefined = options.body;
  let headers: Record<string, string> = { ...(options.headers ?? {}) };

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Outbound fetch timed out after ${timeoutMs} ms`));
  }, timeoutMs);

  try {
    let currentValidated = await validateOutboundUrl(rawUrl, allowedInternalHosts);
    let currentUrl = currentValidated.url.toString();

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const response = await performPinnedHttpRequest({
        validated: currentValidated,
        binary: options.binary,
        method,
        headers,
        body: method !== "GET" && method !== "HEAD" ? body : undefined,
        maxBytes,
        signal: controller.signal
      });

      if (REDIRECT_STATUS_CODES.has(response.status)) {
        if (options.redirect === "error") throw new SsrfBlockedError("Redirect refused", "INVALID_REDIRECT");
        const location = response.location;
        if (!location) {
          throw new SsrfBlockedError(
            `Redirect response (${response.status}) missing Location header`,
            "INVALID_REDIRECT"
          );
        }
        if (hop >= MAX_REDIRECT_HOPS) {
          throw new SsrfBlockedError(
            `Too many redirects (exceeded ${MAX_REDIRECT_HOPS} hops)`,
            "TOO_MANY_REDIRECTS"
          );
        }

        const nextUrlObj = new URL(location, currentUrl);
        options.checkRedirect?.(nextUrlObj);
        const nextUrl = nextUrlObj.toString();
        const nextValidated = await validateOutboundUrl(nextUrl, allowedInternalHosts);

        if (nextValidated.url.origin !== currentValidated.url.origin) {
          const sanitizedHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(headers)) {
            const lower = k.toLowerCase();
            if (lower !== "authorization" && lower !== "cookie" && lower !== "x-api-key" && lower !== "x-goog-api-key") {
              sanitizedHeaders[k] = v;
            }
          }
          headers = sanitizedHeaders;
        }

        if (
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && method === "POST")
        ) {
          method = "GET";
          body = undefined;
          for (const k of Object.keys(headers)) {
            const lower = k.toLowerCase();
            if (lower === "content-length" || lower === "content-type") {
              delete headers[k];
            }
          }
        }

        currentValidated = nextValidated;
        currentUrl = nextValidated.url.toString();
        continue;
      }

      return {
        status: response.status,
        headers: response.headers,
        body: response.body
      };
    }

    throw new SsrfBlockedError(
      `Too many redirects (exceeded ${MAX_REDIRECT_HOPS} hops)`,
      "TOO_MANY_REDIRECTS"
    );
  } finally {
    clearTimeout(timer);
  }
}
