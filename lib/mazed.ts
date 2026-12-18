import type {
  Brief,
  CallerLiveState,
  Transcript,
  TranscriptTurn,
} from "@/lib/contracts";
import type { GrokToolDefinition } from "@/lib/grok";

/**
 * Mazed Percept-1 integration for LeadCaller.
 *
 * Official docs: https://percept.mazed.ai
 * Protocol: LiveKit Agents + `livekit-plugins-mazed` (Python).
 * Default API: https://percept.mazed.ai (override only if Mazed says so).
 *
 * There is no invented Node speech-to-speech client here. Live calls go:
 * browser (livekit-client) → LiveKit room → voice-agent/agent.py →
 * mazed.realtime.RealtimeModel(voice="sophie").
 */

export type MazedVoice = "sophie" | "derek";

export const MAZED_DEFAULT_API_URL = "https://percept.mazed.ai";
export const MAZED_DOCS_URL = "https://percept.mazed.ai";

export const MAZED_PERCEPT1_DEFAULTS = {
  model: "percept-1" as const,
  voice: "sophie" as MazedVoice,
  english_only_beta: true,
};

export interface MazedSessionConfig {
  model: "percept-1";
  agent: {
    name: string;
    system_prompt: string;
    voice: MazedVoice;
  };
  lead: {
    lead_id: string;
    name: string;
    company: string;
    language: string;
  };
  tools: GrokToolDefinition[];
  modalities: Array<"audio" | "text">;
  metadata: {
    product: string;
    call_id: string;
    brief: Brief;
  };
}

export interface MazedCallOptions {
  brief: Brief;
  systemPrompt: string;
  tools: GrokToolDefinition[];
  executeTool: (name: string, args: Record<string, unknown>) => unknown;
  getLiveState: () => CallerLiveState;
  onTurn?: (turn: TranscriptTurn, state: CallerLiveState) => void;
  onProgress?: (detail: { step: string; detail?: string }) => void;
  turnDelayMs?: number;
  timeoutMs?: number;
}

export function isMazedConfigured(): boolean {
  return Boolean(process.env.MAZED_API_KEY?.trim());
}

export function getMazedApiUrl(): string {
  return process.env.MAZED_API_URL?.trim() || MAZED_DEFAULT_API_URL;
}

export function createMazedSessionConfig(
  brief: Brief,
  systemPrompt: string,
  tools: GrokToolDefinition[],
  callId?: string
): MazedSessionConfig {
  return {
    model: MAZED_PERCEPT1_DEFAULTS.model,
    agent: {
      name: "Lena",
      system_prompt: systemPrompt,
      voice: MAZED_PERCEPT1_DEFAULTS.voice,
    },
    lead: {
      lead_id: brief.lead_id,
      name: brief.name,
      company: brief.company,
      language: brief.language,
    },
    tools,
    modalities: ["audio", "text"],
    metadata: {
      product: "LeadCaller",
      call_id: callId || `call-${brief.lead_id}`,
      brief,
    },
  };
}

/** Lightweight health probe against the official Percept API (no invented paths). */
export async function checkMazedHealth(): Promise<{
  ok: boolean;
  detail: string;
}> {
  if (!isMazedConfigured()) {
    return { ok: false, detail: "MAZED_API_KEY not set" };
  }
  try {
    const res = await fetch(`${getMazedApiUrl().replace(/\/$/, "")}/v1/health`, {
      method: "GET",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      return { ok: false, detail: `health HTTP ${res.status}` };
    }
    const data = (await res.json()) as { ok?: boolean; model?: string };
    return {
      ok: Boolean(data.ok),
      detail: data.model ? `model ${data.model}` : "ok",
    };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Node-side "run Mazed call" is not supported — Percept-1 joins a LiveKit room
 * via the Python plugin. Caller falls back to demo/grok-sim; live voice uses
 * /call + voice-agent.
 */
export async function runMazedCall(_options: MazedCallOptions): Promise<Transcript> {
  throw new Error(
    "Live Mazed voice runs through LiveKit + voice-agent (see https://percept.mazed.ai). " +
      "Use /call with LIVEKIT_* keys, or demo/grok-sim fallback."
  );
}
