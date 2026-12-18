import type { Brief, CallerLiveState, Transcript, TranscriptTurn } from "@/lib/contracts";
import type { GrokToolDefinition } from "@/lib/grok";

/**
 * Mazed voice integration surface for LeadCaller.
 *
 * IMPORTANT: Do not invent Mazed HTTP/WebSocket endpoints.
 * Official protocol/docs from the Mazed mentor must be pasted before
 * implementing a live session client here. Until then, Caller falls back
 * to demo / grok-sim, and the LiveKit + Python worker path is preferred
 * when LIVEKIT_* + MAZED_API_KEY are set with a verified Realtime base URL.
 */

export type MazedVoice = "sophie" | "derek";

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

export const MAZED_PERCEPT1_DEFAULTS = {
  model: "percept-1" as const,
  voice: "sophie" as MazedVoice,
};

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

export function getMazedApiUrl(): string | null {
  const url = process.env.MAZED_API_URL?.trim();
  return url || null;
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

/**
 * Live Mazed speech-to-speech via guessed REST/WS endpoints is intentionally
 * disabled. Wire the real mentor-provided protocol here (or use the LiveKit
 * Python worker in voice-agent/). Caller must catch and fall back.
 */
export async function runMazedCall(_options: MazedCallOptions): Promise<Transcript> {
  const base = getMazedApiUrl();
  if (!isMazedConfigured()) {
    throw new Error("MAZED_API_KEY is not configured");
  }
  if (!base) {
    throw new Error(
      "MAZED_API_URL is not set. Ask the Mazed mentor for the official base URL and protocol — do not use invented defaults."
    );
  }
  throw new Error(
    "Mazed live session client is waiting for official docs/SDK from the mentor. " +
      "Use the LiveKit browser room + voice-agent Python worker, or demo/grok-sim fallback until the protocol is confirmed."
  );
}
