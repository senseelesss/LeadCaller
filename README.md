# LeadCaller

Speed-to-lead voice qualification for a Vienna renovation studio.

A lead submits a form with consent → **Scout** researches the company (~20s) → **Caller (Lena)** runs a single-agent voice qualification call → **Closer** scores the lead, writes a follow-up email, and sends a Telegram card to the sales manager. Everything streams live on a dark stage dashboard.

> Core rule: **only one agent speaks during the call.** Scout runs before the call, Caller during, Closer after. No mid-call multi-agent chaining.

---

## Architecture

```mermaid
sequenceDiagram
    participant U as User / Judge
    participant FE as Next.js Dashboard
    participant OR as Orchestrator
    participant S as Scout
    participant C as Caller (Lena)
    participant CL as Closer
    participant DB as Supabase
    participant TG as Telegram

    U->>FE: Submit form + consent
    FE->>OR: Start pipeline
    OR->>S: lead.json
    S-->>OR: brief.json
    OR->>C: brief.json
    C->>U: AI disclosure + qualify (voice / demo)
    C-->>OR: transcript.json
    OR->>CL: transcript.json
    CL->>DB: lead_results
    CL->>TG: scored lead card
    CL-->>OR: result.json
    OR->>FE: WebSocket / SSE events
```

### Agents

| Agent | When | Input → Output | Role |
|-------|------|----------------|------|
| **Scout** | Pre-call (~20s) | `lead.json` → `brief.json` | Web research, need hypothesis, opening hook |
| **Caller (Lena)** | During call | `brief.json` → `transcript.json` | Mazed Percept-1 / demo voice qualification |
| **Closer** | Post-call (~10s) | `transcript.json` → `result.json` | Score 1–10, follow-up email, Telegram + CRM |

Each agent is runnable standalone:

```bash
npm run agent:scout -- fixtures/lead.json
npm run agent:caller -- fixtures/brief.json
npm run agent:closer -- fixtures/transcript.json
```

---

## Tech stack

| Layer | Technology |
|-------|------------|
| Frontend | Next.js (App Router), TypeScript, Tailwind, shadcn/ui |
| Orchestration | Node/TS (`orchestrator.ts`), SSE + WebSocket events |
| Voice (live) | Browser `livekit-client` → LiveKit room → Python `voice-agent` + official [`livekit-plugins-mazed`](https://percept.mazed.ai) (`RealtimeModel`) |
| Voice (fallback) | Demo / Grok-sim text qualification when LiveKit keys are missing |
| Database | Supabase Postgres (`supabase/schema.sql`) |
| Notifications | Telegram Bot API |
| Optional LLM | xAI Grok (`XAI_API_KEY`) for Scout / Closer / Caller sim |

---

## Quick start

```bash
# Clone
git clone https://github.com/senseelesss/LeadCaller.git
cd LeadCaller

# Install
npm install

# Configure (optional keys — demo works without them)
cp .env.example .env.local
# For live voice: MAZED_API_KEY + LIVEKIT_URL/API_KEY/API_SECRET

# Dev server
npm run dev
```

### Routes

| Path | Purpose |
|------|---------|
| `/` | Landing + opt-in form (consent required) |
| `/call` | Browser call room (demo / Mazed / LiveKit when configured) |
| `/dashboard` | Live 3-column Scout → Caller → Closer console |

Open `/`, pick a preset (e.g. **Café Lindengasse**), confirm consent, and submit — or go straight to `/dashboard` and click **Run 3-Agent Pipeline**.

### Live Mazed Percept-1 call

1. Create a free LiveKit Cloud project → copy `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET`.
2. Set `MAZED_API_KEY` (and optional `MAZED_API_URL=https://percept.mazed.ai`).
3. Start the Python worker (must stay running during the demo):

```bash
cd voice-agent
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python agent.py dev
```

4. Open `/call` → **Start live call** → allow mic → speak English with Lena.

Docs: [percept.mazed.ai](https://percept.mazed.ai). Percept-1 beta is **English only**.

### Apply Supabase schema

Run `supabase/schema.sql` in the Supabase SQL editor (tables: `leads`, `calls`, `transcript_events`, `qualification`, `meetings`, `lead_results`).

---

## Environment variables

See [`.env.example`](.env.example). Important keys:

| Variable | Purpose |
|----------|---------|
| `MAZED_API_KEY` | Mazed Percept-1 speech-to-speech |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | Browser WebRTC rooms |
| `XAI_API_KEY` | Optional Grok for Scout / Closer / Caller sim |
| `APIFY_API_TOKEN` | Optional Scout web search (else DuckDuckGo) |
| `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` | CRM persistence |
| `TELEGRAM_BOT_TOKEN` + `MANAGER_CHAT_ID` | Manager lead cards |

Without secrets the pipeline still runs in **demo / preview mode** with sample data and mock deliveries.

---

## Demo flow (~3 min)

1. Open landing / dashboard → fill form (name, phone, email, message) + **consent checkbox**.
2. Scout builds `brief.json` (company summary, opening hook, likely objections).
3. Lena joins the call (Mazed / LiveKit / demo), **discloses she is an AI**, qualifies need / budget / timeline / decision maker, books a slot.
4. Closer scores the lead (1–10), drafts a personal follow-up email, sends Telegram card, writes CRM.
5. Dashboard lights up Scout → Caller → Closer columns live.

**Legal:** opt-in consent required; AI disclosure on call start; demo data only; no cold calling.

---

## Project layout

```
agents/
  scout.ts          # Pre-call research
  caller.ts         # Lena voice agent (TS)
  closer.ts         # Post-call analyst
lib/
  contracts.ts      # Zod schemas (brief / transcript / result)
  grok.ts           # xAI client
  web-tools.ts      # Scout search + SSRF-safe fetch
  mazed.ts          # Mazed Percept-1 client
  integrations.ts   # Supabase + Telegram
orchestrator.ts     # Sequential Scout → Caller → Closer
voice-agent/        # Python LiveKit + Percept-1 worker
supabase/schema.sql
fixtures/           # Stub JSON for standalone agent runs
app/                # Next.js UI + API routes
```

---

## Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Next.js dev server |
| `npm run build` | Production build |
| `npm run typecheck` | TypeScript check |
| `npm test` | Vitest unit tests |
| `npm run agent:scout` | Standalone Scout |
| `npm run agent:caller` | Standalone Caller |
| `npm run agent:closer` | Standalone Closer |
| `npm run orchestrator` | Full pipeline or `--serve` WebSocket |

---

## Contracts (agent handoffs)

**`brief.json`** (Scout → Caller): `lead_id`, `name`, `company`, `company_summary`, `stated_request`, `need_hypothesis`, `likely_objections[]`, `opening_hook`, `language`

**`transcript.json`** (Caller → Closer): `turns[]`, `collected` (need/budget/timeline/decision_maker), `objections[]`, `meeting`, `outcome`

**`result.json`** (Closer → CRM/Telegram): `score`, `score_reason`, `next_step`, `followup_email`, `telegram_card`

---

## License

Private / hackathon demo — demo data only.
