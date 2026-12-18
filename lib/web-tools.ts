import http from "node:http";
import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";

const FETCH_TIMEOUT_MS = 5_000;
const SEARCH_TIMEOUT_MS = 5_000;
const APIFY_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_TEXT_CHARS = 4_000;
const MAX_REDIRECTS = 3;

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

export interface ResolvedSafeUrl {
  url: URL;
  /** First public address after DNS check — used to pin the TCP connect (anti DNS rebinding). */
  pinnedAddress: string;
  pinnedFamily: 4 | 6;
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`Invalid IPv4 address: ${ip}`);
  }
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

function isPrivateOrReservedIPv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  const inRange = (base: string, bits: number) => {
    const baseInt = ipv4ToInt(base);
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (baseInt & mask);
  };

  return (
    inRange("0.0.0.0", 8) ||
    inRange("10.0.0.0", 8) ||
    inRange("127.0.0.0", 8) ||
    inRange("169.254.0.0", 16) ||
    inRange("172.16.0.0", 12) ||
    inRange("192.168.0.0", 16) ||
    inRange("100.64.0.0", 10) ||
    inRange("224.0.0.0", 4) ||
    inRange("240.0.0.0", 4) ||
    ip === "255.255.255.255"
  );
}

function normalizeIPv6(ip: string): string {
  const lower = ip.toLowerCase();
  if (!lower.includes("::")) {
    const parts = lower.split(":");
    return parts.map((p) => p.padStart(4, "0")).join(":");
  }
  const [head, tail] = lower.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = tail ? tail.split(":") : [];
  const missing = 8 - (headParts.length + tailParts.length);
  const mid = Array.from({ length: Math.max(missing, 0) }, () => "0000");
  return [...headParts, ...mid, ...tailParts].map((p) => p.padStart(4, "0")).join(":");
}

function isPrivateOrReservedIPv6(ip: string): boolean {
  const normalized = normalizeIPv6(ip);
  if (normalized === "0000:0000:0000:0000:0000:0000:0000:0001") return true;
  if (normalized === "0000:0000:0000:0000:0000:0000:0000:0000") return true;
  const first = Number.parseInt(normalized.slice(0, 4), 16);
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xff00) === 0xff00) return true;
  if (normalized.startsWith("0000:0000:0000:0000:0000:ffff:")) {
    const mappedHex = normalized.slice("0000:0000:0000:0000:0000:ffff:".length);
    const [hi, lo] = mappedHex.split(":");
    if (hi && lo && hi.length <= 4 && lo.length <= 4) {
      const a = Number.parseInt(hi.slice(0, 2) || "0", 16);
      const b = Number.parseInt(hi.slice(2) || "0", 16);
      const c = Number.parseInt(lo.slice(0, 2) || "0", 16);
      const d = Number.parseInt(lo.slice(2) || "0", 16);
      const v4 = `${a}.${b}.${c}.${d}`;
      if (isIP(v4) === 4) return isPrivateOrReservedIPv4(v4);
    }
  }
  const dotted = ip.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (dotted?.[1] && isIP(dotted[1]) === 4) {
    return isPrivateOrReservedIPv4(dotted[1]);
  }
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal") return true;
  if (host === "metadata" || host.endsWith(".metadata")) return true;
  return false;
}

function assertAddressPublic(address: string, family: number): void {
  if (family === 4 || isIP(address) === 4) {
    if (isPrivateOrReservedIPv4(address)) {
      throw new UnsafeUrlError(`Resolved private/reserved IPv4: ${address}`);
    }
    return;
  }
  if (family === 6 || isIP(address) === 6) {
    if (isPrivateOrReservedIPv6(address)) {
      throw new UnsafeUrlError(`Resolved private/reserved IPv6: ${address}`);
    }
    return;
  }
  throw new UnsafeUrlError(`Unrecognized resolved address: ${address}`);
}

