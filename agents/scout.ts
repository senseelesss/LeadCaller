import { createHash } from "node:crypto";
import path from "node:path";
import {
  BriefSchema,
  LeadInputSchema,
  type Brief,
  type LeadInput,
} from "@/lib/contracts";
import {
  callGrokChat,
  extractJsonObject,
  isGrokConfigured,
  type GrokMessage,
  type GrokToolDefinition,
} from "@/lib/grok";
import { fetchPage, webSearch } from "@/lib/web-tools";

export const SCOUT_SYSTEM_PROMPT = `You are Scout, a pre-call research agent for a Vienna renovation studio's sales team. Input: a web form lead (name, company, email domain, message). You have tools: web_search(query), fetch_page(url).
Task in under 20 seconds: find the company's website/listing, understand what they do, size, location, and what their request implies.
Output ONLY valid JSON matching brief.json schema. Rules: never invent facts — if not found, write "unknown". need_hypothesis and opening_hook must be grounded in what you found or what the lead wrote. likely_objections: max 3. Keep each field under 25 words.`;

export interface ScoutOptions {
  onProgress?: (detail: { step: string; detail?: string }) => void;
  useFallback?: boolean;
  timeoutMs?: number;
}

const MAX_TOOL_ROUNDS = 3;
const DEFAULT_BUDGET_MS = 18_000;
const MAX_FIELD_WORDS = 25;

const SCOUT_TOOLS: GrokToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "web_search",
      description: "Search the public web for company or listing information.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query" },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fetch_page",
      description: "Fetch and extract plain text from a public http(s) page.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "Absolute http(s) URL" },
        },
        required: ["url"],
        additionalProperties: false,
      },
    },
  },
];

function clipWords(text: string, maxWords = MAX_FIELD_WORDS): string {
  const words = text
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length <= maxWords) return words.join(" ");
  return words.slice(0, maxWords).join(" ");
}

function normalizeLeadId(lead: LeadInput): string {
  if (lead.lead_id && lead.lead_id.trim()) return lead.lead_id.trim();
  const basis = `${lead.email}|${lead.company}|${lead.name}|${lead.message}`.toLowerCase();
  return createHash("sha256").update(basis).digest("hex").slice(0, 32);
}

function emailDomain(email: string): string {
  const at = email.lastIndexOf("@");
  if (at === -1) return "";
  return email.slice(at + 1).trim().toLowerCase();
}

function detectLanguage(lead: LeadInput): string {
  if (lead.language && lead.language.trim()) {
    return lead.language.trim().toLowerCase().slice(0, 12);
  }

  const text = `${lead.message} ${lead.company}`.toLowerCase();

  const ukHints = /[іїєґ]|будь ласка|дякую|компані/;
  if (ukHints.test(text)) return "uk";

  const deHints =
    /\b(hallo|wir|möchten|und|bitte|café|cafe|wien|schließen|schließzeit|frühling|raum|renovier|gestalten|können|kurz|sprechen)\b|[äöüß]/;
  if (deHints.test(text)) return "de";

  const enHints = /\b(hello|we|would|like|please|renovate|refresh|speak|call|budget|timeline)\b/;
  if (enHints.test(text)) return "en";

  return "en";
}

function extractStatedRequest(message: string, language: string): string {
  const m = message.trim();
  if (!m) return "unknown";

  // Prefer a short grounded paraphrase from the lead's own words.
  const lower = m.toLowerCase();
  if (/hauptraum|main room|haupt.?raum/.test(lower) && /auffrisch|renov|gestalt|refresh|redesign/.test(lower)) {
    return language === "de" ? "Hauptraum auffrischen und neu gestalten" : "Refresh and redesign the main room";
  }
  if (/renov|auffrisch|gestalt|redesign|refresh|refurbish/.test(lower)) {
    return clipWords(m.split(/[.!?]/)[0] ?? m);
  }
  return clipWords(m.split(/[.!?]/)[0] ?? m);
}

