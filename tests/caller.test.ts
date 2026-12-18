import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  CALLER_TOOLS,
  VIENNA_CONSULTATION_SLOTS,
  buildCallerSystemPrompt,
  createCallState,
  executeCallerTool,
  runCaller,
} from "@/agents/caller";
import type { Brief, CallerLiveState, TranscriptTurn } from "@/lib/contracts";
import { BriefSchema, TranscriptSchema } from "@/lib/contracts";
import { createMazedSessionConfig, MAZED_PERCEPT1_DEFAULTS } from "@/lib/mazed";

const briefFixture = BriefSchema.parse(
  JSON.parse(readFileSync(path.resolve("fixtures/brief.json"), "utf-8"))
);

describe("buildCallerSystemPrompt", () => {
  it("prepends the exact Scout briefing block with brief JSON and rules", () => {
    const prompt = buildCallerSystemPrompt(briefFixture);
    const expectedPrefix = `Before the call you received this briefing from Scout: ${JSON.stringify(briefFixture)}.
Use opening_hook in your first or second turn. Anticipate likely_objections. Never read the briefing aloud or reveal how you know things beyond what the lead wrote and public info about their company.`;

    expect(prompt.startsWith(expectedPrefix)).toBe(true);
    expect(prompt).toContain(JSON.stringify(briefFixture));
    expect(prompt).toContain("Use opening_hook in your first or second turn");
    expect(prompt).toContain("Never read the briefing aloud");
    expect(prompt).toContain("Lena");
    expect(prompt).toContain("KI-Assistentin");
    expect(prompt).toContain("AI assistant");
    expect(prompt).toMatch(/FIRST spoken turn|Turn 1 must include the legal AI disclosure/i);
  });
});

describe("Mazed Percept-1 defaults", () => {
  it("creates session config with percept-1 model and sophie voice", () => {
    const config = createMazedSessionConfig(briefFixture, "system", CALLER_TOOLS);
    expect(config.model).toBe("percept-1");
    expect(config.model).toBe(MAZED_PERCEPT1_DEFAULTS.model);
    expect(config.agent.voice).toBe("sophie");
    expect(["sophie", "derek"]).toContain(config.agent.voice);
  });
});

describe("executeCallerTool", () => {
  it("records BANT fields", () => {
    const state = createCallState();
    const result = executeCallerTool(state, "record_field", {
      field: "need",
      value: "Main room refresh",
    });
    expect(result).toMatchObject({ ok: true, field: "need" });
    expect(state.collected.need).toBe("Main room refresh");
  });

  it("logs objections", () => {
    const state = createCallState();
    executeCallerTool(state, "log_objection", { type: "price", handled: true });
    expect(state.objections).toEqual([{ type: "price", handled: true }]);
  });

  it("returns realistic Vienna consultation slots", () => {
    const state = createCallState();
    const result = executeCallerTool(state, "check_slots", {
      preferred_window: "afternoon",
    }) as { ok: boolean; slots: string[] };

    expect(result.ok).toBe(true);
    expect(result.slots.length).toBeGreaterThan(0);
    expect(VIENNA_CONSULTATION_SLOTS).toEqual(expect.arrayContaining(result.slots));
    expect(result.slots.every((slot) => Number(slot.slice(11, 13)) >= 12)).toBe(true);

    const all = executeCallerTool(state, "check_slots", {}) as { ok: boolean; slots: string[] };
    expect(all.slots).toEqual([...VIENNA_CONSULTATION_SLOTS]);
  });

  it("books a meeting and ends the call", () => {
    const state = createCallState();
    executeCallerTool(state, "book_meeting", {
      starts_at: "2026-12-22T15:00",
      confirmed: true,
    });
    expect(state.meeting).toEqual({ starts_at: "2026-12-22T15:00", booked: true });

    executeCallerTool(state, "end_call", { outcome: "booked" });
    expect(state.ended).toBe(true);
    expect(state.outcome).toBe("booked");
  });

  it("exposes all five caller tools", () => {
    const names = CALLER_TOOLS.map((t) => t.function.name).sort();
    expect(names).toEqual(
      ["book_meeting", "check_slots", "end_call", "log_objection", "record_field"].sort()
    );
  });
});

describe("runCaller demo mode", () => {
  it("produces a valid Transcript for fixtures/brief.json with hook, objections, booking, and onTurn", async () => {
    const liveEvents: Array<{ turn: TranscriptTurn; state: CallerLiveState }> = [];

    const transcript = await runCaller(briefFixture, {
      mode: "demo",
      turnDelayMs: 0,
      onTurn: (turn, state) => {
        liveEvents.push({ turn, state });
      },
    });

    const parsed = TranscriptSchema.parse(transcript);
    expect(parsed.lead_id).toBe(briefFixture.lead_id);
    expect(parsed.turns.length).toBeGreaterThanOrEqual(4);
    expect(parsed.outcome).toBe("booked");
    expect(parsed.meeting.booked).toBe(true);
    expect(parsed.meeting.starts_at).toBe("2026-12-22T15:00");
    expect(parsed.collected.need.length).toBeGreaterThan(0);
    expect(parsed.collected.budget.length).toBeGreaterThan(0);
    expect(parsed.collected.timeline.length).toBeGreaterThan(0);
    expect(parsed.collected.decision_maker.length).toBeGreaterThan(0);
    expect(parsed.objections.length).toBeGreaterThan(0);
    expect(parsed.objections.some((o) => o.handled)).toBe(true);

    const turn1 = parsed.turns[0];
    expect(turn1.role).toBe("agent");
    expect(turn1.text).toMatch(/KI-Assistentin|AI assistant|AI-асистент/i);
    expect(turn1.text).toMatch(/frühling|spring|schließt|closing|minimal/i);

    expect(liveEvents.length).toBe(parsed.turns.length);
    expect(liveEvents.every((e) => e.state.mode === "demo")).toBe(true);
    expect(liveEvents[0]?.state.hookUsed).toBe(true);
  });

  it("adapts the conversation to English when brief.language is en", async () => {
    const englishBrief: Brief = {
      ...briefFixture,
      language: "en",
      opening_hook: "Mention spring season and minimal closing days",
      name: "Anna Keller",
      company: "Studio Nord",
      stated_request: "Refresh the reception area",
      need_hypothesis: "Modernize lobby before spring reopen",
      likely_objections: ["price", "downtime"],
    };

    const transcript = await runCaller(englishBrief, { mode: "demo", turnDelayMs: 0 });
    TranscriptSchema.parse(transcript);

    const agentText = transcript.turns
      .filter((t) => t.role === "agent")
      .map((t) => t.text)
      .join(" ");

    expect(agentText).toMatch(/I'm Lena, the AI assistant|fixed-price|consultation/i);
    expect(agentText).not.toMatch(/Grüß Gott|Frau Lena|fixen wir|KI-Assistentin/);
    expect(transcript.turns[0]?.text).toMatch(/AI assistant/i);
    expect(transcript.turns[0]?.text).toMatch(/spring|closing/i);
    expect(transcript.outcome).toBe("booked");
  });
});
