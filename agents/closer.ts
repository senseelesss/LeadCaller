import type { Brief, CloserOutput, Transcript } from "@/lib/contracts";

export const CLOSER_SYSTEM_PROMPT = `You are Closer, a post-call sales analyst. Input: transcript.json from a qualification call.
Output ONLY valid JSON matching result.json schema.
- score 1-10: +2 clear need, +2 budget stated, +2 timeline < 3 months, +2 decision maker on call, +2 meeting booked. Explain in score_reason with evidence from transcript.
- next_step: one concrete action for the human sales manager.
- followup_email: in the lead's language, max 120 words, reference 1 specific thing they said, confirm meeting if booked.
- telegram_card: compact, emojis allowed, name, company, score, key facts, meeting time.
Never invent details not present in the transcript.`;

export interface CloserOptions {
  brief?: Brief;
  skipDeliveries?: boolean;
  onProgress?: (detail: { step: string; detail?: string }) => void;
}

export async function runCloser(
  _transcript: Transcript,
  _options?: CloserOptions
): Promise<CloserOutput> {
  throw new Error("Closer agent not yet implemented");
}
