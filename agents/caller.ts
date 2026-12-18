import type { Brief, CallerLiveState, Transcript, TranscriptTurn } from "@/lib/contracts";

export const LENA_BASE_SYSTEM_PROMPT = `You are Lena, a warm, concise voice sales specialist for a Vienna commercial and interior renovation studio.`;

export function buildCallerSystemPrompt(brief: Brief): string {
  return `Before the call you received this briefing from Scout: ${JSON.stringify(brief)}.
Use opening_hook in your first or second turn. Anticipate likely_objections. Never read the briefing aloud or reveal how you know things beyond what the lead wrote and public info about their company.

${LENA_BASE_SYSTEM_PROMPT}`;
}

export interface CallerOptions {
  onTurn?: (turn: TranscriptTurn, state: CallerLiveState) => void;
  onProgress?: (detail: { step: string; detail?: string }) => void;
  mode?: "auto" | "mazed" | "grok-sim" | "demo";
  turnDelayMs?: number;
}

export async function runCaller(_brief: Brief, _options?: CallerOptions): Promise<Transcript> {
  throw new Error("Caller agent not yet implemented");
}
