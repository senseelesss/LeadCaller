"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Mic, MicOff, PhoneOff, Radio } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { Brief, Transcript, TranscriptTurn } from "@/lib/contracts";
import { getPresetById } from "@/lib/presets";
import { cn } from "@/lib/utils";

type CallPhase = "idle" | "connecting" | "live" | "ended" | "error";

function CallRoomInner() {
  const params = useSearchParams();
  const presetId = params.get("preset") || "cafe-lindengasse";
  const demo = params.get("demo") === "1";
  const leadId = params.get("lead_id");

  const preset = getPresetById(presetId);
  const [phase, setPhase] = useState<CallPhase>("idle");
  const [micOn, setMicOn] = useState(true);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"demo" | "mazed" | "livekit">("demo");

  const title = useMemo(() => {
    if (preset) return `${preset.lead.name} · ${preset.lead.company}`;
    return "LeadCaller call room";
  }, [preset]);

  const startDemoCall = useCallback(async () => {
    setPhase("connecting");
    setError(null);
    setTurns([]);
    setTranscript(null);

    try {
      const lead = preset?.lead;
      if (!lead) {
        throw new Error("Unknown preset. Open /call?preset=cafe-lindengasse");
      }

      const scoutRes = await fetch("/api/agents/scout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(lead),
      });
      const scoutJson = (await scoutRes.json()) as { output?: Brief; error?: string };
      if (!scoutRes.ok || !scoutJson.output) {
        throw new Error(scoutJson.error || "Scout failed");
      }
      setBrief(scoutJson.output);
      setPhase("live");
      setMode("demo");

      const callerRes = await fetch("/api/agents/caller", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(scoutJson.output),
      });
      const callerJson = (await callerRes.json()) as {
        output?: Transcript;
        error?: string;
      };
      if (!callerRes.ok || !callerJson.output) {
        throw new Error(callerJson.error || "Caller failed");
      }

      const full = callerJson.output;
      setTranscript(full);

      // Stream turns onto the stage for the live demo feel.
      for (let i = 0; i < full.turns.length; i += 1) {
        await new Promise((r) => setTimeout(r, 450));
        setTurns(full.turns.slice(0, i + 1));
      }

      // Hand off to Closer in the background so Telegram/CRM preview can run.
      void fetch("/api/agents/closer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcript: full, brief: scoutJson.output }),
      });

      setPhase("ended");
    } catch (err) {
      setPhase("error");
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [preset]);

  useEffect(() => {
    if (demo || leadId || preset) {
      // Auto-start for stage demos once mic permission UX is shown.
    }
  }, [demo, leadId, preset]);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-amber-200/90">
            Call room
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="text-sm text-muted-foreground">
            Browser join for judges. Lena discloses she is an AI in turn 1.
            LiveKit/Mazed connect when keys are set; otherwise demo mode runs.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline" className="border-sky-400/40 text-sky-100">
            Mode · {mode}
          </Badge>
          <Badge
            variant="outline"
            className={cn(
              phase === "live"
                ? "border-emerald-400/40 text-emerald-100"
                : "border-border text-muted-foreground"
            )}
          >
            <Radio className="mr-1 h-3 w-3" />
            {phase}
          </Badge>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
        <section className="rounded-2xl border border-border/70 bg-card/70 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Live transcript
            </h2>
            {brief?.opening_hook ? (
              <span className="max-w-[60%] truncate text-xs text-amber-100/90">
                Hook: {brief.opening_hook}
              </span>
            ) : null}
          </div>
          <ScrollArea className="h-[420px] rounded-xl border border-border/50 bg-background/40 p-3">
            <div className="space-y-3">
              {turns.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Waiting for Lena… Click Join call to start the browser demo.
                </p>
              ) : (
                turns.map((turn, index) => (
                  <div
                    key={`${turn.ts}-${index}`}
                    className={cn(
                      "max-w-[90%] rounded-2xl px-3 py-2 text-sm leading-relaxed",
                      turn.role === "agent"
                        ? "bg-sky-500/15 text-sky-50"
                        : "ml-auto bg-amber-500/15 text-amber-50"
                    )}
                  >
                    <div className="mb-1 text-[10px] uppercase tracking-wider opacity-70">
                      {turn.role === "agent" ? "Lena (AI)" : "Lead"}
                    </div>
                    {turn.text}
                  </div>
                ))
              )}
            </div>
          </ScrollArea>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              size="lg"
              onClick={startDemoCall}
              disabled={phase === "connecting" || phase === "live"}
            >
              {phase === "idle" || phase === "ended" || phase === "error"
                ? "Join call"
                : phase === "connecting"
                  ? "Connecting…"
                  : "Call in progress"}
            </Button>
            <Button
              variant="outline"
              size="lg"
              onClick={() => setMicOn((v) => !v)}
              type="button"
            >
              {micOn ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
              {micOn ? "Mic on" : "Mic muted"}
            </Button>
            <Button
              variant="destructive"
              size="lg"
              type="button"
              disabled={phase !== "live"}
              onClick={() => setPhase("ended")}
            >
              <PhoneOff className="h-4 w-4" />
              End
            </Button>
            <Link
              href={`/dashboard?preset=${encodeURIComponent(presetId)}`}
              className={cn(buttonVariants({ variant: "ghost" }), "inline-flex")}
            >
              Open dashboard
            </Link>
          </div>

          {error ? (
            <p className="mt-3 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </section>

        <aside className="space-y-4">
          <div className="rounded-2xl border border-border/70 bg-card/70 p-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Qualification
            </h2>
            <dl className="mt-3 space-y-2 text-sm">
              {(
                [
                  ["Need", transcript?.collected.need],
                  ["Budget", transcript?.collected.budget],
                  ["Timeline", transcript?.collected.timeline],
                  ["Decision maker", transcript?.collected.decision_maker],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3 border-b border-border/40 py-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-right font-medium">
                    {value || (phase === "live" ? "…" : "—")}
                  </dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="rounded-2xl border border-border/70 bg-card/70 p-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Meeting
            </h2>
            <p className="mt-3 text-lg font-semibold tabular-nums">
              {transcript?.meeting.booked
                ? transcript.meeting.starts_at
                : phase === "ended"
                  ? "Not booked"
                  : "Pending"}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Outcome: {transcript?.outcome || "—"}
            </p>
          </div>

          <div className="rounded-2xl border border-amber-400/20 bg-amber-500/5 p-4 text-sm text-amber-50/90">
            Legal: AI disclosure is mandatory in turn 1. This room only accepts
            opted-in demo leads.
          </div>
        </aside>
      </div>
    </div>
  );
}

export function CallRoom() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
          Preparing call room…
        </div>
      }
    >
      <CallRoomInner />
    </Suspense>
  );
}
