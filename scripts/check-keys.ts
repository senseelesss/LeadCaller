/**
 * LeadCaller key health check — pings configured services and prints ✅/❌.
 * Exit 0 even when keys are missing (demo-friendly). Non-zero only on crash.
 *
 * Usage: npm run check:keys
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";

type CheckResult = { ok: boolean; reason: string };

function loadDotEnv(): void {
  const envPath = resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) return;
  const text = readFileSync(envPath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env) || process.env[key] === "") {
      process.env[key] = value;
    }
  }
}

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : undefined;
}

function mark(ok: boolean): string {
  return ok ? "✅" : "❌";
}

function print(name: string, result: CheckResult): void {
  console.log(`${mark(result.ok)} ${name}: ${result.reason}`);
}

async function checkXai(): Promise<CheckResult> {
  const apiKey = env("XAI_API_KEY");
  const model = env("XAI_MODEL");
  if (!apiKey) {
    return { ok: false, reason: "XAI_API_KEY not set (demo fallback OK)" };
  }

  const baseUrl = (env("XAI_BASE_URL") || "https://api.x.ai/v1").replace(/\/$/, "");
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return {
        ok: false,
        reason: `auth/list models failed (${res.status})${model ? `; XAI_MODEL=${model}` : "; XAI_MODEL unset"}`,
      };
    }
    if (!model) {
      return {
        ok: false,
        reason: "key OK (models reachable) but XAI_MODEL unset — ask on-site for current id",
      };
    }
    return { ok: true, reason: `key OK; current model XAI_MODEL=${model}` };
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    return { ok: false, reason: `xAI unreachable: ${message}` };
  }
}

async function checkTelegram(): Promise<CheckResult> {
  const token = env("TELEGRAM_BOT_TOKEN");
  const chatId = env("MANAGER_CHAT_ID") || env("TELEGRAM_CHAT_ID");
  if (!token) {
    return { ok: false, reason: "TELEGRAM_BOT_TOKEN not set" };
  }

  try {
    const meRes = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      signal: AbortSignal.timeout(8_000),
    });
    const meJson = (await meRes.json().catch(() => null)) as {
      ok?: boolean;
      result?: { username?: string };
      description?: string;
    } | null;
    if (!meRes.ok || !meJson?.ok) {
      return {
        ok: false,
        reason: `getMe failed (${meRes.status}${meJson?.description ? `: ${meJson.description}` : ""})`,
      };
    }
    const username = meJson.result?.username ? `@${meJson.result.username}` : "bot";

    if (!chatId) {
      return {
        ok: true,
        reason: `getMe OK (${username}); MANAGER_CHAT_ID unset — skip test send`,
      };
    }

    const sendRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: "LeadCaller check:keys ✅",
        disable_notification: true,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!sendRes.ok) {
      return {
        ok: false,
        reason: `getMe OK (${username}) but test send failed (${sendRes.status})`,
      };
    }
    return { ok: true, reason: `getMe OK (${username}); test message sent to MANAGER_CHAT_ID` };
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    return { ok: false, reason: `Telegram unreachable: ${message}` };
  }
}

async function checkSupabase(): Promise<CheckResult> {
  const url = env("SUPABASE_URL");
  const serviceKey = env("SUPABASE_SERVICE_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    return {
      ok: false,
      reason: "SUPABASE_URL / SUPABASE_SERVICE_KEY not set (SERVICE_ROLE_KEY legacy OK)",
    };
  }

  try {
    const supabase = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await supabase.from("lead_results").select("lead_id").limit(1);
    if (!error) {
      return { ok: true, reason: "select lead_results OK" };
    }
    const msg = error.message || "unknown error";
    // Credentials reached PostgREST even if the table is missing in a fresh project.
    if (/relation|does not exist|schema cache|Could not find the table/i.test(msg)) {
      return { ok: true, reason: `reachable (${msg.slice(0, 80)})` };
    }
    return { ok: false, reason: `query failed: ${msg.slice(0, 120)}` };
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    return { ok: false, reason: `Supabase error: ${message}` };
  }
}

async function checkApify(): Promise<CheckResult> {
  const token = env("APIFY_API_TOKEN") || env("APIFY_TOKEN");
  if (!token) {
    return { ok: false, reason: "APIFY_API_TOKEN not set (DuckDuckGo fallback OK)" };
  }

  try {
    const res = await fetch("https://api.apify.com/v2/users/me", {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ok: false, reason: `user/me failed (${res.status})` };
    }
    const data = (await res.json().catch(() => null)) as {
      data?: { username?: string; id?: string };
    } | null;
    const who = data?.data?.username || data?.data?.id || "user";
    return { ok: true, reason: `user/me OK (${who})` };
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    return { ok: false, reason: `Apify unreachable: ${message}` };
  }
}

async function checkLivekit(): Promise<CheckResult> {
  const url = env("LIVEKIT_URL");
  const apiKey = env("LIVEKIT_API_KEY");
  const apiSecret = env("LIVEKIT_API_SECRET");
  if (!url || !apiKey || !apiSecret) {
    return {
      ok: false,
      reason: "LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET not all set",
    };
  }

  try {
    const { AccessToken } = await import("livekit-server-sdk");
    const at = new AccessToken(apiKey, apiSecret, {
      identity: "leadcaller-check-keys",
      ttl: "60s",
    });
    at.addGrant({
      roomJoin: true,
      room: "leadcaller-health-check",
      canPublish: false,
      canSubscribe: false,
    });
    const token = await at.toJwt();
    if (!token || typeof token !== "string" || token.length < 20) {
      return { ok: false, reason: "token mint returned empty value" };
    }
    return { ok: true, reason: `short-lived room token minted (url=${url})` };
  } catch (error) {
    const message = error instanceof Error ? error.message : "token mint failed";
    return { ok: false, reason: `LiveKit token error: ${message}` };
  }
}

async function checkMazed(): Promise<CheckResult> {
  const key = env("MAZED_API_KEY");
  // Official default from https://percept.mazed.ai — not an invented endpoint.
  const url = (env("MAZED_API_URL") || "https://percept.mazed.ai").replace(/\/$/, "");
  if (!key) {
    return { ok: false, reason: "MAZED_API_KEY unset" };
  }
  try {
    const res = await fetch(`${url}/v1/health`, {
      method: "GET",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      return { ok: false, reason: `health HTTP ${res.status} (${url})` };
    }
    const data = (await res.json()) as { ok?: boolean; model?: string };
    if (!data.ok) {
      return { ok: false, reason: `health not ok (${url})` };
    }
    return {
      ok: true,
      reason: `Percept health ok · model=${data.model ?? "percept-1"} · ${url}`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "health failed";
    return { ok: false, reason: `Mazed health error: ${message}` };
  }
}

async function main(): Promise<void> {
  loadDotEnv();
  console.log("LeadCaller check:keys\n");

  const results: Array<[string, CheckResult]> = [
    ["xAI / Grok", await checkXai()],
    ["Telegram", await checkTelegram()],
    ["Supabase", await checkSupabase()],
    ["Apify", await checkApify()],
    ["LiveKit", await checkLivekit()],
    ["Mazed", await checkMazed()],
  ];

  for (const [name, result] of results) {
    print(name, result);
  }

  const okCount = results.filter(([, r]) => r.ok).length;
  console.log(`\n${okCount}/${results.length} services OK (exit 0 — missing keys are demo-friendly)`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`check:keys crashed: ${message}`);
  process.exit(1);
});
