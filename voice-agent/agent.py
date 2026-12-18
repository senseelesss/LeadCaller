"""
LeadCaller Python Voice Agent — LiveKit Agents + Mazed Percept-1.

Single-agent voice design: during a live call ONLY Lena speaks (zero mid-call
chaining to Scout or Closer). Receives Scout's brief.json via room metadata,
discloses AI identity in turn 1, qualifies the lead using 5 lightweight
@function_tool calls, and hands transcript.json to Closer / Telegram on end_call.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

import httpx
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger("leadcaller.voice_agent")

try:
    from livekit.agents import (
        Agent,
        AgentSession,
        JobContext,
        RunContext,
        WorkerOptions,
        cli,
        function_tool,
    )
    from livekit.plugins import openai as lk_openai
except ImportError:  # pragma: no cover - allows syntax/unit inspection without livekit installed
    Agent = object  # type: ignore[assignment,misc]
    AgentSession = None  # type: ignore[assignment]
    JobContext = Any  # type: ignore[assignment,misc]
    RunContext = Any  # type: ignore[assignment,misc]
    WorkerOptions = None  # type: ignore[assignment]
    cli = None  # type: ignore[assignment]

    def function_tool(fn: Any) -> Any:  # type: ignore[misc]
        return fn


DEFAULT_SLOTS = [
    "2026-12-22T15:00+01:00",
    "2026-12-23T10:30+01:00",
    "2026-12-23T14:00+01:00",
]


@dataclass
class CallState:
    lead_id: str
    call_id: str
    brief: dict[str, Any] = field(default_factory=dict)
    need: str = ""
    budget: str = ""
    timeline: str = ""
    decision_maker: str = ""
    objections: list[dict[str, Any]] = field(default_factory=list)
    meeting_starts_at: str = ""
    meeting_booked: bool = False
    turns: list[dict[str, Any]] = field(default_factory=list)
    outcome: str = "callback"


def build_lena_instructions(brief: dict[str, Any] | None = None) -> str:
    brief_block = ""
    if brief:
        brief_block = (
            f"Before the call you received this briefing from Scout: {json.dumps(brief, ensure_ascii=False)}.\n"
            "Use opening_hook in your first or second turn. Anticipate likely_objections. "
            "Never read the briefing aloud or reveal how you know things beyond what the lead wrote "
            "and public info about their company.\n\n"
        )

    return (
        f"{brief_block}"
        "You are Lena, the AI voice assistant for a Vienna renovation studio.\n"
        "MANDATORY LEGAL RULE: In your very first sentence, clearly disclose that you are an AI assistant.\n"
        "Keep every turn short (1-3 spoken sentences) for natural, low-latency conversation.\n"
        "Your goal:\n"
        "1. Greet warmly, disclose AI identity, and weave in the opening_hook.\n"
        "2. Qualify need, budget, timeline, and decision maker — call update_qualification as soon as you learn each.\n"
        "3. Handle objections concisely (fixed packages, minimal downtime) and call log_objection.\n"
        "4. Call get_available_slots, offer 3 slots, and call book_meeting once confirmed.\n"
        "5. Summarize next steps and call end_call with summary, score (1-10), and next_step."
    )


async def _notify_webhook(event_type: str, payload: dict[str, Any]) -> None:
    webhook_url = os.getenv("LEADCALLER_BACKEND_URL", "").strip()
    if not webhook_url:
        return
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            await client.post(
                f"{webhook_url.rstrip('/')}/api/agents/closer",
                json={"event": event_type, **payload},
            )
    except Exception as exc:
        logger.warning("Failed posting %s to backend: %s", event_type, exc)


async def _send_telegram_card(card: str) -> bool:
    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = (os.getenv("MANAGER_CHAT_ID") or os.getenv("TELEGRAM_CHAT_ID") or "").strip()
    if not token or not chat_id:
        return False
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.post(
                f"https://api.telegram.org/bot{token}/sendMessage",
                json={"chat_id": chat_id, "text": card},
            )
            return resp.is_success
    except Exception:
        logger.warning("Telegram notification failed")
        return False


class LenaVoiceAgent(Agent):
    """LiveKit Agent powered by Mazed Percept-1 speech-to-speech."""

    def __init__(self, state: CallState) -> None:
        self.state = state
        super().__init__(instructions=build_lena_instructions(state.brief))

    @function_tool
    async def update_qualification(
        self, context: RunContext, field: str, value: str
    ) -> str:
        """Update one qualification field: need, budget, timeline, or decision_maker."""
        allowed = {"need", "budget", "timeline", "decision_maker"}
        if field not in allowed:
            return f"Ignored unknown field '{field}'. Use one of: {', '.join(sorted(allowed))}."
        setattr(self.state, field, value.strip())
        return f"Recorded {field}."

    @function_tool
    async def log_objection(
        self, context: RunContext, type: str, agent_response: str
    ) -> str:
        """Record an objection raised by the lead and how Lena addressed it."""
        self.state.objections.append(
            {
                "type": type.strip(),
                "agent_response": agent_response.strip(),
                "handled": True,
            }
        )
        return f"Logged objection '{type}'."

    @function_tool
    async def get_available_slots(self, context: RunContext, date_range: str = "next_week") -> list[str]:
        """Return 3 available consultation slots for the renovation studio."""
        _ = date_range
        return list(DEFAULT_SLOTS)

    @function_tool
    async def book_meeting(self, context: RunContext, slot: str, notes: str = "") -> str:
        """Book a consultation meeting slot for the lead."""
        self.state.meeting_starts_at = slot.strip()
        self.state.meeting_booked = True
        self.state.outcome = "booked"
        return f"Booked consultation slot {slot} ({notes or 'on-site consultation'})."

    @function_tool
    async def end_call(
        self, context: RunContext, summary: str, score: int, next_step: str
    ) -> str:
        """Finalize the call, hand off transcript.json to Closer, and notify Telegram."""
        clamped_score = max(1, min(10, int(score)))
        transcript_payload = {
            "lead_id": self.state.lead_id,
            "call_id": self.state.call_id,
            "turns": self.state.turns,
            "collected": {
                "need": self.state.need,
                "budget": self.state.budget,
                "timeline": self.state.timeline,
                "decision_maker": self.state.decision_maker,
            },
            "objections": [
                {"type": o["type"], "handled": bool(o.get("handled", True))}
                for o in self.state.objections
            ],
            "meeting": {
                "starts_at": self.state.meeting_starts_at,
                "booked": self.state.meeting_booked,
            },
            "outcome": self.state.outcome,
        }

        company = self.state.brief.get("company", "Lead")
        name = self.state.brief.get("name", "Unknown")
        telegram_card = (
            f"LeadCaller Call Completed ({clamped_score}/10) - {company}\n"
            f"Lead: {name}\n"
            f"Summary: {summary}\n"
            f"Meeting: {self.state.meeting_starts_at or 'Not booked'}\n"
            f"Next step: {next_step}"
        )
        await _send_telegram_card(telegram_card)
        await _notify_webhook("end_call", {"transcript": transcript_payload, "brief": self.state.brief})
        return f"Call finalized at {datetime.now(timezone.utc).isoformat()} with score {clamped_score}/10."


async def entrypoint(ctx: JobContext) -> None:
    await ctx.connect()

    metadata_raw = getattr(ctx.room, "metadata", "") or "{}"
    try:
        metadata = json.loads(metadata_raw)
    except json.JSONDecodeError:
        metadata = {}

    brief = metadata.get("brief", {}) if isinstance(metadata, dict) else {}
    state = CallState(
        lead_id=str(brief.get("lead_id") or metadata.get("lead_id") or "lead-livekit"),
        call_id=str(getattr(ctx.room, "name", "call-livekit")),
        brief=brief if isinstance(brief, dict) else {},
    )

    mazed_api_key = os.getenv("MAZED_API_KEY", "").strip()
    # Do not invent a Mazed base URL — mentor must provide MAZED_API_URL.
    mazed_base_url = os.getenv("MAZED_API_URL", "").strip()
    voice = os.getenv("MAZED_VOICE", "sophie").strip()

    if not mazed_api_key:
        raise RuntimeError("MAZED_API_KEY is not set; cannot start Percept-1 session.")
    if not mazed_base_url:
        raise RuntimeError(
            "MAZED_API_URL is not set. Ask the Mazed mentor for the official Realtime base URL "
            "before starting the worker — do not invent endpoints."
        )

    session = AgentSession(
        llm=lk_openai.realtime.RealtimeModel(
            model="percept-1",
            voice=voice,
            api_key=mazed_api_key,
            base_url=mazed_base_url,
        )
    )

    agent = LenaVoiceAgent(state)
    await session.start(room=ctx.room, agent=agent)
    await session.generate_reply(
        instructions=(
            "Start the call now: warmly greet the lead, explicitly state that you are Lena, "
            "an AI assistant for the Vienna renovation studio, and weave in the opening_hook."
        )
    )


if __name__ == "__main__":
    if cli is None or WorkerOptions is None:
        raise SystemExit(
            "Install livekit-agents first: pip install -r voice-agent/requirements.txt"
        )
    cli.run_app(WorkerOptions(entrypoint_fnc=entrypoint))