/**
 * Throws UnsafeUrlError if the URL is not a safe public http(s) target.
 * Returns the URL plus a pinned public IP so connect cannot be rebound.
 */
export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  const resolved = await resolveSafePublicUrl(rawUrl);
  return resolved.url;
}

export async function resolveSafePublicUrl(rawUrl: string): Promise<ResolvedSafeUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UnsafeUrlError(`Only http/https URLs are allowed (got ${parsed.protocol})`);
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError("URLs with credentials are not allowed");
  }

  const port = parsed.port || "";
  if (port && port !== "80" && port !== "443") {
    throw new UnsafeUrlError(`Non-standard port not allowed: ${port}`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isBlockedHostname(hostname)) {
    throw new UnsafeUrlError(`Blocked hostname: ${hostname}`);
  }

  const literalKind = isIP(hostname);
  if (literalKind === 4) {
    assertAddressPublic(hostname, 4);
    return { url: parsed, pinnedAddress: hostname, pinnedFamily: 4 };
  }
  if (literalKind === 6) {
    assertAddressPublic(hostname, 6);
    return { url: parsed, pinnedAddress: hostname, pinnedFamily: 6 };
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(hostname, { all: true });
  } catch {
    throw new UnsafeUrlError(`DNS lookup failed for host: ${hostname}`);
  }

  if (!addresses.length) {
    throw new UnsafeUrlError(`No DNS records for host: ${hostname}`);
  }

  for (const { address, family } of addresses) {
    assertAddressPublic(address, family);
  }

  const first = addresses[0]!;
  const family: 4 | 6 = first.family === 6 || isIP(first.address) === 6 ? 6 : 4;
  return { url: parsed, pinnedAddress: first.address, pinnedFamily: family };
}

function stripHtml(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1]?.replace(/\s+/g, " ").trim() ?? "";

  let cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length > MAX_TEXT_CHARS) {
    cleaned = cleaned.slice(0, MAX_TEXT_CHARS);
  }

  return { title, text: cleaned };
}

function pinnedLookup(address: string, family: 4 | 6): LookupFunction {
  return ((_hostname, options, callback) => {
    const cb =
      typeof options === "function"
        ? options
        : (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void);
    cb(null, address, family);
  }) as LookupFunction;
}

