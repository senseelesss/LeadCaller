import { z } from "zod";

export const LeadInputSchema = z.object({
  lead_id: z.string().min(1).optional(),
  name: z.string().min(1, "Lead name is required").max(160),
  company: z.string().min(1, "Company name is required").max(200),
  email: z.string().max(200).optional().default(""),
  phone: z.string().max(60).optional().default(""),
  website: z.string().max(300).optional().default(""),
  message: z.string().min(1, "Lead message is required").max(2000),
  language: z.string().max(12).optional(),
});

export type LeadInput = z.infer<typeof LeadInputSchema>;

export const BriefSchema = z.object({
  lead_id: z.string().min(1),
  name: z.string().min(1),
  company: z.string().min(1),
  company_summary: z.string().min(1),
  stated_request: z.string().min(1),
  need_hypothesis: z.string().min(1),
  likely_objections: z.array(z.string().min(1)).max(3),
  opening_hook: z.string().min(1),
  language: z.string().min(2).max(12),
});

export type Brief = z.infer<typeof BriefSchema>;

export const TranscriptTurnSchema = z.object({
  role: z.enum(["agent", "lead"]),
  text: z.string().min(1),
  ts: z.number().nonnegative(),
});

export type TranscriptTurn = z.infer<typeof TranscriptTurnSchema>;

export const TranscriptSchema = z.object({
  lead_id: z.string().min(1),
  call_id: z.string().min(1),
  turns: z.array(TranscriptTurnSchema).min(1),
  collected: z.object({
    need: z.string(),
    budget: z.string(),
    timeline: z.string(),
    decision_maker: z.string(),
  }),
  objections: z.array(
    z.object({
      type: z.string().min(1),
      handled: z.boolean(),
    })
  ),
  meeting: z.object({
    starts_at: z.string(),
    booked: z.boolean(),
  }),
  outcome: z.enum(["booked", "callback", "not_interested"]),
});

export type Transcript = z.infer<typeof TranscriptSchema>;

export const ResultSchema = z.object({
  lead_id: z.string().min(1),
  score: z.number().int().min(1).max(10),
  score_reason: z.string().min(1),
  next_step: z.string().min(1),
  followup_email: z.object({
    subject: z.string().min(1),
    body: z.string().min(1),
  }),
  telegram_card: z.string().min(1),
});

export type Result = z.infer<typeof ResultSchema>;

export const AgentNameSchema = z.enum(["scout", "caller", "closer"]);
export type AgentName = z.infer<typeof AgentNameSchema>;

export const AgentStatusSchema = z.enum(["idle", "working", "done", "error"]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const PipelineEventSchema = z.object({
  run_id: z.string().min(1),
  agent: AgentNameSchema,
  status: AgentStatusSchema,
  payload: z.unknown(),
  ts: z.number(),
});

export type PipelineEvent = z.infer<typeof PipelineEventSchema>;

export interface CallerLiveState {
  turns: TranscriptTurn[];
  collected: Transcript["collected"];
  objections: Transcript["objections"];
  meeting: Transcript["meeting"];
  mode: "mazed" | "grok-sim" | "demo";
  hookUsed: boolean;
}

export interface CloserDeliveryStatus {
  supabase: { sent: boolean; mode: "live" | "mock"; detail: string };
  telegram: { sent: boolean; mode: "live" | "mock"; detail: string };
  email: { sent: boolean; mode: "preview"; detail: string };
}

export interface CloserOutput {
  result: Result;
  delivery: CloserDeliveryStatus;
  mode: "grok" | "fallback";
}
