"""
LeadCaller Python Voice Agent — LiveKit Agents + official Mazed Percept-1 plugin.

Docs: https://percept.mazed.ai
Plugin: livekit-plugins-mazed (RealtimeModel)

During the call ONLY Lena speaks (zero mid-call chaining to Scout/Closer).
Scout's brief.json arrives via room metadata. On end_call we POST transcript
to the Next.js closer route (when LEADCALLER_BACKEND_URL is set).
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
from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    JobContext,
    RunContext,
    cli,
    function_tool,
)
from livekit.plugins import mazed

load_dotenv(".env.local")
load_dotenv()

logger = logging.getLogger("leadcaller.voice_agent")

AGENT_NAME = "leadcaller-lena"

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
    """Percept-1 beta is English-only — keep live voice instructions in English."""
    brief = brief or {}
    opening_hook = brief.get("opening_hook") or "Mention their renovation request briefly"
    objections = brief.get("likely_objections") or []
    company = brief.get("company") or "their business"
    name = brief.get("name") or "there"
    stated = brief.get("stated_request") or "a renovation project"
    summary = brief.get("company_summary") or "unknown"

    return f"""You are Lena, the AI voice assistant for a Vienna renovation studio.
MANDATORY: In your very first sentence, clearly disclose that you are an AI assistant.
Keep every turn short (1-3 spoken sentences). This is a live phone-style call.

Lead context from Scout research (use naturally; never read JSON aloud):
- Name: {name}
- Company: {company} ({summary})
- Stated request: {stated}
- Opening hook to weave into turn 1 or 2: {opening_hook}
- Likely objections to anticipate: {", ".join(objections) if objections else "price, downtime"}

Your goals:
1. Greet warmly, disclose AI identity, and use the opening hook.
2. Qualify need, budget, timeline, and decision maker — call update_qualification as soon as you learn each.
3. Handle objections with fixed-price packages and minimal downtime — call log_objection.
4. Call get_available_slots, offer up to 3 slots, book with book_meeting once confirmed.
5. Summarize and call end_call with summary, score (1-10), and next_step.
"""


async def _notify_backend(payload: dict[str, Any]) -> None:
    webhook_url = os.getenv("LEADCALLER_BACKEND_URL", "").strip()
    if not webhook_url:
        return
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            await client.post(
                f"{webhook_url.rstrip('/')}/api/agents/closer",
                json=payload,
            )
    except Exception as exc:
        logger.warning("Failed posting end_call to backend: %s", exc)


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
    def __init__(self, state: CallState) -> None:
        self.state = state
        # @function_tool methods on this Agent subclass are registered automatically.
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
    async def get_available_slots(
        self, context: RunContext, date_range: str = "next_week"
    ) -> list[str]:
        """Return 3 available consultation slots for the renovation studio."""
        _ = date_range
        return list(DEFAULT_SLOTS)

    @function_tool
    async def book_meeting(
        self, context: RunContext, slot: str, notes: str = ""
    ) -> str:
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
        await _notify_backend(
            {
                "transcript": transcript_payload,
                "brief": self.state.brief,
                "skipDeliveries": False,
            }
        )
        return (
            f"Call finalized at {datetime.now(timezone.utc).isoformat()} "
            f"with score {clamped_score}/10."
        )


server = AgentServer()


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx: JobContext) -> None:
    await ctx.connect()

    metadata_raw = getattr(ctx.room, "metadata", "") or "{}"
    try:
        metadata = json.loads(metadata_raw) if metadata_raw else {}
    except json.JSONDecodeError:
        metadata = {}

    brief = metadata.get("brief", {}) if isinstance(metadata, dict) else {}
    if not isinstance(brief, dict):
        brief = {}

    state = CallState(
        lead_id=str(brief.get("lead_id") or metadata.get("lead_id") or "lead-livekit"),
        call_id=str(getattr(ctx.room, "name", "call-livekit")),
        brief=brief,
    )

    if not os.getenv("MAZED_API_KEY", "").strip():
        raise RuntimeError("MAZED_API_KEY is not set")

    # Official default is https://percept.mazed.ai — only override when mentor says so.
    voice = os.getenv("MAZED_VOICE", "sophie").strip() or "sophie"
    keyterms = [
        str(brief.get("company") or ""),
        str(brief.get("name") or ""),
        "Vienna",
        "renovation",
    ]
    keyterms = [k for k in keyterms if k]

    session = AgentSession(
        llm=mazed.realtime.RealtimeModel(
            voice=voice,
            keyterms=keyterms,
            participant_identity=metadata.get("participant_identity")
            if isinstance(metadata, dict)
            else None,
        )
    )

    agent = LenaVoiceAgent(state)

    @session.on("error")
    def on_error(ev: Any) -> None:
        logger.error("session error: %s", getattr(ev, "error", ev))

    await session.start(agent=agent, room=ctx.room)

    hook = brief.get("opening_hook") or "their renovation request"
    await session.generate_reply(
        instructions=(
            "Start the call now in English: warmly greet the lead, explicitly state that "
            f"you are Lena, an AI assistant for the Vienna renovation studio, and weave in "
            f"this opening hook: {hook}"
        )
    )


if __name__ == "__main__":
    cli.run_app(server)
