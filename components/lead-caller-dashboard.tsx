"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  RefreshCw,
  Workflow,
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

type AgentRuntime = {
  status: AgentStatus;
  startedAt?: number;
  error?: string | null;
};

const EMPTY_LEAD: LeadInput = {
  name: "",
  company: "",
  email: "",
  phone: "",
  website: "",
  message: "",
  language: "de",
};

const DEFAULT_PRESET = LEAD_PRESETS[0];

function modeLabel(live: boolean): string {
  return live ? "Live API" : "Sample/Demo Fallback";
}

function modeClass(live: boolean): string {
  return live
    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-100"
    : "border-amber-500/35 bg-amber-500/10 text-amber-100";
}

export function LeadCallerDashboard() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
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
        if (!res.ok) return;
        const data = (await res.json()) as {
          integrations?: IntegrationModes;
          presets?: LeadPreset[];
        };
        if (cancelled) return;
        if (data.integrations) setIntegrations(data.integrations);
        if (data.presets?.length) setPresets(data.presets);
      } catch {
        // Status endpoint optional for first paint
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
      setAgents((prev) => ({
        ...prev,
        [agent]: { status: "done", startedAt: undefined, error: null },
      }));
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
      setAgents((prev) => ({
        ...prev,
        [agent]: { status: "error", startedAt: undefined, error: message },
      }));
      setPipelineError(message);
    }
  }, []);

  const runPipeline = useCallback(async () => {
    if (!consent) {
      setConsentError("Consent is required before starting the AI voice call.");
      return;
    }
    setConsentError(null);
    setRunning(true);
    resetStage();

    try {
      const res = await fetch("/api/pipeline/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(lead),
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
  }, [applyEvent, consent, lead, resetStage]);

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
      ).map(([name, live]) => (
        <Badge
          key={name}
          variant="outline"
          className={cn("text-xs sm:text-sm", modeClass(live))}
        >
          {name} · {modeLabel(live)}
        </Badge>
      )),
    [integrations]
  );

  const stageComplete =
    agents.scout.status === "done" &&
    agents.caller.status === "done" &&
    agents.closer.status === "done";

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-4 px-3 py-4 sm:px-5 lg:px-6">
      <header className="rounded-xl border border-border/70 bg-card/70 px-4 py-4 backdrop-blur-sm sm:px-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-amber-200/80">
              Live stage console
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              LeadCaller — Vienna Renovation Studio
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground sm:text-base">
              Form → Scout research → Lena voice qualification → Closer scoring
              & manager delivery.
            </p>
          </div>
          <div className="flex flex-col items-start gap-2 lg:items-end">
            <Badge
              variant="outline"
              className="gap-1.5 border-sky-500/35 bg-sky-500/10 text-sm text-sky-100"
            >
              <Workflow className="size-3.5" />
              Pipeline Flow · Form → Scout → Caller → Closer
            </Badge>
            {running ? (
              <Badge className="gap-1.5 bg-amber-500/20 text-amber-100">
                <Activity className="size-3.5 pulse-dot" />
                Streaming live
              </Badge>
            ) : stageComplete ? (
              <Badge className="bg-emerald-500/20 text-emerald-100">
                Run complete
              </Badge>
            ) : (
              <Badge variant="outline" className="text-muted-foreground">
                Ready — 1-click presets loaded
              </Badge>
            )}
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">{integrationPills}</div>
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
        onRun={runPipeline}
        onReset={handleReset}
      />

      {pipelineError ? (
        <div className="flex flex-col gap-3 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2 text-sm text-red-100 sm:text-base">
            <CircleAlert className="mt-0.5 size-4 shrink-0" />
            <div>
              <p className="font-semibold">Pipeline error</p>
              <p className="text-red-100/90">{pipelineError}</p>
            </div>
          </div>
          <Button
            variant="outline"
            className="gap-2 border-red-400/40 text-red-50"
            onClick={runPipeline}
            disabled={running || !consent}
          >
            <RefreshCw className="size-4" />
            Retry
          </Button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <AgentColumn
          agent="scout"
          status={agents.scout.status}
          startedAt={agents.scout.startedAt}
          brief={brief}
          error={agents.scout.error}
        />
        <AgentColumn
          agent="caller"
          status={agents.caller.status}
          startedAt={agents.caller.startedAt}
          transcript={transcript}
          liveState={liveState}
          openingHook={brief?.opening_hook}
          error={agents.caller.error}
        />
        <AgentColumn
          agent="closer"
          status={agents.closer.status}
          startedAt={agents.closer.startedAt}
          closer={closer}
          error={agents.closer.error}
        />
      </div>

      <section className="rounded-xl border border-border/70 bg-card/70 backdrop-blur-sm">
        <button
          type="button"
          className="flex w-full items-center justify-between px-4 py-3 text-left"
          onClick={() => setEventsOpen((v) => !v)}
        >
          <div>
            <h2 className="text-base font-semibold">Live Event Stream</h2>
            <p className="text-sm text-muted-foreground">
              Orchestrator handoffs · brief.json → transcript.json → result.json
            </p>
          </div>
          {eventsOpen ? (
            <ChevronDown className="size-4 text-muted-foreground" />
          ) : (
            <ChevronUp className="size-4 text-muted-foreground" />
          )}
        </button>
        {eventsOpen ? (
          <div className="border-t border-border/60 px-3 pb-3 pt-2">
            {events.length === 0 ? (
              <p className="px-1 py-6 text-center text-sm text-muted-foreground">
                No events yet. Launch a pipeline to watch Scout → Caller → Closer
                handoffs in real time.
              </p>
            ) : (
              <ScrollArea className="h-44">
                <ul className="space-y-1.5 pr-2">
                  {events.map((event, index) => (
                    <li
                      key={`${event.run_id}-${event.agent}-${event.ts}-${index}`}
                      className="stream-line flex flex-wrap items-center gap-2 rounded-md border border-border/50 bg-black/20 px-3 py-2 font-mono text-xs sm:text-sm"
                    >
                      <span className="tabular text-muted-foreground">
                        {new Date(event.ts).toLocaleTimeString()}
                      </span>
                      <Badge variant="outline" className="capitalize">
                        {event.agent}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={cn(
                          "capitalize",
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
