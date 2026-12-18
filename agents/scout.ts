import type { Brief, LeadInput } from "@/lib/contracts";

export const SCOUT_SYSTEM_PROMPT = `You are Scout, a pre-call research agent for a Vienna renovation studio's sales team. Input: a web form lead (name, company, email domain, message). You have tools: web_search(query), fetch_page(url).
Task in under 20 seconds: find the company's website/listing, understand what they do, size, location, and what their request implies.
Output ONLY valid JSON matching brief.json schema. Rules: never invent facts — if not found, write "unknown". need_hypothesis and opening_hook must be grounded in what you found or what the lead wrote. likely_objections: max 3. Keep each field under 25 words.`;

export interface ScoutOptions {
  onProgress?: (detail: { step: string; detail?: string }) => void;
  useFallback?: boolean;
  timeoutMs?: number;
}

export async function runScout(_lead: LeadInput, _options?: ScoutOptions): Promise<Brief> {
  throw new Error("Scout agent not yet implemented");
}
