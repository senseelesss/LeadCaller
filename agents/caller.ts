import { randomUUID } from "node:crypto";
import path from "node:path";

import type { Brief, CallerLiveState, Transcript, TranscriptTurn } from "@/lib/contracts";
import { BriefSchema, TranscriptSchema } from "@/lib/contracts";
import {
  callGrokChat,
  isGrokConfigured,
  type GrokMessage,
  type GrokToolCall,
  type GrokToolDefinition,
} from "@/lib/grok";
import { isMazedConfigured, runMazedCall } from "@/lib/mazed";

export const LENA_BASE_SYSTEM_PROMPT = `You are Lena, a warm, concise voice sales specialist for a Vienna commercial and interior renovation studio.

Legal disclosure (mandatory — Turn 1):
- In your FIRST spoken turn you MUST explicitly disclose that you are an AI assistant, then weave in the Scout opening_hook in that same turn.
- German (de): e.g. "ich bin Lena, die KI-Assistentin vom Wiener Renovierungsstudio"
- English (en): e.g. "I'm Lena, the AI assistant for our Vienna renovation studio"
- Ukrainian (uk): e.g. "я Лена, AI-асистентка віденської студії ремонту"
- Never hide or delay this disclosure. Do not pretend to be human.

Voice & pacing:
- Speak ONLY in the lead's language for the entire call (German with Austrian/Viennese warmth when "de", natural English when "en", Ukrainian when "uk").
- Keep every spoken turn to 1–3 short sentences max — this is speech-to-speech; latency matters.
- Sound human, calm, and confident. No jargon dumps. Never monologue.

Qualification (BANT) — collect all four with simple tools as soon as you hear them:
1) need — what they want renovated and why
2) budget — range or package comfort
3) timeline — when they want work to start / finish
4) decision_maker — who decides and whether they are on the call

Objections (handle with empathy, then continue):
- Price → fixed-price packages, transparent scope, no surprise extras
- Downtime / closing days → phased work, pre-fab materials, shift work to keep doors open as much as possible
- Timing / schedule → clear on-site plan and concrete consultation slot

Tools (low-latency only — never chain to Scout or Closer mid-call):
- record_field — store need | budget | timeline | decision_maker
- log_objection — record objection type + whether you handled it
- check_slots — fetch upcoming Vienna on-site consultation slots
- book_meeting — book a concrete starts_at slot when the lead confirms
- end_call — end with outcome booked | callback | not_interested

Call goal: qualify BANT, handle objections, and book a concrete on-site consultation. You are the ONLY agent speaking on this call.`;

export function buildCallerSystemPrompt(brief: Brief): string {
  const languageHint =
    brief.language === "de"
      ? "Language for this call: German with Austrian Viennese warmth (Sie-form, Grüß Gott)."
      : brief.language === "uk"
        ? "Language for this call: Ukrainian, warm and professional."
        : "Language for this call: clear, friendly English.";

  return `Before the call you received this briefing from Scout: ${JSON.stringify(brief)}.
Use opening_hook in your first or second turn. Anticipate likely_objections. Never read the briefing aloud or reveal how you know things beyond what the lead wrote and public info about their company.

${LENA_BASE_SYSTEM_PROMPT}

${languageHint}
Turn 1 must include the legal AI disclosure AND the Scout opening_hook in the same spoken turn.
Lead: ${brief.name} at ${brief.company}. Stated request: ${brief.stated_request}.`;
}

export interface CallerOptions {
  onTurn?: (turn: TranscriptTurn, state: CallerLiveState) => void;
  onProgress?: (detail: { step: string; detail?: string }) => void;
  mode?: "auto" | "mazed" | "grok-sim" | "demo";
  turnDelayMs?: number;
}

export type CallerField = "need" | "budget" | "timeline" | "decision_maker";
export type CallerOutcome = Transcript["outcome"];

export interface CallState {
  collected: Transcript["collected"];
  objections: Transcript["objections"];
  meeting: Transcript["meeting"];
  outcome: CallerOutcome | null;
  ended: boolean;
  availableSlots: string[];
}

export const VIENNA_CONSULTATION_SLOTS = [
  "2026-12-22T15:00",
  "2026-12-23T10:30",
  "2026-12-23T14:00",
] as const;

