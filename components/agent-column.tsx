"use client";

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Loader2,
  Mic,
  Radio,
  Sparkles,
  AlertTriangle,
  ArrowRight,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  AgentName,
  AgentStatus,
  Brief,
  CallerLiveState,
  CloserOutput,
  Transcript,
  TranscriptTurn,
} from "@/lib/contracts";
import { cn } from "@/lib/utils";

export interface AgentColumnProps {
  agent: AgentName;
  status: AgentStatus;
  startedAt?: number;
  elapsedMs?: number;
  brief?: Brief | null;
  transcript?: Transcript | null;
  liveState?: CallerLiveState | null;
  closer?: CloserOutput | null;
  error?: string | null;
  openingHook?: string | null;
  meetingStartsAt?: string | null;
  meetingBooked?: boolean;
}

const META: Record<
  AgentName,
  {
    title: string;
    subtitle: string;
    accent: string;
    glow: string;
    border: string;
  }
> = {
  scout: {
    title: "Scout",
    subtitle: "Pre-call Research · ~20s",
    accent: "text-[color:var(--scout)]",
    glow: "agent-glow-scout",
    border: "border-[color:var(--scout)]/50",
  },
  caller: {
    title: "Caller — Lena",
    subtitle: "Live Voice Call",
    accent: "text-[color:var(--caller)]",
    glow: "agent-glow-caller",
    border: "border-[color:var(--caller)]/50",
  },
  closer: {
    title: "Closer",
    subtitle: "Post-call Analyst · ~10s",
    accent: "text-[color:var(--closer)]",
    glow: "agent-glow-closer",
    border: "border-[color:var(--closer)]/50",
  },
};

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function StatusBadge({ status }: { status: AgentStatus }) {
  if (status === "working") {
    return (
      <Badge
        variant="outline"
        className="gap-1.5 border-amber-400/45 bg-amber-500/15 px-2.5 py-1 text-sm text-amber-50 sm:text-base"
      >
        <span className="pulse-dot size-2 rounded-full bg-amber-300" />
        Working
      </Badge>
    );
  }
  if (status === "done") {
    return (
      <Badge
        variant="outline"
        className="gap-1.5 border-emerald-400/45 bg-emerald-500/15 px-2.5 py-1 text-sm text-emerald-50 sm:text-base"
      >
        <CheckCircle2 className="size-4" />
        Done
      </Badge>
    );
  }
  if (status === "error") {
    return (
      <Badge
        variant="outline"
        className="gap-1.5 border-red-400/45 bg-red-500/15 px-2.5 py-1 text-sm text-red-50 sm:text-base"
      >
        <AlertTriangle className="size-4" />
        Error
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="px-2.5 py-1 text-sm text-muted-foreground sm:text-base"
    >
      Idle
    </Badge>
  );
}

function JsonPane({ data }: { data: unknown }) {
  return (
    <pre className="overflow-x-auto rounded-lg border border-border/50 bg-black/30 p-3 font-mono text-xs leading-relaxed text-zinc-300 sm:text-sm">
      {JSON.stringify(data, null, 2)}
    </pre>
  );
}

function EmptyState({ label }: { label: string }) {
  return (
    <div className="flex h-48 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border/60 bg-black/20 px-4 text-center">
      <Sparkles className="size-6 text-muted-foreground" />
      <p className="text-base text-muted-foreground">{label}</p>
    </div>
  );
}

function QualificationPill({
  label,
  value,
}: {
  label: string;
  value?: string;
}) {
  const filled = Boolean(value && value.trim());
  return (
    <div
      className={cn(
        "rounded-md border px-3 py-3 text-base",
        filled
          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-50"
          : "border-border/60 bg-muted/20 text-muted-foreground"
      )}
    >
      <div className="text-xs font-semibold uppercase tracking-wide opacity-80 sm:text-sm">
        {label}
      </div>
      <div className="mt-1.5 line-clamp-3 text-base leading-snug sm:text-[1.05rem]">
        {filled ? value : "—"}
      </div>
    </div>
  );
}

function isOpeningHookTurn(
  turn: TranscriptTurn,
  index: number,
  openingHook?: string | null,
  hookUsed?: boolean
): boolean {
  if (turn.role !== "agent") return false;
  if (index > 2) return false;
  const hook = (openingHook || "").trim().toLowerCase();
  if (!hook) return Boolean(hookUsed && index === 0);

  const text = turn.text.toLowerCase();
  const slice = hook.slice(0, Math.min(28, hook.length));
  if (slice && text.includes(slice)) return true;

  // Fallback: significant word overlap with the Scout hook.
  const words = hook
    .split(/\W+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 5)
    .slice(0, 4);
  if (words.length === 0) return Boolean(hookUsed && index <= 1);
  const hits = words.filter((w) => text.includes(w)).length;
  return hits >= Math.min(2, words.length) || Boolean(hookUsed && index <= 1 && hits >= 1);
}

function TranscriptBubbles({
  turns,
  openingHook,
  hookUsed,
}: {
  turns: TranscriptTurn[];
  openingHook?: string | null;
  hookUsed?: boolean;
}) {
  return (
    <div className="space-y-3.5">
      {turns.map((turn, index) => {
        const isAgent = turn.role === "agent";
        const isHook = isOpeningHookTurn(turn, index, openingHook, hookUsed);
        return (
          <div
            key={`${turn.ts}-${index}`}
            className={cn(
              "fade-rise max-w-[96%] rounded-2xl px-4 py-3 text-base leading-relaxed sm:text-[1.05rem]",
              isAgent
                ? "mr-auto border border-emerald-500/30 bg-emerald-500/10 text-emerald-50"
                : "ml-auto border border-zinc-500/30 bg-zinc-500/10 text-zinc-100",
              isHook && "hook-handoff-highlight"
            )}
          >
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wide opacity-80 sm:text-sm">
              <span>{isAgent ? "Lena" : "Lead"}</span>
              {isHook ? (
                <Badge className="h-6 gap-1 border-amber-400/50 bg-amber-500/25 text-[11px] text-amber-50 sm:text-xs">
                  <ArrowRight className="size-3" />
                  Scout → Caller · opening_hook
                </Badge>
              ) : null}
            </div>
            {turn.text}
          </div>
        );
      })}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="gap-1 text-sm"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
    >
      <Copy className="size-3.5" />
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}

function ScoutBody({ brief, status }: { brief?: Brief | null; status: AgentStatus }) {
  if (!brief) {
    return (
      <EmptyState
        label={
          status === "working"
            ? "Scout is researching the company…"
            : "Waiting for a pipeline run — Scout will produce brief.json"
        }
      />
    );
  }

  return (
    <div className="space-y-5 fade-rise">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:text-sm">
          Company summary
        </p>
        <p className="mt-2 text-base leading-relaxed text-foreground/95 sm:text-lg">
          {brief.company_summary}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:text-sm">
            Stated request
          </p>
          <p className="mt-2 text-base leading-relaxed sm:text-lg">{brief.stated_request}</p>
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:text-sm">
            Need hypothesis
          </p>
          <p className="mt-2 text-base leading-relaxed sm:text-lg">{brief.need_hypothesis}</p>
        </div>
      </div>
      <Card className="border-amber-500/40 bg-amber-500/10 ring-0">
        <CardHeader className="pb-2">
          <CardTitle className="text-lg text-amber-50 sm:text-xl">Opening Hook</CardTitle>
          <CardDescription className="text-sm text-amber-100/75 sm:text-base">
            Hand-off to Lena — highlighted in the first voice turns
          </CardDescription>
        </CardHeader>
        <CardContent className="text-base leading-relaxed text-amber-50 sm:text-lg">
          {brief.opening_hook}
        </CardContent>
      </Card>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="border-border/70 text-sm sm:text-base">
          Lang · {brief.language}
        </Badge>
        {brief.likely_objections.map((obj) => (
          <Badge key={obj} variant="secondary" className="bg-muted/50 text-sm sm:text-base">
            Objection · {obj}
          </Badge>
        ))}
      </div>
    </div>
  );
}

function CallerBody({
  transcript,
  liveState,
  status,
  openingHook,
}: {
  transcript?: Transcript | null;
  liveState?: CallerLiveState | null;
  status: AgentStatus;
  openingHook?: string | null;
}) {
  const turns = liveState?.turns?.length
    ? liveState.turns
    : transcript?.turns || [];
  const collected = liveState?.collected || transcript?.collected;
  const objections = liveState?.objections || transcript?.objections || [];
  const meeting = liveState?.meeting || transcript?.meeting;
  const hookUsed = liveState?.hookUsed;

  if (!turns.length) {
    return (
      <EmptyState
        label={
          status === "working"
            ? "Dialing… waiting for the first voice turn"
            : "Waiting for Caller — live transcript bubbles appear here"
        }
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Badge
          variant="outline"
          className="border-emerald-500/40 bg-emerald-500/10 text-sm text-emerald-50 sm:text-base"
        >
          Single-Agent Voice Turn (Zero Mid-Call Chaining)
        </Badge>
        {status === "working" ? (
          <Badge
            variant="outline"
            className="gap-1.5 border-emerald-400/45 text-sm text-emerald-50 sm:text-base"
          >
            <Radio className="size-4 pulse-dot" />
            Live Call
          </Badge>
        ) : null}
        {liveState?.mode ? (
          <Badge variant="outline" className="font-mono text-xs sm:text-sm">
            mode · {liveState.mode}
          </Badge>
        ) : null}
        {openingHook ? (
          <Badge
            variant="outline"
            className="gap-1 border-amber-400/40 bg-amber-500/10 text-sm text-amber-50 sm:text-base"
          >
            <ArrowRight className="size-3.5" />
            Watching for opening_hook
          </Badge>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <QualificationPill label="Need" value={collected?.need} />
        <QualificationPill label="Budget" value={collected?.budget} />
        <QualificationPill label="Timeline" value={collected?.timeline} />
        <QualificationPill label="Decision Maker" value={collected?.decision_maker} />
      </div>

      {objections.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {objections.map((obj) => (
            <Badge
              key={`${obj.type}-${obj.handled}`}
              variant="outline"
              className={cn(
                "text-sm sm:text-base",
                obj.handled
                  ? "border-emerald-500/35 text-emerald-100"
                  : "border-amber-500/35 text-amber-100"
              )}
            >
              {obj.handled ? "Handled" : "Open"} · {obj.type}
            </Badge>
          ))}
        </div>
      ) : null}

      {meeting?.booked ? (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3.5 text-base font-medium text-emerald-50 sm:text-lg">
          Meeting booked{meeting.starts_at ? ` · ${meeting.starts_at}` : ""}
        </div>
      ) : null}

      <ScrollArea className="h-72 rounded-lg border border-border/50 bg-black/20 p-3 sm:h-80">
        <TranscriptBubbles
          turns={turns}
          openingHook={openingHook}
          hookUsed={hookUsed}
        />
      </ScrollArea>
    </div>
  );
}

function CloserBody({
  closer,
  status,
  meetingStartsAt,
  meetingBooked,
}: {
  closer?: CloserOutput | null;
  status: AgentStatus;
  meetingStartsAt?: string | null;
  meetingBooked?: boolean;
}) {
  if (!closer) {
    return (
      <EmptyState
        label={
          status === "working"
            ? "Closer is scoring the call and drafting follow-ups…"
            : "Waiting for Closer — score, email, and Telegram card land here"
        }
      />
    );
  }

  const { result, delivery, mode } = closer;
  const scorePct = (result.score / 10) * 100;
  const telegramLive = delivery.telegram.mode === "live";
  const telegramSent = delivery.telegram.sent;

  return (
    <div className="space-y-5 fade-rise">
      <Card className="border-sky-500/40 bg-sky-500/10 ring-0">
        <CardHeader className="pb-2">
          <div className="flex items-start justify-between gap-3">
            <div>
              <CardTitle className="text-lg text-sky-50 sm:text-xl">Lead Score</CardTitle>
              <CardDescription className="text-sm text-sky-100/75 sm:text-base">
                Rubric · mode {mode}
              </CardDescription>
            </div>
            <div className="tabular text-6xl font-semibold tracking-tight text-sky-50 sm:text-7xl">
              {result.score}
              <span className="text-2xl text-sky-200/70 sm:text-3xl"> / 10</span>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="h-3.5 overflow-hidden rounded-full bg-black/35">
            <div
              className="h-full rounded-full bg-sky-400 transition-all duration-500"
              style={{ width: `${scorePct}%` }}
            />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-sky-100/70 sm:text-sm">
              Score reason
            </p>
            <p className="mt-1.5 text-base leading-relaxed text-sky-50 sm:text-lg">
              {result.score_reason}
            </p>
          </div>
        </CardContent>
      </Card>

      {(meetingBooked || meetingStartsAt) && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-100/80 sm:text-sm">
            Meeting time
          </p>
          <p className="mt-1.5 text-2xl font-semibold tracking-tight text-emerald-50 sm:text-3xl">
            {meetingStartsAt || "Booked — time TBD"}
          </p>
          {meetingBooked ? (
            <p className="mt-1 text-sm text-emerald-100/80 sm:text-base">Consultation booked</p>
          ) : null}
        </div>
      )}

      <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-3.5">
        <p className="text-xs font-semibold uppercase tracking-wide text-amber-100/80 sm:text-sm">
          Next Step
        </p>
        <p className="mt-1.5 text-base leading-relaxed text-amber-50 sm:text-lg">
          {result.next_step}
        </p>
      </div>

      <div className="flex flex-wrap gap-2.5">
        {telegramSent ? (
          <Badge className="gap-1.5 bg-emerald-500/25 px-3 py-1.5 text-base text-emerald-50 sm:text-lg">
            <CheckCircle2 className="size-4" />
            Telegram sent ✅
          </Badge>
        ) : (
          <Badge
            variant="outline"
            className="border-amber-400/45 bg-amber-500/15 px-3 py-1.5 text-base text-amber-50 sm:text-lg"
          >
            Telegram · Mock
          </Badge>
        )}
        <Badge
          variant="outline"
          className={cn(
            "px-3 py-1.5 text-sm sm:text-base",
            telegramLive
              ? "border-emerald-500/40 text-emerald-100"
              : "border-zinc-500/40 text-zinc-300"
          )}
        >
          Delivery · {telegramLive ? "Live" : "Preview/Mock"}
        </Badge>
        <Badge
          variant="outline"
          className={cn(
            "px-3 py-1.5 text-sm sm:text-base",
            delivery.supabase.mode === "live"
              ? "border-emerald-500/40 text-emerald-100"
              : "border-zinc-500/40 text-zinc-300"
          )}
        >
          CRM · {delivery.supabase.mode === "live" ? "Live" : "Preview/Mock"}
        </Badge>
        <Badge
          variant="outline"
          className="border-zinc-500/40 px-3 py-1.5 text-sm text-zinc-300 sm:text-base"
        >
          Email · Preview
        </Badge>
      </div>

      <Card size="sm" className="ring-1 ring-border/40">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-base sm:text-lg">Follow-up Email</CardTitle>
            <CopyButton
              text={`${result.followup_email.subject}\n\n${result.followup_email.body}`}
            />
          </div>
          <CardDescription className="text-sm font-medium text-foreground/85 sm:text-base">
            {result.followup_email.subject}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground sm:text-base">
            {result.followup_email.body}
          </p>
        </CardContent>
      </Card>

      <div className="rounded-xl border border-border/60 bg-[#0b1220] p-4">
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-sky-200/75 sm:text-sm">
          Telegram Manager Card
        </p>
        <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-zinc-100 sm:text-base">
          {result.telegram_card}
        </pre>
      </div>
    </div>
  );
}

export function AgentColumn({
  agent,
  status,
  startedAt,
  elapsedMs,
  brief,
  transcript,
  liveState,
  closer,
  error,
  openingHook,
  meetingStartsAt,
  meetingBooked,
}: AgentColumnProps) {
  const meta = META[agent];
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (status !== "working" || !startedAt) {
      setNow(0);
      return;
    }
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [status, startedAt]);

  const liveElapsed =
    status === "working" && startedAt && now > 0 ? now - startedAt : null;
  const displayElapsedMs = liveElapsed ?? elapsedMs ?? null;
  const elapsedLabel =
    displayElapsedMs != null ? formatElapsed(displayElapsedMs) : null;

  const jsonData =
    agent === "scout"
      ? brief
      : agent === "caller"
        ? transcript || liveState
        : closer?.result;

  return (
    <section
      className={cn(
        "flex min-h-[32rem] flex-col rounded-xl border bg-card/65 backdrop-blur-sm transition-shadow duration-300",
        status === "working" ? cn(meta.border, meta.glow, "agent-glow-active") : "border-border/70",
        status === "done" && "border-border/80"
      )}
    >
      <header className="flex items-start justify-between gap-3 border-b border-border/60 px-4 py-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h3
              className={cn(
                "text-xl font-semibold tracking-tight sm:text-2xl",
                meta.accent
              )}
            >
              {meta.title}
            </h3>
            {status === "working" ? (
              <Loader2 className={cn("size-5 animate-spin", meta.accent)} />
            ) : null}
            {agent === "caller" ? (
              <Mic className="size-5 text-emerald-300/85" />
            ) : null}
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground sm:text-base">
            {meta.subtitle}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <StatusBadge status={status} />
          {elapsedLabel ? (
            <span
              className={cn(
                "tabular font-mono text-lg font-semibold tracking-tight sm:text-xl",
                status === "working" ? meta.accent : "text-muted-foreground"
              )}
              aria-label={`${meta.title} elapsed ${elapsedLabel}`}
            >
              {elapsedLabel}
            </span>
          ) : (
            <span className="tabular font-mono text-lg text-muted-foreground/40 sm:text-xl">
              0:00
            </span>
          )}
        </div>
      </header>

      <div className="flex-1 px-3 py-3 sm:px-4">
        {error ? (
          <div className="mb-3 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2.5 text-base text-red-100">
            {error}
          </div>
        ) : null}

        <Tabs defaultValue="view">
          <TabsList className="mb-3">
            <TabsTrigger value="view" className="text-sm sm:text-base">
              Structured
            </TabsTrigger>
            <TabsTrigger value="json" className="text-sm sm:text-base">
              JSON
            </TabsTrigger>
          </TabsList>
          <TabsContent value="view">
            {agent === "scout" ? <ScoutBody brief={brief} status={status} /> : null}
            {agent === "caller" ? (
              <CallerBody
                transcript={transcript}
                liveState={liveState}
                status={status}
                openingHook={openingHook}
              />
            ) : null}
            {agent === "closer" ? (
              <CloserBody
                closer={closer}
                status={status}
                meetingStartsAt={meetingStartsAt}
                meetingBooked={meetingBooked}
              />
            ) : null}
          </TabsContent>
          <TabsContent value="json">
            {jsonData ? (
              <ScrollArea className="h-[24rem]">
                <JsonPane data={jsonData} />
              </ScrollArea>
            ) : (
              <EmptyState label="No JSON yet" />
            )}
          </TabsContent>
        </Tabs>
      </div>

      <Separator />
      <footer className="px-4 py-3 text-sm text-muted-foreground">
        {agent === "scout" && "Hand-off artifact: brief.json"}
        {agent === "caller" && "Hand-off artifact: transcript.json"}
        {agent === "closer" && "Hand-off artifact: result.json"}
      </footer>
    </section>
  );
}
