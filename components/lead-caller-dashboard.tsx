"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  RefreshCw,
  RotateCcw,
  Rocket,
  Workflow,
  Zap,
} from "lucide-react";
import { AgentColumn } from "@/components/agent-column";
import { LeadIntakeForm } from "@/components/lead-intake-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import type {
  AgentName,
  AgentStatus,
  Brief,
  CallerLiveState,
  CloserOutput,
  LeadInput,
  PipelineEvent,
  Transcript,
} from "@/lib/contracts";
import { LEAD_PRESETS, type LeadPreset } from "@/lib/presets";
import { cn } from "@/lib/utils";

type IntegrationModes = {
  grok: boolean;
  mazed: boolean;
  apify: boolean;
  supabase: boolean;
  telegram: boolean;
};

type ServiceState = "live" | "demo" | "unknown";

type AgentRuntime = {
  status: AgentStatus;
  startedAt?: number;
  elapsedMs?: number;
  error?: string | null;
};

const DEFAULT_PRESET = LEAD_PRESETS[0];
const FAST_DEMO_DELAY_MS = 300;

function serviceState(live: boolean | undefined, statusKnown: boolean): ServiceState {
  if (!statusKnown) return "unknown";
  return live ? "live" : "demo";
}

function modeLabel(state: ServiceState): string {
  if (state === "live") return "Live";
  if (state === "demo") return "Sample/Demo";
  return "Unknown";
}

function dotClass(state: ServiceState): string {
  if (state === "live") return "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.55)]";
  if (state === "demo") return "bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.45)]";
  return "bg-red-400 shadow-[0_0_10px_rgba(248,113,113,0.45)]";
}

function modeClass(state: ServiceState): string {
  if (state === "live") {
    return "border-emerald-500/40 bg-emerald-500/10 text-emerald-50";
  }
  if (state === "demo") {
    return "border-amber-500/40 bg-amber-500/10 text-amber-50";
  }
  return "border-red-500/40 bg-red-500/10 text-red-50";
}

export function LeadCallerDashboard() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-1 items-center justify-center p-8 text-base text-muted-foreground sm:text-lg">
          Loading LeadCaller console…
        </div>
      }
    >
      <LeadCallerDashboardInner />
    </Suspense>
  );
}

