import path from "node:path";
import {
  ResultSchema,
  TranscriptSchema,
  type Brief,
  type CloserDeliveryStatus,
  type CloserOutput,
  type Result,
  type Transcript,
} from "@/lib/contracts";
import { callGrokChat, extractJsonObject, isGrokConfigured } from "@/lib/grok";
import {
  emailPreviewStatus,
  sendTelegramCard,
  syncToSupabase,
} from "@/lib/integrations";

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

export type RubricCriterionKey =
  | "clear_need"
  | "budget_stated"
  | "timeline_near"
  | "decision_maker"
  | "meeting_booked";

export interface RubricCriterion {
  key: RubricCriterionKey;
  label: string;
  points: 0 | 2;
  evidence: string;
}

export interface RubricScoreResult {
  score: number;
  criteria: RubricCriterion[];
  score_reason: string;
}

function clampScore(raw: number): number {
  return Math.max(1, Math.min(10, Math.round(raw)));
}

function nonEmpty(value: string | undefined | null): boolean {
  return Boolean(value && value.trim().length > 0 && value.trim().toLowerCase() !== "unknown");
}

function leadQuotes(transcript: Transcript): string[] {
  return transcript.turns.filter((t) => t.role === "lead").map((t) => t.text.trim());
}

function firstLeadQuote(transcript: Transcript, maxLen = 120): string {
  const quote = leadQuotes(transcript)[0] ?? transcript.collected.need;
  if (!quote) return "";
  return quote.length > maxLen ? `${quote.slice(0, maxLen - 1)}…` : quote;
}

function detectLanguage(transcript: Transcript, brief?: Brief): "de" | "en" {
  if (brief?.language?.toLowerCase().startsWith("de")) return "de";
  if (brief?.language?.toLowerCase().startsWith("en")) return "en";

  const sample = transcript.turns.map((t) => t.text).join(" ");
  const germanMarkers =
    /(grüß|guten|wir|unser|möchten|bitte|euro|termin|halle|café|ordination|ja |nein |für |und |mit )/i;
  return germanMarkers.test(sample) ? "de" : "en";
}