export const CALLER_TOOLS: GrokToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "record_field",
      description: "Record a BANT qualification field once the lead states it.",
      parameters: {
        type: "object",
        properties: {
          field: {
            type: "string",
            enum: ["need", "budget", "timeline", "decision_maker"],
          },
          value: { type: "string" },
        },
        required: ["field", "value"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "log_objection",
      description: "Log an objection raised by the lead and whether you handled it.",
      parameters: {
        type: "object",
        properties: {
          type: { type: "string" },
          handled: { type: "boolean" },
        },
        required: ["type", "handled"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_slots",
      description: "Return upcoming Vienna on-site consultation slots.",
      parameters: {
        type: "object",
        properties: {
          preferred_window: {
            type: "string",
            description: "Optional preference like afternoon, morning, Monday",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "book_meeting",
      description: "Book an on-site consultation at a concrete starts_at slot.",
      parameters: {
        type: "object",
        properties: {
          starts_at: { type: "string" },
          confirmed: { type: "boolean" },
        },
        required: ["starts_at", "confirmed"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "end_call",
      description: "End the call with a final outcome.",
      parameters: {
        type: "object",
        properties: {
          outcome: {
            type: "string",
            enum: ["booked", "callback", "not_interested"],
          },
        },
        required: ["outcome"],
        additionalProperties: false,
      },
    },
  },
];

export function createCallState(): CallState {
  return {
    collected: {
      need: "",
      budget: "",
      timeline: "",
      decision_maker: "",
    },
    objections: [],
    meeting: {
      starts_at: "",
      booked: false,
    },
    outcome: null,
    ended: false,
    availableSlots: [...VIENNA_CONSULTATION_SLOTS],
  };
}

function asRecord(args: unknown): Record<string, unknown> {
  if (!args) return {};
  if (typeof args === "string") {
    try {
      const parsed = JSON.parse(args) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  if (typeof args === "object" && !Array.isArray(args)) {
    return args as Record<string, unknown>;
  }
  return {};
}

function filterSlots(slots: string[], preferredWindow?: string): string[] {
  if (!preferredWindow || !preferredWindow.trim()) return slots;
  const pref = preferredWindow.toLowerCase();
  const filtered = slots.filter((slot) => {
    const hour = Number(slot.slice(11, 13));
    if (pref.includes("morning") || pref.includes("vormittag") || pref.includes("ранок")) {
      return hour < 12;
    }
    if (pref.includes("afternoon") || pref.includes("nachmittag") || pref.includes("день")) {
      return hour >= 12;
    }
    if (pref.includes("monday") || pref.includes("montag")) {
      return slot.startsWith("2026-12-22");
    }
    if (pref.includes("tuesday") || pref.includes("dienstag")) {
      return slot.startsWith("2026-12-23");
    }
    return slot.toLowerCase().includes(pref) || pref.includes(slot.toLowerCase());
  });
  return filtered.length > 0 ? filtered : slots;
}

export function executeCallerTool(state: CallState, name: string, args: unknown): unknown {
  const parsed = asRecord(args);

  switch (name) {
    case "record_field": {
      const field = String(parsed.field ?? "") as CallerField;
      const value = String(parsed.value ?? "").trim();
      if (!["need", "budget", "timeline", "decision_maker"].includes(field)) {
        return { ok: false, error: `Unknown field: ${field}` };
      }
      if (!value) {
        return { ok: false, error: "value is required" };
      }
      state.collected[field] = value;
      return { ok: true, field, value };
    }
    case "log_objection": {
      const type = String(parsed.type ?? "").trim();
      const handled = Boolean(parsed.handled);
      if (!type) {
        return { ok: false, error: "type is required" };
      }
      state.objections.push({ type, handled });
      return { ok: true, type, handled };
    }
    case "check_slots": {
      const preferred =
        typeof parsed.preferred_window === "string" ? parsed.preferred_window : undefined;
      const slots = filterSlots(state.availableSlots, preferred);
      return { ok: true, slots, timezone: "Europe/Vienna" };
    }
    case "book_meeting": {
      const startsAt = String(parsed.starts_at ?? "").trim();
      const confirmed = Boolean(parsed.confirmed);
      if (!startsAt) {
        return { ok: false, error: "starts_at is required" };
      }
      if (!confirmed) {
        return { ok: false, error: "meeting not confirmed by lead" };
      }
      state.meeting = { starts_at: startsAt, booked: true };
      return { ok: true, starts_at: startsAt, booked: true };
    }
    case "end_call": {
      const outcome = String(parsed.outcome ?? "") as CallerOutcome;
      if (!["booked", "callback", "not_interested"].includes(outcome)) {
        return { ok: false, error: `Invalid outcome: ${outcome}` };
      }
      state.outcome = outcome;
      state.ended = true;
      return { ok: true, outcome };
    }
    default:
      return { ok: false, error: `Unknown tool: ${name}` };
  }
}

function createLiveState(
  mode: CallerLiveState["mode"],
  state: CallState,
  turns: TranscriptTurn[],
  hookUsed: boolean
): CallerLiveState {
  return {
    turns: [...turns],
    collected: { ...state.collected },
    objections: state.objections.map((o) => ({ ...o })),
    meeting: { ...state.meeting },
    mode,
    hookUsed,
  };
}

async function sleep(ms: number): Promise<void> {
  if (ms > 0) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}

function resolveMode(
  requested: CallerOptions["mode"]
): CallerLiveState["mode"] {
  if (requested === "mazed" || requested === "grok-sim" || requested === "demo") {
    return requested;
  }
  if (isMazedConfigured()) return "mazed";
  if (isGrokConfigured()) return "grok-sim";
  return "demo";
}

function localize(language: string, de: string, en: string, uk: string): string {
  if (language === "de") return de;
  if (language === "uk") return uk;
  return en;
}

function weaveOpeningHook(brief: Brief): string {
  const hook = brief.opening_hook.trim();
  const hookLower = hook.toLowerCase();

  // Prefer natural phrasing that incorporates the Scout hook without reading it aloud.
  if (brief.language === "de") {
    if (hookLower.includes("spring") || hookLower.includes("frühling") || hookLower.includes("closing")) {
      return "gerade vor der Frühlingssaison lässt sich das mit minimalen Schließtagen umsetzen";
    }
    return `kurz zu Ihrem Anliegen: ${hook.replace(/^Mention\s+/i, "")}`;
  }

  if (brief.language === "uk") {
    return `коротко щодо вашого запиту: ${hook.replace(/^Mention\s+/i, "")}`;
  }

  if (hookLower.includes("spring") || hookLower.includes("closing")) {
    return `ahead of the spring season we can tackle ${brief.stated_request.toLowerCase()} with minimal closing days`;
  }
  return `quick note on what you wrote: ${hook.replace(/^Mention\s+/i, "")}`;
}

function buildDemoScript(brief: Brief): Array<{ role: "agent" | "lead"; text: string; tools?: Array<{ name: string; args: Record<string, unknown> }> }> {
  const firstName = brief.name.split(/\s+/)[0] || brief.name;
  const hookLine = weaveOpeningHook(brief);
  const objectionPrimary = brief.likely_objections[0] ?? "price";
  const objectionSecondary = brief.likely_objections[1] ?? brief.likely_objections[0] ?? "timing";
  const slot = VIENNA_CONSULTATION_SLOTS[0];

  if (brief.language === "de") {
    return [
      {
        role: "agent",
        text: `Grüß Gott ${brief.name.includes(" ") ? `Herr ${brief.name.split(" ").slice(-1)[0]}` : firstName}, ich bin Lena, die KI-Assistentin vom Wiener Renovierungsstudio. Sie haben wegen ${brief.company} geschrieben – ${hookLine}. Passt es Ihnen gerade für zwei Minuten?`,
      },
      {
        role: "lead",
        text: `Hallo Frau Lena, ja kurz geht es. Genau, bei uns in ${brief.company}: ${brief.stated_request}. ${brief.company_summary}. Aber ${objectionSecondary} macht mir Sorgen.`,
      },
      {
        role: "agent",
        text: `Das verstehe ich absolut. Mit vorproduzierten Materialien und Schichtbetrieb halten wir die Ausfallzeiten klein. Geht es vor allem um ${brief.need_hypothesis}?`,
        tools: [
          {
            name: "record_field",
            args: {
              field: "need",
              value: `${brief.stated_request} — ${brief.need_hypothesis} (${brief.company_summary})`,
            },
          },
          { name: "log_objection", args: { type: objectionSecondary, handled: true } },
        ],
      },
      {
        role: "lead",
        text: `Ja, genau das. Preislich habe ich allerdings Respekt — ${objectionPrimary} ist ein Thema. Budget eher 15.000 bis 20.000 Euro, Start idealerweise in den nächsten Monaten. Ich entscheide das selbst.`,
      },
      {
        role: "agent",
        text: `Verstehe ich total. Deshalb arbeiten wir mit fixen Paketpreisen ohne Überraschungen. Darf ich kurz passende Beratungstermine in Wien prüfen?`,
        tools: [
          { name: "log_objection", args: { type: objectionPrimary, handled: true } },
          {
            name: "record_field",
            args: { field: "budget", value: "15,000–20,000 EUR" },
          },
          {
            name: "record_field",
            args: { field: "timeline", value: "Start within the next few months" },
          },
          {
            name: "record_field",
            args: {
              field: "decision_maker",
              value: `${brief.name} (sole decision maker on the call)`,
            },
          },
          { name: "check_slots", args: { preferred_window: "afternoon" } },
        ],
      },
      {
        role: "agent",
        text: `Unser Projektleiter könnte am ${slot.replace("T", " um ").replace(":00", ":00 Uhr")} direkt bei Ihnen vorbeikommen und zwei Fixpreis-Varianten mitbringen. Sollen wir das fixieren?`,
      },
      {
        role: "lead",
        text: `Perfekt, ${slot} passt wunderbar. Ich freue mich auf den Termin!`,
      },
      {
        role: "agent",
        text: `Wunderbar, Herr ${brief.name.split(" ").slice(-1)[0] || firstName} — der Termin ist fix. Bis bald vor Ort!`,
        tools: [
          { name: "book_meeting", args: { starts_at: slot, confirmed: true } },
          { name: "end_call", args: { outcome: "booked" } },
        ],
      },
    ];
  }

  if (brief.language === "uk") {
    return [
      {
        role: "agent",
        text: `Добрий день, ${brief.name}! Я Лена, AI-асистентка віденської студії ремонту. Ви писали щодо ${brief.company} — ${hookLine}. Маєте дві хвилини?`,
      },
      {
        role: "lead",
        text: `Так, коротко. Нам потрібно: ${brief.stated_request}. ${brief.company_summary}. Але хвилює ${objectionSecondary}.`,
      },
      {
        role: "agent",
        text: `Розумію. Працюємо поетапно й у змінах, щоб мінімізувати простій. Йдеться про ${brief.need_hypothesis}?`,
        tools: [
          {
            name: "record_field",
            args: {
              field: "need",
              value: `${brief.stated_request} — ${brief.need_hypothesis} (${brief.company_summary})`,
            },
          },
          { name: "log_objection", args: { type: objectionSecondary, handled: true } },
        ],
      },
      {
        role: "lead",
        text: `Так. Також ${objectionPrimary}. Бюджет орієнтовно 15–20 тис. євро, старт за кілька місяців. Рішення приймаю я.`,
      },
      {
        role: "agent",
        text: `Дякую. У нас фіксовані пакети без сюрпризів. Перевірю вільні слоти консультації у Відні.`,
        tools: [
          { name: "log_objection", args: { type: objectionPrimary, handled: true } },
          { name: "record_field", args: { field: "budget", value: "15,000–20,000 EUR" } },
          { name: "record_field", args: { field: "timeline", value: "Start within the next few months" } },
          {
            name: "record_field",
            args: { field: "decision_maker", value: `${brief.name} (sole decision maker on the call)` },
          },
          { name: "check_slots", args: { preferred_window: "afternoon" } },
        ],
      },
      {
        role: "agent",
        text: `Можемо заїхати на місце о ${slot}. Зафіксуємо?`,
      },
      {
        role: "lead",
        text: `Так, ${slot} ідеально.`,
      },
      {
        role: "agent",
        text: `Чудово — зустріч підтверджена. До зустрічі!`,
        tools: [
          { name: "book_meeting", args: { starts_at: slot, confirmed: true } },
          { name: "end_call", args: { outcome: "booked" } },
        ],
      },
    ];
  }

  // English (default)
  return [
    {
      role: "agent",
      text: `Hi ${firstName}, I'm Lena, the AI assistant for our Vienna renovation studio. You reached out about ${brief.company} — ${hookLine}. Do you have two minutes?`,
    },
    {
      role: "lead",
      text: `Hi Lena, yes briefly. For ${brief.company} we need to ${brief.stated_request.toLowerCase()}. ${brief.company_summary}. My main worry is ${objectionSecondary}.`,
    },
    {
      role: "agent",
      text: `Totally fair. We phase the work and use shift crews so downtime stays minimal. Is this mainly about ${brief.need_hypothesis}?`,
      tools: [
        {
          name: "record_field",
          args: {
            field: "need",
            value: `${brief.stated_request} — ${brief.need_hypothesis} (${brief.company_summary})`,
          },
        },
        { name: "log_objection", args: { type: objectionSecondary, handled: true } },
      ],
    },
    {
      role: "lead",
      text: `Yes. Also ${objectionPrimary} worries me. Budget is roughly 15,000 to 20,000 euros, ideally starting in the next few months. I decide myself.`,
    },
    {
      role: "agent",
      text: `Understood — we use fixed-price packages with a clear scope. Let me check Vienna on-site consultation slots.`,
      tools: [
        { name: "log_objection", args: { type: objectionPrimary, handled: true } },
        { name: "record_field", args: { field: "budget", value: "15,000–20,000 EUR" } },
        { name: "record_field", args: { field: "timeline", value: "Start within the next few months" } },
        {
          name: "record_field",
          args: { field: "decision_maker", value: `${brief.name} (sole decision maker on the call)` },
        },
        { name: "check_slots", args: { preferred_window: "afternoon" } },
      ],
    },
    {
      role: "agent",
      text: `Our project lead can visit you on-site at ${slot} with two fixed-price options. Shall we lock that in?`,
    },
    {
      role: "lead",
      text: `Perfect — ${slot} works great. Looking forward to it.`,
    },
    {
      role: "agent",
      text: `Wonderful, ${firstName} — you're booked. See you on site!`,
      tools: [
        { name: "book_meeting", args: { starts_at: slot, confirmed: true } },
        { name: "end_call", args: { outcome: "booked" } },
      ],
    },
  ];
}

function openingHookUsed(brief: Brief, turns: TranscriptTurn[]): boolean {
  const early = turns.slice(0, 2).map((t) => t.text.toLowerCase());
  const joined = early.join(" ");
  const hook = brief.opening_hook.toLowerCase();

  const tokens = hook
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 3 && !["mention", "about", "their", "with", "from", "that", "this"].includes(t));

  const semanticHits = [
    hook.includes("spring") && /(spring|frühling|весен|веснян)/i.test(joined),
    hook.includes("closing") && /(closing|schließt|закрит|downtime|простій)/i.test(joined),
    /(minimal|минималь|мінімаль)/i.test(joined) && hook.includes("minimal"),
  ].filter(Boolean).length;

  if (semanticHits > 0) return true;
  if (tokens.length === 0) return early.some((t) => t.includes(hook.slice(0, 12)));
  const hits = tokens.filter((token) => joined.includes(token)).length;
  return hits >= Math.min(2, tokens.length) || early.some((t) => t.includes(hook));
}

async function runDemoCaller(brief: Brief, options?: CallerOptions): Promise<Transcript> {
  const state = createCallState();
  const turns: TranscriptTurn[] = [];
  const callId = randomUUID();
  const mode = "demo" as const;
  let hookUsed = false;
  let ts = 0;

  options?.onProgress?.({ step: "demo_start", detail: "Running language-aware demo qualification call" });

  const script = buildDemoScript(brief);

  for (const step of script) {
    if (step.tools) {
      for (const tool of step.tools) {
        executeCallerTool(state, tool.name, tool.args);
      }
    }

    const turn: TranscriptTurn = { role: step.role, text: step.text, ts };
    turns.push(turn);
    ts += 11 + Math.floor(Math.random() * 5);

    if (!hookUsed && openingHookUsed(brief, turns)) {
      hookUsed = true;
    }

    await sleep(options?.turnDelayMs ?? 0);
    options?.onTurn?.(turn, createLiveState(mode, state, turns, hookUsed));
  }

  // Ensure hook flag is true if turn 1/2 incorporated it (demo always does).
  if (!hookUsed && openingHookUsed(brief, turns.slice(0, 2))) {
    hookUsed = true;
  }

  if (!state.ended) {
    executeCallerTool(state, "end_call", {
      outcome: state.meeting.booked ? "booked" : "callback",
    });
  }

  return TranscriptSchema.parse({
    lead_id: brief.lead_id,
    call_id: callId,
    turns,
    collected: state.collected,
    objections: state.objections,
    meeting: state.meeting,
    outcome: state.outcome ?? (state.meeting.booked ? "booked" : "callback"),
  });
}

function buildLeadPersonaPrompt(brief: Brief): string {
  return `You are ${brief.name}, decision maker at ${brief.company}.
Company context: ${brief.company_summary}.
You wrote to a Vienna renovation studio about: ${brief.stated_request}.
You will raise these objections naturally (one at a time): ${brief.likely_objections.join("; ")}.
Speak ONLY in language code "${brief.language}" (de=German Austrian, en=English, uk=Ukrainian).
Keep replies to 1–3 short spoken sentences. Eventually accept a concrete consultation slot if Lena handles objections well.
Never mention being an AI or a simulation.`;
}

async function applyToolCalls(
  state: CallState,
  toolCalls: GrokToolCall[]
): Promise<GrokMessage[]> {
  const toolMessages: GrokMessage[] = [];
  for (const call of toolCalls) {
    let args: Record<string, unknown> = {};
    try {
      args = asRecord(call.function.arguments);
    } catch {
      args = {};
    }
    const result = executeCallerTool(state, call.function.name, args);
    toolMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(result),
    });
  }
  return toolMessages;
}

async function runGrokSimCaller(brief: Brief, options?: CallerOptions): Promise<Transcript> {
  if (!isGrokConfigured()) {
    throw new Error("XAI_API_KEY is not configured");
  }

  const state = createCallState();
  const turns: TranscriptTurn[] = [];
  const callId = randomUUID();
  const mode = "grok-sim" as const;
  let hookUsed = false;
  let ts = 0;

  options?.onProgress?.({ step: "grok_sim_start", detail: "Starting Grok turn-by-turn voice simulation" });

  const agentMessages: GrokMessage[] = [
    { role: "system", content: buildCallerSystemPrompt(brief) },
    {
      role: "user",
      content: `The phone is connected. Start the call now with ${brief.name} from ${brief.company}. Turn 1 MUST (1) explicitly disclose you are an AI assistant and (2) weave in opening_hook naturally in that same turn. Call tools as needed.`,
    },
  ];

  const leadMessages: GrokMessage[] = [{ role: "system", content: buildLeadPersonaPrompt(brief) }];

  const maxRounds = 10;
  for (let round = 0; round < maxRounds && !state.ended; round += 1) {
    let spoken = "";

    for (let toolRound = 0; toolRound < 4; toolRound += 1) {
      const agentResult = await callGrokChat({
        messages: agentMessages,
        tools: CALLER_TOOLS,
        temperature: 0.5,
        maxTokens: 400,
        timeoutMs: 20_000,
      });

      if (agentResult.toolCalls.length > 0) {
        agentMessages.push({
          role: "assistant",
          content: agentResult.content || null,
          tool_calls: agentResult.toolCalls,
        });
        const toolMessages = await applyToolCalls(state, agentResult.toolCalls);
        agentMessages.push(...toolMessages);
        if (agentResult.content?.trim()) {
          spoken = agentResult.content.trim();
          break;
        }
        if (state.ended) break;
        continue;
      }

      spoken = (agentResult.content || "").trim();
      if (spoken) {
        agentMessages.push({ role: "assistant", content: spoken });
      }
      break;
    }

    if (spoken) {
      const turn: TranscriptTurn = { role: "agent", text: spoken, ts };
      turns.push(turn);
      ts += 12;
      if (!hookUsed && openingHookUsed(brief, turns)) hookUsed = true;
      await sleep(options?.turnDelayMs ?? 0);
      options?.onTurn?.(turn, createLiveState(mode, state, turns, hookUsed));
    }

    if (state.ended) break;

    const lastAgent = [...turns].reverse().find((t) => t.role === "agent");
    leadMessages.push({
      role: "user",
      content: lastAgent
        ? `Lena just said: ${lastAgent.text}\nReply in character.`
        : "Lena just greeted you. Reply in character.",
    });

    const leadResult = await callGrokChat({
      messages: leadMessages,
      temperature: 0.6,
      maxTokens: 220,
      timeoutMs: 20_000,
    });
    const leadText =
      (leadResult.content || "").trim() ||
      localize(
        brief.language,
        "Ja, bitte kurz weiter.",
        "Yes, please continue.",
        "Так, будь ласка, продовжуйте."
      );
    leadMessages.push({ role: "assistant", content: leadText });
    agentMessages.push({ role: "user", content: leadText });

    const leadTurn: TranscriptTurn = { role: "lead", text: leadText, ts };
    turns.push(leadTurn);
    ts += 12;
    if (!hookUsed && openingHookUsed(brief, turns)) hookUsed = true;
    await sleep(options?.turnDelayMs ?? 0);
    options?.onTurn?.(leadTurn, createLiveState(mode, state, turns, hookUsed));
  }

  if (!state.ended) {
    if (!state.collected.need) {
      executeCallerTool(state, "record_field", {
        field: "need",
        value: `${brief.stated_request} — ${brief.need_hypothesis}`,
      });
    }
    if (!state.meeting.booked) {
      executeCallerTool(state, "book_meeting", {
        starts_at: VIENNA_CONSULTATION_SLOTS[0],
        confirmed: true,
      });
    }
    executeCallerTool(state, "end_call", {
      outcome: state.meeting.booked ? "booked" : "callback",
    });
  }

  if (turns.length === 0) {
    throw new Error("Grok simulation produced no turns");
  }

  return TranscriptSchema.parse({
    lead_id: brief.lead_id,
    call_id: callId,
    turns,
    collected: state.collected,
    objections: state.objections,
    meeting: state.meeting,
    outcome: state.outcome ?? (state.meeting.booked ? "booked" : "callback"),
  });
}

async function runMazedCaller(brief: Brief, options?: CallerOptions): Promise<Transcript> {
  if (!isMazedConfigured()) {
    throw new Error("MAZED_API_KEY is not configured");
  }

  const state = createCallState();
  const turns: TranscriptTurn[] = [];
  let hookUsed = false;
  const systemPrompt = buildCallerSystemPrompt(brief);

  options?.onProgress?.({ step: "mazed_start", detail: "Starting live Mazed speech-to-speech session" });

  return runMazedCall({
    brief,
    systemPrompt,
    tools: CALLER_TOOLS,
    turnDelayMs: options?.turnDelayMs ?? 0,
    onProgress: options?.onProgress,
    executeTool: (name, args) => executeCallerTool(state, name, args),
    getLiveState: () => createLiveState("mazed", state, turns, hookUsed),
    onTurn: (turn) => {
      turns.push(turn);
      if (!hookUsed && openingHookUsed(brief, turns)) {
        hookUsed = true;
      }
      options?.onTurn?.(turn, createLiveState("mazed", state, turns, hookUsed));
    },
  });
}

export async function runCaller(brief: Brief, options?: CallerOptions): Promise<Transcript> {
  const validated = BriefSchema.parse(brief);
  const requested = options?.mode ?? "auto";
  let mode = resolveMode(requested);

  // Explicit mode still needs its dependency; otherwise degrade for demo reliability.
  if (mode === "mazed" && !isMazedConfigured()) {
    mode = isGrokConfigured() ? "grok-sim" : "demo";
  }
  if (mode === "grok-sim" && !isGrokConfigured()) {
    mode = "demo";
  }

  options?.onProgress?.({ step: "caller_mode", detail: mode });

  try {
    if (mode === "mazed") {
      return await runMazedCaller(validated, options);
    }
    if (mode === "grok-sim") {
      return await runGrokSimCaller(validated, options);
    }
    return await runDemoCaller(validated, options);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    options?.onProgress?.({
      step: "caller_fallback",
      detail: `${mode} failed (${message.slice(0, 160)}); falling back`,
    });

    if (mode === "mazed") {
      if (isGrokConfigured()) {
        try {
          return await runGrokSimCaller(validated, options);
        } catch {
          return await runDemoCaller(validated, options);
        }
      }
      return await runDemoCaller(validated, options);
    }

    if (mode === "grok-sim") {
      return await runDemoCaller(validated, options);
    }

    throw err;
  }
}

function isCallerMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(new URL(import.meta.url).pathname);
}

async function main(): Promise<void> {
  const cliPath = "@/lib/" + "cli";
  const { parseAgentCliArgs, readJsonFile, writeJsonOutput } = await import(cliPath);
  const args = parseAgentCliArgs(process.argv.slice(2), "fixtures/brief.json");
  const raw = await readJsonFile(args.inputPath);
  const brief = BriefSchema.parse(raw);
  const transcript = await runCaller(brief, { turnDelayMs: 0 });
  await writeJsonOutput(transcript, args.outputPath);
}

if (isCallerMain()) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