function LeadCallerDashboardInner() {
  const [presets, setPresets] = useState<LeadPreset[]>(LEAD_PRESETS);
  const [integrations, setIntegrations] = useState<IntegrationModes>({
    grok: false,
    mazed: false,
    apify: false,
    supabase: false,
    telegram: false,
  });
  const [statusKnown, setStatusKnown] = useState(false);
  const [lead, setLead] = useState<LeadInput>(DEFAULT_PRESET.lead);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(
    DEFAULT_PRESET.id
  );
  const [consent, setConsent] = useState(true);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [events, setEvents] = useState<PipelineEvent[]>([]);
  const [eventsOpen, setEventsOpen] = useState(true);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [liveState, setLiveState] = useState<CallerLiveState | null>(null);
  const [closer, setCloser] = useState<CloserOutput | null>(null);
  const [agents, setAgents] = useState<Record<AgentName, AgentRuntime>>({
    scout: { status: "idle" },
    caller: { status: "idle" },
    closer: { status: "idle" },
  });

  const wsEndpoint =
    typeof process.env.NEXT_PUBLIC_WS_URL === "string" &&
    process.env.NEXT_PUBLIC_WS_URL.length > 0
      ? process.env.NEXT_PUBLIC_WS_URL
      : `ws://127.0.0.1:${process.env.NEXT_PUBLIC_WS_PORT || "43124"}`;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/status");
        if (!res.ok) {
          if (!cancelled) setStatusKnown(false);
          return;
        }
        const data = (await res.json()) as {
          integrations?: IntegrationModes;
          presets?: LeadPreset[];
        };
        if (cancelled) return;
        if (data.integrations) setIntegrations(data.integrations);
        if (data.presets?.length) setPresets(data.presets);
        setStatusKnown(true);
      } catch {
        if (!cancelled) setStatusKnown(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const resetStage = useCallback(() => {
    setPipelineError(null);
    setEvents([]);
    setBrief(null);
    setTranscript(null);
    setLiveState(null);
    setCloser(null);
    setAgents({
      scout: { status: "idle" },
      caller: { status: "idle" },
      closer: { status: "idle" },
    });
  }, []);

  const handleSelectPreset = useCallback((preset: LeadPreset) => {
    setSelectedPresetId(preset.id);
    setLead(preset.lead);
    setConsent(true);
    setConsentError(null);
  }, []);

  const handleReset = useCallback(() => {
    setLead(DEFAULT_PRESET.lead);
    setSelectedPresetId(DEFAULT_PRESET.id);
    setConsent(true);
    setConsentError(null);
    setRunning(false);
    resetStage();
  }, [resetStage]);

  const applyEvent = useCallback((event: PipelineEvent) => {
    setEvents((prev) => [...prev, event]);
    const agent = event.agent;

    if (event.status === "working") {
      setAgents((prev) => ({
        ...prev,
        [agent]: {
          status: "working",
          startedAt: prev[agent].startedAt ?? event.ts,
          elapsedMs: undefined,
          error: null,
        },
      }));

      const payload = event.payload as Record<string, unknown> | null;
      if (agent === "caller" && payload && payload.step === "turn") {
        const state = payload.state as CallerLiveState | undefined;
        if (state) setLiveState(state);
      }
      return;
    }

    if (event.status === "done") {
      setAgents((prev) => {
        const started = prev[agent].startedAt ?? event.ts;
        return {
          ...prev,
          [agent]: {
            status: "done",
            startedAt: undefined,
            elapsedMs: Math.max(0, event.ts - started),
            error: null,
          },
        };
      });
      if (agent === "scout") setBrief(event.payload as Brief);
      if (agent === "caller") {
        setTranscript(event.payload as Transcript);
        setLiveState(null);
      }
      if (agent === "closer") setCloser(event.payload as CloserOutput);
      return;
    }

    if (event.status === "error") {
      const message =
        typeof event.payload === "object" &&
        event.payload !== null &&
        "message" in event.payload
          ? String((event.payload as { message: unknown }).message)
          : "Agent failed";
      setAgents((prev) => {
        const started = prev[agent].startedAt;
        return {
          ...prev,
          [agent]: {
            status: "error",
            startedAt: undefined,
            elapsedMs: started ? Math.max(0, event.ts - started) : prev[agent].elapsedMs,
            error: message,
          },
        };
      });
      setPipelineError(message);
    }
  }, []);

  const runPipeline = useCallback(
    async (options?: { turnDelayMs?: number; leadOverride?: LeadInput }) => {
      const activeLead = options?.leadOverride ?? lead;
      // Fast demo forces consent on; other launches still require the checkbox.
      if (!consent && !options?.leadOverride) {
        setConsentError("Consent is required before starting the AI voice call.");
        return;
      }
      setConsentError(null);
      setRunning(true);
      resetStage();

      const turnDelayMs = options?.turnDelayMs ?? FAST_DEMO_DELAY_MS;

      try {
        const res = await fetch("/api/pipeline/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...activeLead, turnDelayMs }),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: res.statusText }));
          throw new Error(
            typeof err === "object" && err && "error" in err
              ? String((err as { error: unknown }).error)
              : "Pipeline request failed"
          );
        }

        if (!res.body) throw new Error("No event stream returned from pipeline");

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const chunks = buffer.split("\n\n");
          buffer = chunks.pop() ?? "";

          for (const chunk of chunks) {
            const lines = chunk.split("\n");
            let dataLine = "";
            for (const line of lines) {
              if (line.startsWith("data:")) {
                dataLine += line.slice(5).trim();
              }
            }
            if (!dataLine) continue;
            try {
              const event = JSON.parse(dataLine) as PipelineEvent;
              applyEvent(event);
            } catch {
              // ignore malformed SSE frames
            }
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setPipelineError(message);
      } finally {
        setRunning(false);
      }
    },
    [applyEvent, consent, lead, resetStage]
  );

  const runFastDemo = useCallback(async () => {
    const preset = presets[0] ?? DEFAULT_PRESET;
    setSelectedPresetId(preset.id);
    setLead(preset.lead);
    setConsent(true);
    setConsentError(null);
    await runPipeline({
      turnDelayMs: FAST_DEMO_DELAY_MS,
      leadOverride: preset.lead,
    });
  }, [presets, runPipeline]);

  const integrationPills = useMemo(
    () =>
      (
        [
          ["Grok", integrations.grok],
          ["Mazed", integrations.mazed],
          ["Apify", integrations.apify],
          ["Supabase", integrations.supabase],
          ["Telegram", integrations.telegram],
        ] as const
      ).map(([name, live]) => {
        const state = serviceState(live, statusKnown);
        return (
          <Badge
            key={name}
            variant="outline"
            className={cn(
              "gap-2 px-3 py-1.5 text-sm font-medium sm:text-base",
              modeClass(state)
            )}
          >
            <span
              aria-hidden
              className={cn("size-2.5 shrink-0 rounded-full", dotClass(state))}
            />
            {name} · {modeLabel(state)}
          </Badge>
        );
      }),
    [integrations, statusKnown]
  );

  const stageComplete =
    agents.scout.status === "done" &&
    agents.caller.status === "done" &&
    agents.closer.status === "done";

  const meetingStartsAt =
    liveState?.meeting?.starts_at ||
    transcript?.meeting?.starts_at ||
    null;
  const meetingBooked =
    liveState?.meeting?.booked ?? transcript?.meeting?.booked ?? false;

  return (
    <div className="mx-auto flex w-full max-w-[1680px] flex-1 flex-col gap-5 px-3 py-4 sm:px-5 lg:px-6">
      <header className="rounded-xl border border-border/70 bg-card/70 px-4 py-5 backdrop-blur-sm sm:px-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-amber-200/85">
              Live stage console
            </p>
            <h1 className="mt-1.5 text-3xl font-semibold tracking-tight text-foreground sm:text-4xl lg:text-[2.65rem]">
              LeadCaller — Vienna Renovation Studio
            </h1>
            <p className="mt-2 max-w-3xl text-base text-muted-foreground sm:text-lg">
              Form → Scout research → Lena voice qualification → Closer scoring
              & manager delivery.
            </p>
          </div>
          <div className="flex flex-col items-start gap-2.5 lg:items-end">
            <Badge
              variant="outline"
              className="gap-1.5 border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-sm text-sky-50 sm:text-base"
            >
              <Workflow className="size-4" />
              Pipeline · Form → Scout → Caller → Closer
            </Badge>
            {running ? (
              <Badge className="gap-1.5 bg-amber-500/25 px-3 py-1.5 text-sm text-amber-50 sm:text-base">
                <Activity className="size-4 pulse-dot" />
                Streaming live
              </Badge>
            ) : stageComplete ? (
              <Badge className="bg-emerald-500/25 px-3 py-1.5 text-sm text-emerald-50 sm:text-base">
                Run complete
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className="px-3 py-1.5 text-sm text-muted-foreground sm:text-base"
              >
                Ready — projector demo presets loaded
              </Badge>
            )}
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-2.5">{integrationPills}</div>

        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <Button
            size="lg"
            disabled={running}
            onClick={runFastDemo}
            className="h-12 gap-2 bg-amber-500 px-5 text-base font-semibold text-zinc-950 hover:bg-amber-400 sm:text-lg"
          >
            <Zap className="size-5" />
            Fast demo
          </Button>
          <Button
            size="lg"
            disabled={running || !consent}
            onClick={() => runPipeline({ turnDelayMs: FAST_DEMO_DELAY_MS })}
            className="h-12 gap-2 border border-emerald-400/35 bg-emerald-500/15 px-5 text-base text-emerald-50 hover:bg-emerald-500/25 sm:text-lg"
            variant="outline"
          >
            <Rocket className="size-5" />
            {running ? "Pipeline running…" : "Run pipeline"}
          </Button>
          <Button
            variant="outline"
            size="lg"
            disabled={running}
            onClick={handleReset}
            className="h-12 gap-2 px-5 text-base sm:text-lg"
          >
            <RotateCcw className="size-5" />
            Reset demo
          </Button>
          <p className="w-full text-sm text-muted-foreground sm:ml-1 sm:w-auto">
            Fast path uses {FAST_DEMO_DELAY_MS}ms turn delay (capped ≤2s server-side).
          </p>
        </div>
      </header>

      <LeadIntakeForm
        lead={lead}
        presets={presets}
        selectedPresetId={selectedPresetId}
        consent={consent}
        consentError={consentError}
        running={running}
        wsEndpoint={wsEndpoint}
        onChange={(next) => {
          setLead(next);
          setSelectedPresetId(null);
        }}
        onConsentChange={(value) => {
          setConsent(value);
          if (value) setConsentError(null);
        }}
        onSelectPreset={handleSelectPreset}
        onRun={() => runPipeline({ turnDelayMs: FAST_DEMO_DELAY_MS })}
        onReset={handleReset}
      />

      {pipelineError ? (
        <div className="flex flex-col gap-3 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2 text-base text-red-50 sm:text-lg">
            <CircleAlert className="mt-0.5 size-5 shrink-0" />
            <div>
              <p className="font-semibold">Pipeline error</p>
              <p className="text-red-100/90">{pipelineError}</p>
            </div>
          </div>
          <Button
            variant="outline"
            className="h-11 gap-2 border-red-400/40 text-base text-red-50"
            onClick={() => runPipeline({ turnDelayMs: FAST_DEMO_DELAY_MS })}
            disabled={running || !consent}
          >
            <RefreshCw className="size-4" />
            Retry
          </Button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <AgentColumn
          agent="scout"
          status={agents.scout.status}
          startedAt={agents.scout.startedAt}
          elapsedMs={agents.scout.elapsedMs}
          brief={brief}
          error={agents.scout.error}
        />
        <AgentColumn
          agent="caller"
          status={agents.caller.status}
          startedAt={agents.caller.startedAt}
          elapsedMs={agents.caller.elapsedMs}
          transcript={transcript}
          liveState={liveState}
          openingHook={brief?.opening_hook}
          error={agents.caller.error}
        />
        <AgentColumn
          agent="closer"
          status={agents.closer.status}
          startedAt={agents.closer.startedAt}
          elapsedMs={agents.closer.elapsedMs}
          closer={closer}
          meetingStartsAt={meetingStartsAt}
          meetingBooked={meetingBooked}
          error={agents.closer.error}
        />
      </div>

      <section className="rounded-xl border border-border/70 bg-card/70 backdrop-blur-sm">
        <button
          type="button"
          className="flex w-full items-center justify-between px-4 py-4 text-left sm:px-5"
          onClick={() => setEventsOpen((v) => !v)}
        >
          <div>
            <h2 className="text-lg font-semibold sm:text-xl">Live Event Stream</h2>
            <p className="text-sm text-muted-foreground sm:text-base">
              Orchestrator handoffs · brief.json → transcript.json → result.json
            </p>
          </div>
          {eventsOpen ? (
            <ChevronDown className="size-5 text-muted-foreground" />
          ) : (
            <ChevronUp className="size-5 text-muted-foreground" />
          )}
        </button>
        {eventsOpen ? (
          <div className="border-t border-border/60 px-3 pb-4 pt-2 sm:px-4">
            {events.length === 0 ? (
              <p className="px-1 py-8 text-center text-base text-muted-foreground">
                No events yet. Launch Fast demo to watch Scout → Caller → Closer
                handoffs in real time.
              </p>
            ) : (
              <ScrollArea className="h-48">
                <ul className="space-y-2 pr-2">
                  {events.map((event, index) => (
                    <li
                      key={`${event.run_id}-${event.agent}-${event.ts}-${index}`}
                      className="stream-line flex flex-wrap items-center gap-2 rounded-md border border-border/50 bg-black/20 px-3 py-2.5 font-mono text-sm sm:text-base"
                    >
                      <span className="tabular text-muted-foreground">
                        {new Date(event.ts).toLocaleTimeString()}
                      </span>
                      <Badge variant="outline" className="capitalize text-sm">
                        {event.agent}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={cn(
                          "capitalize text-sm",
                          event.status === "working" &&
                            "border-amber-500/40 text-amber-100",
                          event.status === "done" &&
                            "border-emerald-500/40 text-emerald-100",
                          event.status === "error" &&
                            "border-red-500/40 text-red-100"
                        )}
                      >
                        {event.status}
                      </Badge>
                      <span className="text-muted-foreground">
                        {typeof event.payload === "object" &&
                        event.payload !== null &&
                        "step" in event.payload
                          ? `step=${String((event.payload as { step: unknown }).step)}`
                          : event.status === "done"
                            ? "artifact ready"
                            : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            )}
          </div>
        ) : null}
      </section>
    </div>
  );
}