interface PinnedHttpResult {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

async function pinnedRequest(
  target: ResolvedSafeUrl,
  signal: AbortSignal
): Promise<PinnedHttpResult> {
  const { url, pinnedAddress, pinnedFamily } = target;
  const lib = url.protocol === "https:" ? https : http;
  const port = url.port
    ? Number(url.port)
    : url.protocol === "https:"
      ? 443
      : 80;

  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: pinnedAddress,
        port,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: {
          Host: url.host,
          "User-Agent": "LeadCaller-Scout/0.1 (+research; respectful)",
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
          Connection: "close",
        },
        lookup: pinnedLookup(pinnedAddress, pinnedFamily),
        servername: url.hostname.replace(/^\[|\]$/g, ""),
        timeout: FETCH_TIMEOUT_MS,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          if (total >= MAX_RESPONSE_BYTES) return;
          const remaining = MAX_RESPONSE_BYTES - total;
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          chunks.push(slice);
          total += slice.length;
          if (total >= MAX_RESPONSE_BYTES) {
            res.destroy();
          }
        });
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
        res.on("error", reject);
      }
    );

    const onAbort = () => {
      req.destroy(new Error("aborted"));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

export interface FetchPageResult {
  url: string;
  title: string;
  text: string;
  ok: boolean;
  error?: string;
}

export async function fetchPage(rawUrl: string): Promise<FetchPageResult> {
  try {
    let current = await resolveSafePublicUrl(rawUrl);
    let redirects = 0;

    while (true) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        // Re-resolve immediately before connect to shrink the DNS-rebinding window,
        // then pin TCP to that public IP (custom lookup) so mid-flight rebinding cannot
        // steer the socket at a private address.
        current = await resolveSafePublicUrl(current.url.toString());
        const res = await pinnedRequest(current, controller.signal);

        if (res.statusCode >= 300 && res.statusCode < 400) {
          const location = Array.isArray(res.headers.location)
            ? res.headers.location[0]
            : res.headers.location;
          if (!location) {
            return {
              url: current.url.toString(),
              title: "",
              text: "",
              ok: false,
              error: `Redirect without Location header (${res.statusCode})`,
            };
          }
          redirects += 1;
          if (redirects > MAX_REDIRECTS) {
            return {
              url: current.url.toString(),
              title: "",
              text: "",
              ok: false,
              error: "Too many redirects",
            };
          }
          const nextUrl = new URL(location, current.url).toString();
          current = await resolveSafePublicUrl(nextUrl);
          continue;
        }

        if (res.statusCode < 200 || res.statusCode >= 300) {
          return {
            url: current.url.toString(),
            title: "",
            text: "",
            ok: false,
            error: `HTTP ${res.statusCode}`,
          };
        }

        const { title, text } = stripHtml(res.body);
        return { url: current.url.toString(), title, text, ok: true };
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (error) {
    const message =
      error instanceof UnsafeUrlError
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error);
    return {
      url: rawUrl,
      title: "",
      text: "",
      ok: false,
      error: message,
    };
  }
}

export interface WebSearchResult {
  query: string;
  results: Array<{ title: string; url: string; snippet: string }>;
  provider: "apify" | "ddg" | "none";
}

async function searchApify(query: string): Promise<WebSearchResult | null> {
  const token = process.env.APIFY_API_TOKEN?.trim();
  if (!token) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), APIFY_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://api.apify.com/v2/acts/apify~google-search-scraper/run-sync-get-dataset-items?token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          queries: query,
          maxPagesPerQuery: 1,
          resultsPerPage: 5,
        }),
      }
    );
    if (!res.ok) return null;
    const items = (await res.json()) as Array<{
      title?: string;
      url?: string;
      description?: string;
      organicResults?: Array<{ title?: string; url?: string; description?: string }>;
    }>;

    const results: WebSearchResult["results"] = [];
    for (const item of items ?? []) {
      if (item.organicResults) {
        for (const organic of item.organicResults) {
          if (organic.url && organic.title) {
            results.push({
              title: organic.title,
              url: organic.url,
              snippet: organic.description ?? "",
            });
          }
        }
      } else if (item.url && item.title) {
        results.push({
          title: item.title,
          url: item.url,
          snippet: item.description ?? "",
        });
      }
    }
    return { query, results: results.slice(0, 5), provider: "apify" };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function searchDuckDuckGo(query: string): Promise<WebSearchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      {
        method: "GET",
        signal: controller.signal,
        headers: {
          "User-Agent": "LeadCaller-Scout/0.1",
          Accept: "text/html",
        },
      }
    );
    if (!res.ok) {
      return { query, results: [], provider: "none" };
    }
    const html = await res.text();
    const results: WebSearchResult["results"] = [];
    const re =
      /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|td|div)>)?/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(html)) && results.length < 5) {
      const url = match[1] ?? "";
      const title = (match[2] ?? "").replace(/<[^>]+>/g, "").trim();
      const snippet = (match[3] ?? "").replace(/<[^>]+>/g, "").trim();
      if (url.startsWith("http") && title) {
        results.push({ title, url, snippet });
      }
    }
    return { query, results, provider: results.length ? "ddg" : "none" };
  } catch {
    return { query, results: [], provider: "none" };
  } finally {
    clearTimeout(timer);
  }
}

export async function webSearch(query: string): Promise<WebSearchResult> {
  const apify = await searchApify(query);
  if (apify && apify.results.length > 0) return apify;
  return searchDuckDuckGo(query);
}