function buildNeedHypothesis(lead: LeadInput, language: string): string {
  const msg = lead.message.toLowerCase();
  const parts: string[] = [];

  if (/frühling|spring|saison|season/.test(msg)) {
    parts.push(language === "de" ? "Auffrischung vor der Frühlingssaison" : "Refresh before spring season");
  }
  if (/schließ|closing|downtime|minimal|kurz/.test(msg)) {
    parts.push(language === "de" ? "kurze Schließzeit nötig" : "minimal closing time needed");
  }
  if (/1070|neubau|wien|vienna/.test(msg) || /wien|vienna/i.test(lead.company)) {
    parts.push(language === "de" ? "Standort Wien" : "Vienna location");
  }

  if (parts.length === 0) {
    const first = lead.message.trim().split(/[.!?]/)[0]?.trim();
    return first ? clipWords(first) : "unknown";
  }
  return clipWords(parts.join("; "));
}

function buildLikelyObjections(lead: LeadInput): string[] {
  const msg = lead.message.toLowerCase();
  const objections: string[] = [];

  if (/schließ|closing|downtime|betrieb|open/.test(msg)) {
    objections.push("downtime / disruption during works");
  } else {
    objections.push("downtime / disruption");
  }

  objections.push("budget / price");

  if (/frühling|spring|saison|season|termin|timeline|schedule|zeit/.test(msg)) {
    objections.push("schedule / timing before season");
  } else {
    objections.push("schedule / availability");
  }

  return objections.slice(0, 3).map((o) => clipWords(o));
}

function buildOpeningHook(lead: LeadInput, language: string): string {
  const msg = lead.message.toLowerCase();
  const bits: string[] = [];

  if (/frühling|spring|saison|season/.test(msg)) {
    bits.push(language === "de" ? "Frühlingssaison" : "spring season");
  }
  if (/schließ|closing|minimal|kurz/.test(msg)) {
    bits.push(language === "de" ? "minimale Schließtage" : "minimal closing days");
  }
  if (/hauptraum|main room/.test(msg)) {
    bits.push(language === "de" ? "Hauptraum" : "main room");
  }

  if (bits.length > 0) {
    const joined =
      language === "de"
        ? bits.length === 1
          ? bits[0]!
          : `${bits.slice(0, -1).join(", ")} und ${bits[bits.length - 1]}`
        : bits.length === 1
          ? bits[0]!
          : `${bits.slice(0, -1).join(", ")} and ${bits[bits.length - 1]}`;
    return clipWords(
      language === "de"
        ? `Bezug auf ${joined} aus der Anfrage`
        : `Mention ${joined} from their request`
    );
  }

  const first = lead.message.trim().split(/[.!?]/)[0]?.trim();
  if (first) {
    return clipWords(
      language === "de" ? `Bezug auf: ${first}` : `Reference their note: ${first}`
    );
  }
  return clipWords(`Reference ${lead.company} inquiry`);
}

function buildCompanySummary(
  lead: LeadInput,
  pageText: string | null,
  pageTitle: string | null
): string {
  const clues: string[] = [];
  const domain = emailDomain(lead.email);
  const blob = `${lead.message} ${pageText ?? ""} ${pageTitle ?? ""}`.toLowerCase();

  if (/café|cafe|coffee|kaffee/.test(blob) || /café|cafe/i.test(lead.company)) {
    clues.push("café");
  }
  if (/1070/.test(blob)) clues.push("1070");
  if (/neubau/.test(blob)) clues.push("Neubau");
  if (/wien|vienna/.test(blob)) clues.push("Vienna");

  // Never invent seat counts or founding years — only include if present in source text.
  const seats = blob.match(/\b(\d{1,3})\s*(seats|sitz|plätze|platz)\b/i);
  if (seats) clues.push(`${seats[1]} seats`);
  const year = blob.match(/\b(opened|seit|since|gegründet|founded)\s+(in\s+)?(19|20)\d{2}\b/i);
  if (year) {
    const y = year[0].match(/(19|20)\d{2}/);
    if (y) clues.push(`since ${y[0]}`);
  }

  if (clues.length === 0) {
    if (domain && !domain.includes("gmail") && !domain.includes("hotmail") && !domain.includes("yahoo")) {
      return clipWords(`${lead.company} (${domain})`);
    }
    if (lead.company.trim()) {
      // Name alone is known; no invented details.
      return "unknown";
    }
    return "unknown";
  }

  return clipWords(`${lead.company}: ${clues.join(", ")}`);
}

