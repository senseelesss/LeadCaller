import { randomUUID } from "node:crypto";
import WebSocket from "ws";

import type { Brief, CallerLiveState, Transcript, TranscriptTurn } from "@/lib/contracts";
import { TranscriptSchema } from "@/lib/contracts";
import type { GrokToolDefinition } from "@/lib/grok";

const DEFAULT_MAZED_API_URL = "https://api.mazed.ai/v1";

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
  };
}

/** Mazed Percept-1 speech-to-speech defaults for LeadCaller / Lena. */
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

interface MazedSessionResponse {
  id?: string;
  session_id?: string;
  websocket_url?: string;
  ws_url?: string;
  call_id?: string;
}

interface MazedTurnEvent {
  type: "turn";
  role: "agent" | "lead";
  text: string;
  ts?: number;
}

interface MazedToolCallEvent {
  type: "tool_call";
  id: string;
  name: string;
  arguments?: Record<string, unknown> | string;
}

interface MazedSessionEndEvent {
  type: "session_end";
  transcript?: Transcript;
  outcome?: Transcript["outcome"];
}

interface MazedErrorEvent {
  type: "error";
  message?: string;
}

function asMazedEvent(raw: unknown): { type: string } & Record<string, unknown> {
  if (!raw || typeof raw !== "object") {
    return { type: "unknown" };
  }
  const obj = raw as Record<string, unknown>;
  return { ...obj, type: typeof obj.type === "string" ? obj.type : "unknown" };
}

function getMazedApiKey(): string | undefined {
  const key = process.env.MAZED_API_KEY?.trim();
  return key && key.length > 0 ? key : undefined;
}

function getMazedApiUrl(): string {
  return (process.env.MAZED_API_URL?.trim() || DEFAULT_MAZED_API_URL).replace(/\/$/, "");
}

export function isMazedConfigured(): boolean {
  return Boolean(getMazedApiKey());
}

export function createMazedSessionConfig(
  brief: Brief,
  systemPrompt: string,
  tools: GrokToolDefinition[]
): MazedSessionConfig {
  // Percept-1 voices: sophie (default for Lena) or derek.
  const voice: MazedVoice = MAZED_PERCEPT1_DEFAULTS.voice;

  return {
    model: MAZED_PERCEPT1_DEFAULTS.model,
    agent: {
      name: "Lena",
      system_prompt: systemPrompt,
      voice,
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
      call_id: randomUUID(),
    },
  };
}

async function createMazedSession(config: MazedSessionConfig, timeoutMs: number): Promise<MazedSessionResponse> {
  const apiKey = getMazedApiKey();
  if (!apiKey) {
    throw new Error("MAZED_API_KEY is not configured");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${getMazedApiUrl()}/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(config),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Mazed session create failed (${res.status}): ${errText.slice(0, 300)}`);
    }

    return (await res.json()) as MazedSessionResponse;
  } finally {
    clearTimeout(timer);
  }
}

function resolveWebSocketUrl(session: MazedSessionResponse, sessionId: string): string {
  if (session.websocket_url) return session.websocket_url;
  if (session.ws_url) return session.ws_url;

  const httpBase = getMazedApiUrl();
  const wsBase = httpBase.replace(/^http/i, "ws");
  return `${wsBase}/sessions/${sessionId}/stream`;
}

function parseToolArguments(raw: Record<string, unknown> | string | undefined): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return raw;
}

async function sleep(ms: number): Promise<void> {
  if (ms > 0) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * Opens a live Mazed speech-to-speech session (REST create + WebSocket stream).
 * Throws on missing key, network failure, or protocol errors so callers can fall back.
 */
export async function runMazedCall(options: MazedCallOptions): Promise<Transcript> {
  const apiKey = getMazedApiKey();
  if (!apiKey) {
    throw new Error("MAZED_API_KEY is not configured");
  }

  const timeoutMs = options.timeoutMs ?? 45_000;
  const turnDelayMs = options.turnDelayMs ?? 0;
  const config = createMazedSessionConfig(options.brief, options.systemPrompt, options.tools);

  options.onProgress?.({ step: "mazed_session_create", detail: "Creating Mazed speech-to-speech session" });
  const session = await createMazedSession(config, Math.min(timeoutMs, 15_000));
  const sessionId = session.session_id || session.id;
  if (!sessionId) {
    throw new Error("Mazed session response missing session id");
  }

  const callId = session.call_id || config.metadata.call_id;
  const wsUrl = resolveWebSocketUrl(session, sessionId);
  const turns: TranscriptTurn[] = [];
  let finalTranscript: Transcript | undefined;
  let ended = false;

  options.onProgress?.({ step: "mazed_ws_connect", detail: "Connecting Mazed WebSocket stream" });

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      reject(err);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      resolve();
    };

    const watchdog = setTimeout(() => {
      fail(new Error(`Mazed session timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const ws = new WebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    });

    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          type: "session.start",
          session_id: sessionId,
          call_id: callId,
        })
      );
    });

    ws.on("message", async (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(raw));
      } catch {
        fail(new Error("Mazed WebSocket sent non-JSON payload"));
        return;
      }

      const event = asMazedEvent(parsed);

      try {
        if (event.type === "turn") {
          const turnEvent = event as unknown as MazedTurnEvent;
          if (
            (turnEvent.role === "agent" || turnEvent.role === "lead") &&
            typeof turnEvent.text === "string"
          ) {
            const turn: TranscriptTurn = {
              role: turnEvent.role,
              text: turnEvent.text,
              ts: typeof turnEvent.ts === "number" ? turnEvent.ts : turns.length * 12,
            };
            turns.push(turn);
            await sleep(turnDelayMs);
            options.onTurn?.(turn, options.getLiveState());
          }
          return;
        }

        if (event.type === "tool_call") {
          const toolEvent = event as unknown as MazedToolCallEvent;
          if (typeof toolEvent.name === "string" && typeof toolEvent.id === "string") {
            const args = parseToolArguments(toolEvent.arguments);
            const result = options.executeTool(toolEvent.name, args);
            ws.send(
              JSON.stringify({
                type: "tool_result",
                id: toolEvent.id,
                name: toolEvent.name,
                result,
              })
            );
          }
          return;
        }

        if (event.type === "session_end") {
          const endEvent = event as unknown as MazedSessionEndEvent;
          ended = true;
          if (endEvent.transcript) {
            finalTranscript = endEvent.transcript;
          }
          try {
            ws.close();
          } catch {
            /* ignore */
          }
          succeed();
          return;
        }

        if (event.type === "error") {
          const errorEvent = event as unknown as MazedErrorEvent;
          fail(new Error(errorEvent.message || "Mazed session error"));
        }
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });

    ws.on("error", (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    ws.on("close", () => {
      if (!ended && !finalTranscript) {
        fail(new Error("Mazed WebSocket closed before session_end"));
        return;
      }
      succeed();
    });
  });

  if (finalTranscript) {
    return TranscriptSchema.parse(finalTranscript);
  }

  const live = options.getLiveState();
  return TranscriptSchema.parse({
    lead_id: options.brief.lead_id,
    call_id: callId,
    turns,
    collected: live.collected,
    objections: live.objections,
    meeting: live.meeting,
    outcome: live.meeting.booked ? "booked" : "callback",
  });
}
