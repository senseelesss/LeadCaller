"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ArrowRight, Mic, ShieldCheck, Workflow } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { LeadInput } from "@/lib/contracts";
import { LEAD_PRESETS } from "@/lib/presets";
import { cn } from "@/lib/utils";

const EMPTY: LeadInput = {
  name: "",
  company: "",
  email: "",
  phone: "",
  website: "",
  message: "",
  language: "de",
};

export function LandingForm() {
  const router = useRouter();
  const [lead, setLead] = useState<LeadInput>(LEAD_PRESETS[0].lead);
  const [consent, setConsent] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [presetId, setPresetId] = useState(LEAD_PRESETS[0].id);

  const canSubmit = useMemo(
    () =>
      consent &&
      lead.name.trim().length > 0 &&
      lead.company.trim().length > 0 &&
      lead.message.trim().length > 0,
    [consent, lead]
  );

  function applyPreset(id: string) {
    const preset = LEAD_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPresetId(id);
    setLead(preset.lead);
    setConsent(true);
    setError(null);
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!consent) {
      setError("Consent is required before an AI voice call can start.");
      return;
    }
    if (!canSubmit) {
      setError("Please fill name, company, and message.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...lead, consent: true }),
      });
      const data = (await res.json()) as {
        error?: string;
        lead_id?: string;
        call_url?: string;
        dashboard_url?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Could not create lead");
      }
      const target =
        data.call_url ||
        `/call?lead_id=${encodeURIComponent(data.lead_id || "")}&preset=${encodeURIComponent(presetId)}`;
      router.push(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-10 px-4 py-10 lg:grid-cols-[1.1fr_0.9fr] lg:items-start lg:py-16">
      <section className="space-y-8">
        <div className="space-y-4">
          <p className="text-sm font-medium uppercase tracking-[0.22em] text-amber-200/90 sm:text-base">
            LeadCaller
          </p>
          <h1 className="max-w-xl text-4xl font-semibold tracking-tight text-foreground sm:text-5xl lg:text-6xl">
            Form to qualified voice call in under three minutes.
          </h1>
          <p className="max-w-lg text-lg text-muted-foreground sm:text-xl">
            Scout researches the lead, Lena qualifies live with AI disclosure,
            Closer scores and notifies your sales manager — without mid-call
            multi-agent lag.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {[
            {
              icon: Workflow,
              title: "Scout",
              body: "Company context + opening hook before the dial.",
            },
            {
              icon: Mic,
              title: "Caller",
              body: "Single-agent Mazed voice turn. Zero chaining.",
            },
            {
              icon: ShieldCheck,
              title: "Closer",
              body: "Score, Telegram card, CRM write, follow-up email.",
            },
          ].map((item) => (
            <div
              key={item.title}
              className="rounded-xl border border-border/60 bg-card/50 p-4"
            >
              <item.icon className="mb-3 h-5 w-5 text-amber-200" />
              <h2 className="text-sm font-semibold">{item.title}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{item.body}</p>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-3">
          <Link
            href="/dashboard"
            className={cn(buttonVariants({ size: "lg" }), "inline-flex")}
          >
            Open live dashboard
            <ArrowRight className="h-4 w-4" />
          </Link>
          <Link
            href="/call?demo=1"
            className={cn(buttonVariants({ variant: "outline", size: "lg" }), "inline-flex")}
          >
            Join demo call room
          </Link>
        </div>
      </section>

      <section className="rounded-2xl border border-border/70 bg-card/80 p-5 shadow-[0_0_0_1px_rgba(255,255,255,0.03)] backdrop-blur">
        <div className="mb-4 space-y-1">
          <h2 className="text-lg font-semibold">Request a consultation</h2>
          <p className="text-sm text-muted-foreground">
            Opt-in only. After submit you join the AI call room in your browser.
          </p>
        </div>

        <div className="mb-4 flex flex-wrap gap-2">
          {LEAD_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset.id)}
              className={cn(
                "rounded-md border px-3 py-1.5 text-xs transition-colors",
                presetId === preset.id
                  ? "border-amber-400/50 bg-amber-400/10 text-amber-100"
                  : "border-border/70 text-muted-foreground hover:bg-muted/40"
              )}
            >
              {preset.shortLabel}
            </button>
          ))}
        </div>

        <form className="space-y-3" onSubmit={onSubmit}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              placeholder="Name"
              value={lead.name}
              onChange={(e) => setLead({ ...lead, name: e.target.value })}
              required
            />
            <Input
              placeholder="Company"
              value={lead.company}
              onChange={(e) => setLead({ ...lead, company: e.target.value })}
              required
            />
            <Input
              placeholder="Email"
              type="email"
              value={lead.email || ""}
              onChange={(e) => setLead({ ...lead, email: e.target.value })}
            />
            <Input
              placeholder="Phone"
              value={lead.phone || ""}
              onChange={(e) => setLead({ ...lead, phone: e.target.value })}
            />
          </div>
          <Textarea
            placeholder="What should we renovate?"
            value={lead.message}
            onChange={(e) => setLead({ ...lead, message: e.target.value })}
            rows={4}
            required
          />

          <label className="flex items-start gap-3 rounded-lg border border-border/60 bg-background/40 px-3 py-3 text-sm sm:text-base">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-amber-400"
              checked={consent}
              onChange={(e) => {
                setConsent(e.target.checked);
                setError(null);
              }}
              required
            />
            <span>
              I consent to an immediate AI voice qualification call from LeadCaller
              (demo data only, no cold calling).
            </span>
          </label>

          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}

          <Button type="submit" className="w-full" size="lg" disabled={!canSubmit || submitting}>
            {submitting ? "Starting call…" : "Submit & join AI call"}
          </Button>
        </form>
      </section>
    </div>
  );
}