function enforceBriefLimits(brief: Brief): Brief {
  return BriefSchema.parse({
    ...brief,
    company_summary: clipWords(brief.company_summary),
    stated_request: clipWords(brief.stated_request),
    need_hypothesis: clipWords(brief.need_hypothesis),
    opening_hook: clipWords(brief.opening_hook),
    likely_objections: brief.likely_objections.slice(0, 3).map((o) => clipWords(o)),
    language: brief.language.slice(0, 12),
  });
}

export async function buildGroundedFallbackBrief(
  lead: LeadInput,
  options?: { fetchWebsite?: boolean; fetchTimeoutMs?: number }
): Promise<Brief> {
  const language = detectLanguage(lead);
  let pageText: string | null = null;
  let pageTitle: string | null = null;

  const shouldFetch = options?.fetchWebsite !== false && Boolean(lead.website?.trim());
  if (shouldFetch && lead.website) {
    const timeoutMs = options?.fetchTimeoutMs ?? 3_000;
    const pagePromise = fetchPage(lead.website);
    const timed = await Promise.race([
      pagePromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (timed && timed.ok) {
      pageText = timed.text;
      pageTitle = timed.title;
    }
  }

  const brief: Brief = {
    lead_id: normalizeLeadId(lead),
    name: lead.name,
    company: lead.company,
    company_summary: buildCompanySummary(lead, pageText, pageTitle),
    stated_request: extractStatedRequest(lead.message, language),
    need_hypothesis: buildNeedHypothesis(lead, language),
    likely_objections: buildLikelyObjections(lead),
    opening_hook: buildOpeningHook(lead, language),
    language,
  };

  return enforceBriefLimits(brief);
}

function normalizeParsedBrief(raw: unknown, lead: LeadInput): Brief {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const objectionsRaw = Array.isArray(obj.likely_objections)
    ? obj.likely_objections.map((x) => String(x))
    : [];

  const candidate = {
    lead_id: String(obj.lead_id || normalizeLeadId(lead)),
    name: String(obj.name || lead.name),
    company: String(obj.company || lead.company),
    company_summary: String(obj.company_summary || "unknown"),
    stated_request: String(obj.stated_request || "unknown"),
    need_hypothesis: String(obj.need_hypothesis || "unknown"),
    likely_objections: objectionsRaw.slice(0, 3).filter((s) => s.trim().length > 0),
    opening_hook: String(obj.opening_hook || "unknown"),
    language: String(obj.language || detectLanguage(lead)),
  };

  if (candidate.likely_objections.length === 0) {
    candidate.likely_objections = ["budget / price", "downtime / disruption", "schedule"];
  }

  return enforceBriefLimits(BriefSchema.parse(candidate));
}

async function runScoutWithGrok(lead: LeadInput, options?: ScoutOptions): Promise<Brief> {
  const budgetMs = options?.timeoutMs ?? DEFAULT_BUDGET_MS;
  const started = Date.now();
  const remaining = () => Math.max(500, budgetMs - (Date.now() - started));

  options?.onProgress?.({ step: "searching", detail: "starting Grok research loop" });

  const userPayload = {
    lead_id: normalizeLeadId(lead),
    name: lead.name,
    company: lead.company,
    email: lead.email,
    phone: lead.phone,
    website: lead.website,
    message: lead.message,
    language: lead.language ?? detectLanguage(lead),
    brief_schema: {
      lead_id: "string",
      name: "string",
      company: "string",
      company_summary: "string",
      stated_request: "string",
      need_hypothesis: "string",
      likely_objections: ["string", "string", "string"],
      opening_hook: "string",
      language: "string",
    },
  };

  const messages: GrokMessage[] = [
    { role: "system", content: SCOUT_SYSTEM_PROMPT },
    {
      role: "user",
      content: `Research this lead and return ONLY valid brief JSON.\n${JSON.stringify(userPayload, null, 2)}`,
    },
  ];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    if (Date.now() - started > budgetMs) {
      throw new Error("Scout Grok budget exceeded");
    }

    const result = await callGrokChat({
      messages,
      tools: SCOUT_TOOLS,
      temperature: 0.2,
      maxTokens: 900,
      timeoutMs: remaining(),
      jsonMode: round === MAX_TOOL_ROUNDS - 1,
    });

    if (result.toolCalls.length > 0) {
      messages.push({
        role: "assistant",
        content: result.content || null,
        tool_calls: result.toolCalls,
      });

      for (const call of result.toolCalls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
        } catch {
          args = {};
        }

        let toolPayload: unknown;
        if (call.function.name === "web_search") {
          options?.onProgress?.({
            step: "searching",
            detail: String(args.query ?? ""),
          });
          toolPayload = await webSearch(String(args.query ?? lead.company));
        } else if (call.function.name === "fetch_page") {
          options?.onProgress?.({
            step: "fetching",
            detail: String(args.url ?? ""),
          });
          toolPayload = await fetchPage(String(args.url ?? ""));
        } else {
          toolPayload = { error: `Unknown tool: ${call.function.name}` };
        }

        messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.function.name,
          content: JSON.stringify(toolPayload).slice(0, 12_000),
        });
      }
      continue;
    }

    options?.onProgress?.({ step: "synthesizing", detail: "parsing Grok JSON" });
    const parsed = extractJsonObject(result.content || "");
    return normalizeParsedBrief(parsed, lead);
  }

  // Final forced JSON pass without tools if the model kept calling tools.
  options?.onProgress?.({ step: "synthesizing", detail: "final JSON pass" });
  messages.push({
    role: "user",
    content:
      "Stop using tools. Output ONLY the brief JSON object now. Use \"unknown\" for missing facts. Max 3 likely_objections. Each field under 25 words.",
  });
  const final = await callGrokChat({
    messages,
    temperature: 0.1,
    maxTokens: 700,
    timeoutMs: remaining(),
    jsonMode: true,
  });
  return normalizeParsedBrief(extractJsonObject(final.content || ""), lead);
}

