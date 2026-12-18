import { createClient } from "@supabase/supabase-js";
import type { Brief, CloserDeliveryStatus, Result, Transcript } from "@/lib/contracts";
import { isGrokConfigured } from "@/lib/grok";

export type IntegrationDelivery = CloserDeliveryStatus["supabase"];

export interface IntegrationModes {
  grok: boolean;
  mazed: boolean;
  apify: boolean;
  supabase: boolean;
  telegram: boolean;
}

function envSet(...keys: string[]): boolean {
  return keys.every((key) => {
    const value = process.env[key];
    return Boolean(value && value.trim().length > 0);
  });
}

function supabaseServiceKey(): string | undefined {
  // Prefer SUPABASE_SERVICE_KEY; keep SERVICE_ROLE_KEY as legacy fallback.
  return (
    process.env.SUPABASE_SERVICE_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    undefined
  );
}

function telegramChatId(): string | undefined {
  // Prefer MANAGER_CHAT_ID; keep TELEGRAM_CHAT_ID as legacy fallback.
  return (
    process.env.MANAGER_CHAT_ID?.trim() ||
    process.env.TELEGRAM_CHAT_ID?.trim() ||
    undefined
  );
}

export function getIntegrationModes(): IntegrationModes {
  return {
    grok: isGrokConfigured(),
    mazed: envSet("MAZED_API_KEY"),
    apify: envSet("APIFY_TOKEN") || envSet("APIFY_API_TOKEN"),
    supabase: Boolean(process.env.SUPABASE_URL?.trim() && supabaseServiceKey()),
    telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim() && telegramChatId()),
  };
}

export async function syncToSupabase(
  leadId: string,
  result: Result,
  transcript: Transcript,
  brief?: Brief
): Promise<IntegrationDelivery> {
  const url = process.env.SUPABASE_URL?.trim();
  const serviceKey = supabaseServiceKey();

  if (!url || !serviceKey) {
    return {
      sent: false,
      mode: "mock",
      detail:
        "Preview mode (SUPABASE_URL / SUPABASE_SERVICE_KEY not configured)",
    };
  }

  try {
    const supabase = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const row = {
      lead_id: leadId,
      score: result.score,
      score_reason: result.score_reason,
      next_step: result.next_step,
      followup_email: result.followup_email,
      telegram_card: result.telegram_card,
      transcript,
      brief: brief ?? null,
      outcome: transcript.outcome,
      meeting: transcript.meeting,
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase.from("lead_results").upsert(row, {
      onConflict: "lead_id",
    });

    if (error) {
      return {
        sent: false,
        mode: "live",
        detail: `Supabase upsert failed: ${error.message}`,
      };
    }

    return {
      sent: true,
      mode: "live",
      detail: "Synced to Supabase lead_results",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown Supabase error";
    return {
      sent: false,
      mode: "live",
      detail: `Supabase sync error: ${message}`,
    };
  }
}

export async function sendTelegramCard(cardText: string): Promise<IntegrationDelivery> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = telegramChatId();

  if (!token || !chatId) {
    return {
      sent: false,
      mode: "mock",
      detail:
        "Preview mode (TELEGRAM_BOT_TOKEN / MANAGER_CHAT_ID not configured)",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: cardText,
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        sent: false,
        mode: "live",
        detail: `Telegram API error (${res.status})`,
      };
    }

    return {
      sent: true,
      mode: "live",
      detail: "Telegram manager card sent",
    };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      sent: false,
      mode: "live",
      detail: aborted ? "Telegram request timed out" : "Telegram send failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

export function emailPreviewStatus(): CloserDeliveryStatus["email"] {
  return {
    sent: false,
    mode: "preview",
    detail: "Follow-up email preview only — not sent",
  };
}
