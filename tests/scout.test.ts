import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BriefSchema, LeadInputSchema, type LeadInput } from "@/lib/contracts";
import { assertSafePublicUrl } from "@/lib/web-tools";
import { runScout } from "@/agents/scout";

const fixturesDir = path.resolve(__dirname, "../fixtures");

function loadLeadFixture(): LeadInput {
  const raw = JSON.parse(readFileSync(path.join(fixturesDir, "lead.json"), "utf-8"));
  return LeadInputSchema.parse(raw);
}

function assertFieldWordLimits(brief: ReturnType<typeof BriefSchema.parse>): void {
  const fields = [
    brief.company_summary,
    brief.stated_request,
    brief.need_hypothesis,
    brief.opening_hook,
    ...brief.likely_objections,
  ];
  for (const field of fields) {
    const words = field.trim().split(/\s+/).filter(Boolean);
    expect(words.length).toBeLessThanOrEqual(25);
  }
}

describe("assertSafePublicUrl SSRF protection", () => {
  const blocked = [
    "http://127.0.0.1",
    "http://localhost",
    "http://169.254.169.254/latest/meta-data",
    "http://10.0.0.1",
    "http://192.168.1.1",
    "http://[::1]",
    "file:///etc/passwd",
    "javascript:alert(1)",
  ];

  for (const url of blocked) {
    it(`blocks ${url}`, async () => {
      await expect(assertSafePublicUrl(url)).rejects.toThrow();
    });
  }

  it("rejects credentials in URL", async () => {
    await expect(assertSafePublicUrl("https://user:pass@example.com/")).rejects.toThrow();
  });

  it("rejects data: scheme", async () => {
    await expect(assertSafePublicUrl("data:text/html,hi")).rejects.toThrow();
  });
});

describe("runScout", () => {
  it("returns a valid grounded brief for fixtures/lead.json", async () => {
    const lead = loadLeadFixture();
    const brief = await runScout(lead, { useFallback: true });

    const parsed = BriefSchema.parse(brief);
    expect(parsed.lead_id).toBe(lead.lead_id);
    expect(parsed.language).toBe("de");
    expect(parsed.name).toBe("Markus Huber");
    expect(parsed.company).toBe("Café Lindengasse");
    expect(parsed.likely_objections.length).toBeGreaterThan(0);
    expect(parsed.likely_objections.length).toBeLessThanOrEqual(3);

    const hook = parsed.opening_hook.toLowerCase();
    expect(
      /spring|frühling|schließ|closing|hauptraum|minimal/.test(hook)
    ).toBe(true);

    // Must not invent seat counts / founding years absent from lead input when useFallback skips fetch.
    expect(parsed.company_summary.toLowerCase()).not.toMatch(/\b40\s*seats?\b/);
    expect(parsed.company_summary.toLowerCase()).not.toMatch(/\b2015\b/);

    assertFieldWordLimits(parsed);
  });

  it("returns unknown for missing facts on a minimal lead without inventing details", async () => {
    const lead = LeadInputSchema.parse({
      name: "Ada Example",
      company: "Example GmbH",
      message: "Please call me about a project.",
    });

    const brief = await runScout(lead, { useFallback: true });
    const parsed = BriefSchema.parse(brief);

    expect(parsed.lead_id.length).toBeGreaterThan(0);
    expect(parsed.company_summary).toBe("unknown");
    expect(parsed.likely_objections.length).toBeLessThanOrEqual(3);
    expect(parsed.opening_hook.toLowerCase()).not.toMatch(/\b40\s*seats?\b|\b2015\b|neubau/);
    assertFieldWordLimits(parsed);
  });

  it("enforces <= 25 words per brief field", async () => {
    const lead = LeadInputSchema.parse({
      lead_id: "word-limit-test",
      name: "Test Lead",
      company: "Test Co",
      email: "hello@testco.example",
      language: "en",
      message:
        "We want to renovate our lobby before summer and keep disruption low while staying on budget if possible.",
    });

    const brief = await runScout(lead, { useFallback: true });
    assertFieldWordLimits(BriefSchema.parse(brief));
  });

  it("calls onProgress during fallback synthesis", async () => {
    const lead = loadLeadFixture();
    const steps: string[] = [];
    await runScout(lead, {
      useFallback: true,
      onProgress: ({ step }) => steps.push(step),
    });
    expect(steps).toContain("synthesizing");
  });
});