export async function runScout(lead: LeadInput, options?: ScoutOptions): Promise<Brief> {
  const validated = LeadInputSchema.parse(lead);

  if (isGrokConfigured() && !options?.useFallback) {
    try {
      return await runScoutWithGrok(validated, options);
    } catch {
      options?.onProgress?.({
        step: "synthesizing",
        detail: "Grok failed; using grounded fallback",
      });
    }
  }

  options?.onProgress?.({ step: "synthesizing", detail: "grounded fallback" });
  // Skip network in unit tests when useFallback is true.
  return buildGroundedFallbackBrief(validated, {
    fetchWebsite: options?.useFallback === true ? false : true,
    fetchTimeoutMs: 3_000,
  });
}

function isScoutMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(new URL(import.meta.url).pathname);
}

async function main(): Promise<void> {
  const cliPath = "@/lib/" + "cli";
  const { parseAgentCliArgs, readJsonFile, writeJsonOutput } = await import(cliPath);
  const args = parseAgentCliArgs(process.argv.slice(2), "fixtures/lead.json");
  const raw = await readJsonFile(args.inputPath);
  const lead = LeadInputSchema.parse(raw);
  const brief = await runScout(lead, {
    useFallback: !isGrokConfigured(),
    onProgress: ({ step, detail }) => {
      if (detail) {
        process.stderr.write(`[scout] ${step}: ${detail}\n`);
      } else {
        process.stderr.write(`[scout] ${step}\n`);
      }
    },
  });
  await writeJsonOutput(brief, args.outputPath);
}

if (isScoutMain()) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`scout failed: ${message}\n`);
    process.exitCode = 1;
  });
}
