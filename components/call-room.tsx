"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Room,
  RoomEvent,
  Track,
  type TranscriptionSegment,
} from "livekit-client";
import { Mic, MicOff, PhoneOff, Radio } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { Brief, Transcript, TranscriptTurn } from "@/lib/contracts";
import { getPresetById } from "@/lib/presets";
import { cn } from "@/lib/utils";

type CallPhase = "idle" | "connecting" | "live" | "ended" | "error";
type CallMode = "livekit" | "demo";

function CallRoomInner() {
  const params = useSearchParams();
  const presetId = params.get("preset") || "cafe-lindengasse";
  const forceDemo = params.get("demo") === "1";
  const leadId = params.get("lead_id");

  const preset = getPresetById(presetId);
  const [phase, setPhase] = useState<CallPhase>("idle");
  const [micOn, setMicOn] = useState(true);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<CallMode>(forceDemo ? "demo" : "livekit");
  const [livekitReady, setLivekitReady] = useState(false);
  const roomRef = useRef<Room | null>(null);
  const audioRef = useRef<HTMLDivElement | null>(null);

  const title = useMemo(() => {
    if (preset) return `${preset.lead.name} · ${preset.lead.company}`;
    return "LeadCaller call room";
  }, [preset]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/livekit-token")
      .then((r) => r.json())
      .then((data: { configured?: boolean }) => {
        if (!cancelled) setLivekitReady(Boolean(data.configured));
      })
      .catch(() => {
        if (!cancelled) setLivekitReady(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      const room = roomRef.current;
      if (room) {
        void room.disconnect();
        roomRef.current = null;
      }
    };
  }, []);

  const appendTurn = useCallback((role: "agent" | "lead", text: string) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    setTurns((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.role === role && last.text === cleaned) return prev;
      return [...prev, { role, text: cleaned, ts: prev.length }];
    });
  }, []);

  const startDemoCall = useCallback(async () => {
    setMode("demo");
    setPhase("connecting");
    setError(null);
    setTurns([]);
    setTranscript(null);

    try {
      const lead = preset?.lead;
      if (!lead) throw new Error("Unknown preset. Open /call?preset=cafe-lindengasse");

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
      for (let i = 0; i < full.turns.length; i += 1) {
        await new Promise((r) => setTimeout(r, 450));
        setTurns(full.turns.slice(0, i + 1));
      }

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

  const startLiveKitCall = useCallback(async () => {
    setMode("livekit");
    setPhase("connecting");
    setError(null);
    setTurns([]);
    setTranscript(null);

    try {
      const lead = preset?.lead;
      if (!lead) throw new Error("Unknown preset");

      // Scout first so Lena receives opening_hook in room metadata.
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

      const tokenRes = await fetch("/api/livekit-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brief: scoutJson.output,
          lead_id: lead.lead_id || leadId || scoutJson.output.lead_id,
          name: lead.name,
        }),
      });
      const tokenJson = (await tokenRes.json()) as {
        error?: string;
        serverUrl?: string;
        token?: string;
        roomName?: string;
      };
      if (!tokenRes.ok || !tokenJson.serverUrl || !tokenJson.token) {
        throw new Error(tokenJson.error || "Could not mint LiveKit token");
      }

      if (roomRef.current) {
        await roomRef.current.disconnect();
        roomRef.current = null;
      }

      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
      });
      roomRef.current = room;

      room.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Audio && audioRef.current) {
          const el = track.attach();
          el.autoplay = true;
          el.setAttribute("playsinline", "true");
          audioRef.current.appendChild(el);
        }
      });

      room.on(RoomEvent.TrackUnsubscribed, (track) => {
        track.detach().forEach((el) => el.remove());
      });

      room.on(RoomEvent.TranscriptionReceived, (segments: TranscriptionSegment[], participant) => {
        const text = segments.map((s) => s.text).join(" ").trim();
        if (!text) return;
        const isLocal = participant?.identity === room.localParticipant.identity;
        appendTurn(isLocal ? "lead" : "agent", text);
      });

      room.on(RoomEvent.Disconnected, () => {
        setPhase((p) => (p === "live" ? "ended" : p));
      });

      await room.connect(tokenJson.serverUrl, tokenJson.token);
      await room.localParticipant.setMicrophoneEnabled(true);
      setMicOn(true);
      setPhase("live");
    } catch (err) {
      setPhase("error");
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [appendTurn, leadId, preset]);

  const toggleMic = useCallback(async () => {
    const room = roomRef.current;
    if (!room || mode !== "livekit") {
      setMicOn((v) => !v);
      return;
    }
    const next = !micOn;
    await room.localParticipant.setMicrophoneEnabled(next);
    setMicOn(next);
  }, [micOn, mode]);

  const endCall = useCallback(async () => {
    const room = roomRef.current;
    if (room) {
      await room.disconnect();
      roomRef.current = null;
    }
    setPhase("ended");

    if (mode === "livekit" && brief && turns.length > 0) {
      const payload: Transcript = {
        lead_id: brief.lead_id,
        call_id: `livekit-${Date.now()}`,
        turns,
        collected: {
          need: "",
          budget: "",
          timeline: "",
          decision_maker: "",
        },
        objections: [],
        meeting: { starts_at: "", booked: false },
        outcome: "callback",
      };
      setTranscript(payload);
      void fetch("/api/agents/closer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcript: payload, brief }),
      });
    }
  }, [brief, mode, turns]);

  const canLive = livekitReady && !forceDemo;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-amber-200/90">
            Call room · Mazed Percept-1
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="text-sm text-muted-foreground">
            Live path: browser mic → LiveKit room → Lena (Percept-1). Beta is English-only.
            Demo toggle stays available if LiveKit keys are missing.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge
            variant="outline"
            className={
              livekitReady
                ? "border-emerald-400/40 text-emerald-100"
                : "border-amber-400/40 text-amber-100"
            }
          >
            LiveKit · {livekitReady ? "ready" : "keys needed"}
          </Badge>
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
          <div className="mb-3 flex items-center justify-between gap-3">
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
                  {canLive
                    ? "Click Start live call, allow the microphone, and speak with Lena."
                    : "LiveKit keys not set — use Demo call, or add LIVEKIT_* in App Secrets."}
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

          <div ref={audioRef} className="sr-only" aria-hidden />

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              size="lg"
              onClick={canLive ? startLiveKitCall : startDemoCall}
              disabled={phase === "connecting" || phase === "live"}
            >
              {phase === "connecting"
                ? "Connecting…"
                : phase === "live"
                  ? "Call in progress"
                  : canLive
                    ? "Start live call"
                    : "Start demo call"}
            </Button>
            {canLive ? (
              <Button
                variant="outline"
                size="lg"
                type="button"
                onClick={startDemoCall}
                disabled={phase === "connecting" || phase === "live"}
              >
                Demo fallback
              </Button>
            ) : null}
            <Button variant="outline" size="lg" onClick={toggleMic} type="button">
              {micOn ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
              {micOn ? "Mic on" : "Mic muted"}
            </Button>
            <Button
              variant="destructive"
              size="lg"
              type="button"
              disabled={phase !== "live"}
              onClick={endCall}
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
                <div
                  key={label}
                  className="flex justify-between gap-3 border-b border-border/40 py-2"
                >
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
            Legal: AI disclosure is mandatory in turn 1. Opt-in only. Percept-1 beta
            speaks English; German demo mode remains as fallback for stage backup.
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
