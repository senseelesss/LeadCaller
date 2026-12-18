import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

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
    inRange("224.0.0.0", 4) || // multicast
    inRange("240.0.0.0", 4) || // reserved
    ip === "255.255.255.255"
  );
}

function normalizeIPv6(ip: string): string {
  // Expand :: and lowercase for prefix checks.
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
  if (normalized === "0000:0000:0000:0000:0000:0000:0000:0001") return true; // ::1
  if (normalized === "0000:0000:0000:0000:0000:0000:0000:0000") return true; // ::
  // Unique local fc00::/7
  const first = Number.parseInt(normalized.slice(0, 4), 16);
  if ((first & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((first & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((first & 0xff00) === 0xff00) return true;
  // IPv4-mapped ::ffff:x.x.x.x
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
    // Also handle dotted quad form already expanded oddly
  }
  // Common dotted form inside brackets already handled via isIP === 4 path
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

/**
 * Throws UnsafeUrlError if the URL is not a safe public http(s) target.
 * Performs scheme/host/port checks and DNS resolution of all addresses.
 */
export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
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
    if (isPrivateOrReservedIPv4(hostname)) {
      throw new UnsafeUrlError(`Blocked private/reserved IPv4: ${hostname}`);
    }
    return parsed;
  }
  if (literalKind === 6) {
    if (isPrivateOrReservedIPv6(hostname)) {
      throw new UnsafeUrlError(`Blocked private/reserved IPv6: ${hostname}`);
    }
    return parsed;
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
    if (family === 4 || isIP(address) === 4) {
      if (isPrivateOrReservedIPv4(address)) {
        throw new UnsafeUrlError(`Resolved private/reserved IPv4: ${address}`);
      }
    } else if (family === 6 || isIP(address) === 6) {
      if (isPrivateOrReservedIPv6(address)) {
        throw new UnsafeUrlError(`Resolved private/reserved IPv6: ${address}`);
      }
    } else {
      throw new UnsafeUrlError(`Unrecognized resolved address: ${address}`);
    }
  }

  return parsed;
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

async function readBodyLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    return text.slice(0, maxBytes);
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      chunks.push(value.slice(0, Math.max(0, maxBytes - (total - value.byteLength))));
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      break;
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(Math.min(total, maxBytes));
  let offset = 0;
  for (const chunk of chunks) {
    const remaining = merged.length - offset;
    if (remaining <= 0) break;
    merged.set(chunk.subarray(0, remaining), offset);
    offset += Math.min(chunk.length, remaining);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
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
    let current = await assertSafePublicUrl(rawUrl);
    let redirects = 0;

    while (true) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(current.toString(), {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: {
            "User-Agent": "LeadCaller-Scout/0.1 (+research; respectful)",
            Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
          },
        });

        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get("location");
          if (!location) {
            return {
              url: current.toString(),
              title: "",
              text: "",
              ok: false,
              error: `Redirect without Location header (${res.status})`,
            };
          }
          redirects += 1;
          if (redirects > MAX_REDIRECTS) {
            return {
              url: current.toString(),
              title: "",
              text: "",
              ok: false,
              error: "Too many redirects",
            };
          }
          const nextUrl = new URL(location, current).toString();
          current = await assertSafePublicUrl(nextUrl);
          continue;
        }

        if (!res.ok) {
          return {
            url: current.toString(),
            title: "",
            text: "",
            ok: false,
            error: `HTTP ${res.status}`,
          };
        }

        const body = await readBodyLimited(res, MAX_RESPONSE_BYTES);
        const { title, text } = stripHtml(body);
        return { url: current.toString(), title, text, ok: true };
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      url: rawUrl,
      title: "",
      text: "",
      ok: false,
      error: message,
    };
  }
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResult {
  query: string;
  results: WebSearchResultItem[];
  provider: "apify" | "ddg" | "none";
}

async function searchViaApify(query: string, token: string): Promise<WebSearchResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), APIFY_TIMEOUT_MS);
  try {
    const endpoint =
      `https://api.apify.com/v2/acts/apify~google-search-scraper/run-sync-get-dataset-items` +
      `?token=${encodeURIComponent(token)}`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        queries: query,
        maxPagesPerQuery: 1,
        resultsPerPage: 5,
        languageCode: "en",
        mobileResults: false,
      }),
      signal: controller.signal,
    });

    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    const items = Array.isArray(data) ? data : [];
    const results: WebSearchResultItem[] = [];

    for (const item of items) {
      const organic = (item as { organicResults?: unknown }).organicResults;
      if (!Array.isArray(organic)) continue;
      for (const row of organic) {
        const r = row as { title?: string; url?: string; description?: string; snippet?: string };
        if (r.url && r.title) {
          results.push({
            title: String(r.title).slice(0, 200),
            url: String(r.url),
            snippet: String(r.description ?? r.snippet ?? "").slice(0, 400),
          });
        }
        if (results.length >= 5) break;
      }
      if (results.length >= 5) break;
    }

    return { query, results, provider: "apify" };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseDuckDuckGoHtml(html: string): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];

  // html.duckduckgo.com result links
  const linkRe =
    /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(html)) !== null) {
    const url = decodeHtmlEntities(match[1] ?? "").trim();
    const title = decodeHtmlEntities(match[2]?.replace(/<[^>]+>/g, "") ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (!url || !title || !/^https?:\/\//i.test(url)) continue;
    results.push({ title, url, snippet: "" });
    if (results.length >= 5) break;
  }

  if (results.length === 0) {
    // lite.duckduckgo.com style
    const liteRe = /<a[^>]+rel="nofollow"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    while ((match = liteRe.exec(html)) !== null) {
      const url = decodeHtmlEntities(match[1] ?? "").trim();
      const title = decodeHtmlEntities(match[2]?.replace(/<[^>]+>/g, "") ?? "")
        .replace(/\s+/g, " ")
        .trim();
      if (!url || !title || !/^https?:\/\//i.test(url)) continue;
      if (url.includes("duckduckgo.com")) continue;
      results.push({ title, url, snippet: "" });
      if (results.length >= 5) break;
    }
  }

  // Snippets from result__snippet when present
  const snippetRe = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<td[^>]*class="[^"]*result-snippet[^"]*"[^>]*>([\s\S]*?)<\/td>/gi;
  const snippets: string[] = [];
  while ((match = snippetRe.exec(html)) !== null) {
    const raw = match[1] ?? match[2] ?? "";
    snippets.push(
      decodeHtmlEntities(raw.replace(/<[^>]+>/g, ""))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 400)
    );
  }
  for (let i = 0; i < results.length; i += 1) {
    if (snippets[i]) results[i]!.snippet = snippets[i]!;
  }

  return results;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

async function searchViaDuckDuckGo(query: string): Promise<WebSearchResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      method: "GET",
      signal: controller.signal,
      headers: {
        "User-Agent": "LeadCaller-Scout/0.1 (+research; respectful)",
        Accept: "text/html",
      },
    });
    if (!res.ok) return null;
    const html = await readBodyLimited(res, MAX_RESPONSE_BYTES);
    const results = parseDuckDuckGoHtml(html);
    return { query, results, provider: "ddg" };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function webSearch(query: string): Promise<WebSearchResult> {
  const q = query.trim();
  if (!q) {
    return { query, results: [], provider: "none" };
  }

  const token = process.env.APIFY_API_TOKEN?.trim();
  if (token) {
    const apify = await searchViaApify(q, token);
    if (apify) return apify;
  }

  const ddg = await searchViaDuckDuckGo(q);
  if (ddg) return ddg;

  return { query: q, results: [], provider: "none" };
}