function extractNameCompany(transcript: Transcript, brief?: Brief): { name: string; company: string } {
  if (brief?.name && brief?.company) {
    return { name: brief.name, company: brief.company };
  }

  const dm = transcript.collected.decision_maker || "";
  const nameFromDm = dm.split(/[,(]/)[0]?.trim() || "Lead";
  const allText = transcript.turns.map((t) => t.text).join(" ");

  const namedCafe = allText.match(/\b(?:Café|Cafe)\s+([A-ZÄÖÜ][\wÄÖÜäöüß-]+)/);
  const cafeStreet = allText.match(/\bCafés?\s+in\s+der\s+([A-ZÄÖÜ][\wÄÖÜäöüß-]+)/i);
  const hotel = allText.match(/\b((?:Boutique\s+)?Hotel\s+[A-ZÄÖÜ][\wÄÖÜäöüß-]+)/i);
  const ordination = allText.match(/\b(Ordination\s+(?:Dr\.\s+)?[A-ZÄÖÜ][\wÄÖÜäöüß.-]+)/i);

  let company = "Company";
  if (namedCafe) company = `Café ${namedCafe[1]}`;
  else if (cafeStreet) company = `Café ${cafeStreet[1]}`;
  else if (hotel) company = hotel[1].replace(/\s+/g, " ").trim();
  else if (ordination) company = ordination[1].replace(/\s+/g, " ").trim();

  return {
    name: nameFromDm || "Lead",
    company,
  };
}

function hasNearTermTimeline(text: string): boolean {
  const lower = text.toLowerCase();
  if (!nonEmpty(text)) return false;

  if (
    /\b(asap|sofort|nächste? (woche|monat)|next (week|month)|this (week|month)|feb|mär|mar|apr|mai|may|jun|january|february|march|april|jänner|februar|märz)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  if (/\b(\d{1,2})\s*(months?|monate?)\b/i.test(lower)) {
    const match = lower.match(/\b(\d{1,2})\s*(months?|monate?)\b/i);
    if (match) {
      const n = Number(match[1]);
      if (!Number.isNaN(n) && n < 3) return true;
    }
  }

  if (/(vor ostern|before easter|summer|sommer|frühling|spring)/i.test(lower)) {
    return true;
  }

  return false;
}

function wordCount(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function trimToWords(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text.trim();
  return `${words.slice(0, maxWords).join(" ")}`;
}

export function computeRubricScore(transcript: Transcript): RubricScoreResult {
  const { collected, meeting, outcome } = transcript;
  const leadText = leadQuotes(transcript).join(" ");

  const needEvidence = nonEmpty(collected.need)
    ? collected.need
    : leadText.match(/(hauptraum|renov|refresh|upgrade|warten|lobby|theke|walls?|lighting)/i)?.[0] ||
      "";

  const clearNeed: RubricCriterion = {
    key: "clear_need",
    label: "Clear need",
    points: nonEmpty(needEvidence) ? 2 : 0,
    evidence: nonEmpty(needEvidence)
      ? `Clear need: ${needEvidence}`
      : "No clear need stated in transcript",
  };

  const budgetRaw = collected.budget;
  const budgetFromTurns = leadText.match(
    /(\d[\d.\s]*\s*[–-]\s*\d[\d.\s]*\s*(?:€|eur|euro)|(?:€|eur|euro)\s*\d[\d.\s]*|\d[\d.\s]*\s*(?:€|eur|euro)|budget)/i
  )?.[0];
  const budgetEvidence = nonEmpty(budgetRaw) ? budgetRaw : budgetFromTurns || "";
  const budgetStated: RubricCriterion = {
    key: "budget_stated",
    label: "Budget stated",
    points: nonEmpty(budgetEvidence) ? 2 : 0,
    evidence: nonEmpty(budgetEvidence)
      ? `Budget stated: ${budgetEvidence}`
      : "No budget stated in transcript",
  };

  const timelineRaw = collected.timeline;
  const timelineEvidence = nonEmpty(timelineRaw) ? timelineRaw : "";
  const timelineNear =
    hasNearTermTimeline(timelineEvidence) ||
    hasNearTermTimeline(leadText) ||
    (meeting.booked && nonEmpty(meeting.starts_at));
  const timelineCriterion: RubricCriterion = {
    key: "timeline_near",
    label: "Timeline < 3 months",
    points: timelineNear ? 2 : 0,
    evidence: timelineNear
      ? `Near-term timeline: ${timelineEvidence || meeting.starts_at || "concrete start discussed"}`
      : "No near-term timeline (< 3 months) in transcript",
  };

  const dmRaw = collected.decision_maker;
  const dmFromTurns = /entscheide|entscheider|owner|inhaber|decision|sole|selbst/i.test(leadText);
  const decisionMaker: RubricCriterion = {
    key: "decision_maker",
    label: "Decision maker on call",
    points: nonEmpty(dmRaw) || dmFromTurns ? 2 : 0,
    evidence:
      nonEmpty(dmRaw) || dmFromTurns
        ? `Decision maker on call: ${dmRaw || "stated in lead turns"}`
        : "Decision maker not confirmed on call",
  };

  const meetingBooked: RubricCriterion = {
    key: "meeting_booked",
    label: "Meeting booked",
    points: meeting.booked || outcome === "booked" ? 2 : 0,
    evidence:
      meeting.booked || outcome === "booked"
        ? `Meeting booked${meeting.starts_at ? `: ${meeting.starts_at}` : ""}`
        : "No meeting booked",
  };

  const criteria = [clearNeed, budgetStated, timelineCriterion, decisionMaker, meetingBooked];
  const raw = criteria.reduce((sum, c) => sum + c.points, 0);
  const score = clampScore(raw);
  const awarded = criteria.filter((c) => c.points > 0).map((c) => `${c.evidence} (+${c.points})`);
  const missed = criteria.filter((c) => c.points === 0).map((c) => c.label);

  const score_reason =
    awarded.length > 0
      ? `${awarded.join("; ")}${missed.length ? `. Missing: ${missed.join(", ")}.` : "."}`
      : "Low score: none of the five rubric criteria were evidenced in the transcript.";

  return { score, criteria, score_reason };
}

function buildNextStep(
  transcript: Transcript,
  brief: Brief | undefined,
  lang: "de" | "en"
): string {
  const { name, company } = extractNameCompany(transcript, brief);

  if (transcript.meeting.booked && transcript.meeting.starts_at) {
    return lang === "de"
      ? `Beratungstermin bei ${company} (${name}) am ${transcript.meeting.starts_at} wahrnehmen und zwei konkrete Angebotsvarianten mitbringen.`
      : `Attend the consultation with ${name} at ${company} on ${transcript.meeting.starts_at} with two concrete proposal options.`;
  }

  if (transcript.outcome === "callback") {
    return lang === "de"
      ? `Rückruf mit ${name} (${company}) planen und offene Punkte (Budget/Timeline) gezielt nachfassen.`
      : `Schedule the promised callback with ${name} (${company}) and close open budget/timeline points.`;
  }

  return lang === "de"
    ? `Lead ${name} (${company}) als nicht priorisiert markieren; nur bei erneuter Anfrage reaktivieren.`
    : `Mark ${name} (${company}) as low priority; only re-engage if they request contact again.`;
}

function buildFollowupEmail(
  transcript: Transcript,
  brief: Brief | undefined,
  score: number,
  lang: "de" | "en"
): Result["followup_email"] {
  const { name, company } = extractNameCompany(transcript, brief);
  const quote = firstLeadQuote(transcript, 90);
  const meeting = transcript.meeting;

  if (lang === "de") {
    const subject = meeting.booked
      ? `Ihr Beratungstermin${meeting.starts_at ? ` am ${meeting.starts_at}` : ""} – ${company}`
      : `Nachfassen: ${company}`;
    let body = `Grüß Gott ${name},\n\nvielen Dank für das Gespräch. `;
    if (quote) {
      body += `Sie erwähnten: „${quote}“. `;
    }
    if (meeting.booked && meeting.starts_at) {
      body += `Hiermit bestätige ich unseren Termin am ${meeting.starts_at}. `;
    } else if (transcript.outcome === "callback") {
      body += `Ich melde mich wie besprochen zeitnah für den Rückruf. `;
    } else {
      body += `Falls sich Ihre Pläne ändern, erreichen Sie uns gerne. `;
    }
    body += `\n\nHerzliche Grüße\nLena – Wiener Renovierungsstudio`;
    return { subject, body: trimToWords(body, 120) };
  }

  const subject = meeting.booked
    ? `Your consultation${meeting.starts_at ? ` on ${meeting.starts_at}` : ""} – ${company}`
    : `Follow-up: ${company}`;
  let body = `Hello ${name},\n\nThank you for speaking with us today. `;
  if (quote) {
    body += `You mentioned: "${quote}". `;
  }
  if (meeting.booked && meeting.starts_at) {
    body += `This confirms our meeting on ${meeting.starts_at}. `;
  } else if (transcript.outcome === "callback") {
    body += `I will call you back as discussed. `;
  } else {
    body += `If your plans change, feel free to reach out. `;
  }
  body += `\n\nBest regards\nLena – Vienna Renovation Studio`;
  void score;
  return { subject, body: trimToWords(body, 120) };
}

function buildTelegramCard(
  transcript: Transcript,
  brief: Brief | undefined,
  score: number,
  scoreReason: string
): string {
  const { name, company } = extractNameCompany(transcript, brief);
  const heat = score >= 8 ? "🔥 Hot Lead" : score >= 5 ? "⚡️ Warm Lead" : "❄️ Cool Lead";
  const lines = [
    `${heat} (${score}/10) — ${company}`,
    `👤 ${name}${transcript.collected.decision_maker ? ` · ${transcript.collected.decision_maker}` : ""}`,
  ];

  if (nonEmpty(transcript.collected.need)) {
    lines.push(`🎯 ${transcript.collected.need}`);
  }
  if (nonEmpty(transcript.collected.budget) || nonEmpty(transcript.collected.timeline)) {
    lines.push(
      `💶 ${transcript.collected.budget || "n/a"} | 🗓 ${transcript.collected.timeline || "n/a"}`
    );
  }
  if (transcript.meeting.booked) {
    lines.push(`📅 Meeting: ${transcript.meeting.starts_at || "booked"}`);
  } else {
    lines.push(`📌 Outcome: ${transcript.outcome}`);
  }
  lines.push(`➡️ ${scoreReason.split(";")[0]}`);
  return lines.join("\n");
}

function buildFallbackResult(transcript: Transcript, brief?: Brief): Result {
  const rubric = computeRubricScore(transcript);
  const lang = detectLanguage(transcript, brief);
  const followup_email = buildFollowupEmail(transcript, brief, rubric.score, lang);
  const telegram_card = buildTelegramCard(transcript, brief, rubric.score, rubric.score_reason);

  return ResultSchema.parse({
    lead_id: transcript.lead_id,
    score: rubric.score,
    score_reason: rubric.score_reason,
    next_step: buildNextStep(transcript, brief, lang),
    followup_email,
    telegram_card,
  });
}

function enforceEmailWordLimit(result: Result): Result {
  return {
    ...result,
    followup_email: {
      ...result.followup_email,
      body: trimToWords(result.followup_email.body, 120),
    },
  };
}

async function analyzeWithGrok(transcript: Transcript, brief?: Brief): Promise<Result> {
  const userPayload = {
    transcript,
    brief: brief
      ? {
          name: brief.name,
          company: brief.company,
          language: brief.language,
          stated_request: brief.stated_request,
        }
      : undefined,
    schema_hint: {
      lead_id: "string",
      score: "1-10 integer",
      score_reason: "string with transcript evidence",
      next_step: "string",
      followup_email: { subject: "string", body: "string <=120 words" },
      telegram_card: "string",
    },
  };

  const grok = await callGrokChat({
    messages: [
      { role: "system", content: CLOSER_SYSTEM_PROMPT },
      {
        role: "user",
        content: `Analyze this qualification call and return ONLY valid result.json JSON.\n${JSON.stringify(userPayload)}`,
      },
    ],
    jsonMode: true,
    temperature: 0.2,
    maxTokens: 1200,
    timeoutMs: 18_000,
  });

  const parsed = extractJsonObject(grok.content);
  const withLeadId =
    typeof parsed === "object" && parsed !== null
      ? { lead_id: transcript.lead_id, ...(parsed as Record<string, unknown>) }
      : parsed;

  return enforceEmailWordLimit(ResultSchema.parse(withLeadId));
}

async function dispatchDeliveries(
  result: Result,
  transcript: Transcript,
  brief?: Brief
): Promise<CloserDeliveryStatus> {
  const [supabase, telegram] = await Promise.all([
    syncToSupabase(result.lead_id, result, transcript, brief),
    sendTelegramCard(result.telegram_card),
  ]);

  return {
    supabase,
    telegram,
    email: emailPreviewStatus(),
  };
}

function mockDeliveryStatus(): CloserDeliveryStatus {
  return {
    supabase: {
      sent: false,
      mode: "mock",
      detail:
        "Preview mode (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SERVICE_KEY not configured)",
    },
    telegram: {
      sent: false,
      mode: "mock",
      detail:
        "Preview mode (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID or MANAGER_CHAT_ID not configured)",
    },
    email: emailPreviewStatus(),
  };
}

export async function runCloser(
  transcript: Transcript,
  options?: CloserOptions
): Promise<CloserOutput> {
  const validated = TranscriptSchema.parse(transcript);
  options?.onProgress?.({ step: "scoring", detail: "Computing rubric / calling analyst" });

  let result: Result;
  let mode: CloserOutput["mode"] = "fallback";

  if (isGrokConfigured()) {
    try {
      result = await analyzeWithGrok(validated, options?.brief);
      mode = "grok";
    } catch {
      options?.onProgress?.({ step: "fallback", detail: "Grok unavailable — using rubric fallback" });
      result = buildFallbackResult(validated, options?.brief);
      mode = "fallback";
    }
  } else {
    result = buildFallbackResult(validated, options?.brief);
    mode = "fallback";
  }

  // Ensure follow-up never exceeds 120 words and never invents empty fields
  result = ResultSchema.parse(enforceEmailWordLimit(result));
  if (wordCount(result.followup_email.body) > 120) {
    result = {
      ...result,
      followup_email: {
        ...result.followup_email,
        body: trimToWords(result.followup_email.body, 120),
      },
    };
  }

  let delivery: CloserDeliveryStatus;
  if (options?.skipDeliveries) {
    delivery = mockDeliveryStatus();
  } else {
    options?.onProgress?.({ step: "delivering", detail: "Syncing CRM + Telegram" });
    delivery = await dispatchDeliveries(result, validated, options?.brief);
  }

  options?.onProgress?.({ step: "done", detail: `score ${result.score}/10` });

  return { result, delivery, mode };
}

function isCloserMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(new URL(import.meta.url).pathname);
}

async function main(): Promise<void> {
  const cliPath = "@/lib/" + "cli";
  const { parseAgentCliArgs, readJsonFile, writeJsonOutput } = await import(cliPath);
  const args = parseAgentCliArgs(process.argv.slice(2), "fixtures/transcript.json");
  const raw = await readJsonFile(args.inputPath);
  const transcript = TranscriptSchema.parse(raw);
  const output = await runCloser(transcript, { skipDeliveries: false });
  await writeJsonOutput(output.result, args.outputPath);
}

if (isCloserMain()) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
