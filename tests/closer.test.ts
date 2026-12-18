import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeRubricScore, runCloser } from "@/agents/closer";
import { ResultSchema, TranscriptSchema, type Transcript } from "@/lib/contracts";

const fixturesDir = path.resolve(__dirname, "../fixtures");

function loadTranscript(): Transcript {
  const raw = JSON.parse(
    readFileSync(path.join(fixturesDir, "transcript.json"), "utf-8")
  );
  return TranscriptSchema.parse(raw);
}

function makePartialCallbackLead(): Transcript {
  const base = loadTranscript();
  return TranscriptSchema.parse({
    ...base,
    lead_id: "callback-partial-001",
    call_id: "call-callback-001",
    turns: [
      {
        role: "agent",
        text: "Grüß Gott, hier ist Lena vom Wiener Renovierungsstudio. Passt ein kurzer Austausch?",
        ts: 0,
      },
      {
        role: "lead",
        text: "Ja kurz. Wir brauchen eine Auffrischung der Praxisräume, aber ich muss noch mit meinem Partner sprechen.",
        ts: 10,
      },
      {
        role: "agent",
        text: "Verstehe. Haben Sie schon ein grobes Budget im Kopf?",
        ts: 20,
      },
      {
        role: "lead",
        text: "Noch nicht final. Rufen Sie bitte nächste Woche nochmal an.",
        ts: 30,
      },
    ],
    collected: {
      need: "Auffrischung der Praxisräume",
      budget: "",
      timeline: "Callback next week",
      decision_maker: "",
    },
    objections: [{ type: "needs partner", handled: false }],
    meeting: { starts_at: "", booked: false },
    outcome: "callback",
  });
}

function makeLowScoringLead(): Transcript {
  return TranscriptSchema.parse({
    lead_id: "not-interested-001",
    call_id: "call-ni-001",
    turns: [
      {
        role: "agent",
        text: "Hello, this is Lena from the Vienna renovation studio. Do you have two minutes?",
        ts: 0,
      },
      {
        role: "lead",
        text: "Not interested, please remove us from your list.",
        ts: 8,
      },
    ],
    collected: {
      need: "",
      budget: "",
      timeline: "",
      decision_maker: "",
    },
    objections: [{ type: "not interested", handled: true }],
    meeting: { starts_at: "", booked: false },
    outcome: "not_interested",
  });
}

describe("computeRubricScore", () => {
  it("scores the booked Café Lindengasse fixture at 10/10", () => {
    const transcript = loadTranscript();
    const rubric = computeRubricScore(transcript);
    expect(rubric.score).toBe(10);
    expect(rubric.criteria.every((c) => c.points === 2)).toBe(true);
    expect(rubric.score_reason.toLowerCase()).toMatch(/budget|need|meeting|decision|timeline/);
    for (const criterion of rubric.criteria) {
      expect(criterion.evidence.length).toBeGreaterThan(0);
      if (criterion.points === 2) {
        expect(criterion.evidence.toLowerCase()).not.toContain("no ");
      }
    }
  });

  it("scores a partial callback lead in the mid range", () => {
    const rubric = computeRubricScore(makePartialCallbackLead());
    expect(rubric.score).toBeGreaterThanOrEqual(1);
    expect(rubric.score).toBeLessThan(10);
    expect(rubric.criteria.find((c) => c.key === "clear_need")?.points).toBe(2);
    expect(rubric.criteria.find((c) => c.key === "budget_stated")?.points).toBe(0);
    expect(rubric.criteria.find((c) => c.key === "meeting_booked")?.points).toBe(0);
  });

  it("scores a not-interested lead at the floor (1)", () => {
    const rubric = computeRubricScore(makeLowScoringLead());
    expect(rubric.score).toBe(1);
    expect(rubric.criteria.every((c) => c.points === 0)).toBe(true);
  });
});

describe("runCloser", () => {
  it("returns a valid Result with word-limited email, telegram card, and mock deliveries", async () => {
    const transcript = loadTranscript();
    const output = await runCloser(transcript, { skipDeliveries: false });

    const result = ResultSchema.parse(output.result);
    expect(result.lead_id).toBe(transcript.lead_id);
    expect(result.score).toBe(10);
    expect(result.telegram_card.trim().length).toBeGreaterThan(0);
    expect(result.followup_email.subject.trim().length).toBeGreaterThan(0);

    const words = result.followup_email.body.trim().split(/\s+/).filter(Boolean);
    expect(words.length).toBeLessThanOrEqual(120);

    expect(output.delivery.supabase.mode).toBe("mock");
    expect(output.delivery.supabase.sent).toBe(false);
    expect(output.delivery.telegram.mode).toBe("mock");
    expect(output.delivery.telegram.sent).toBe(false);
    expect(output.delivery.email.mode).toBe("preview");
  });

  it("never invents details outside the transcript", async () => {
    const transcript = makeLowScoringLead();
    const output = await runCloser(transcript, { skipDeliveries: true });
    const blob = JSON.stringify(output.result).toLowerCase();

    expect(blob).not.toMatch(/15[,.]?000|lindengasse|markus huber|easter/);
    expect(output.result.score).toBe(1);
    expect(output.result.telegram_card).toMatch(/not interested|cool lead|n\/a|outcome/i);
  });

  it("writes German follow-up for German booked calls and references a lead quote", async () => {
    const transcript = loadTranscript();
    const output = await runCloser(transcript, { skipDeliveries: true });
    expect(output.result.followup_email.body.toLowerCase()).toMatch(/grüß|guten|herr|termin/);
    expect(output.result.followup_email.body).toMatch(/15\.?000|holztheke|hauptraum|vier tage|sitzplätze/i);
    expect(output.result.followup_email.body).toMatch(/15:00|22/);
  });
});
