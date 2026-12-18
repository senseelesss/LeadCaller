-- LeadCaller — Supabase Postgres Schema
-- Covers both the MVP Spec (leads, calls, transcript_events, qualification, meetings)
-- and the 3-agent architecture outputs (Scout brief_json & Closer result_json).

create extension if not exists pgcrypto;

create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  company text,
  phone text,
  email text,
  website text,
  message text,
  language text default 'de',
  consent boolean not null default false,
  brief_json jsonb,
  created_at timestamptz not null default now()
);

create table if not exists calls (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references leads(id) on delete cascade,
  room_name text,
  status text not null default 'ringing' check (status in ('ringing', 'active', 'ended')),
  outcome text check (outcome in ('booked', 'callback', 'not_interested')),
  started_at timestamptz default now(),
  ended_at timestamptz,
  summary text
);

create table if not exists transcript_events (
  id uuid primary key default gen_random_uuid(),
  call_id uuid references calls(id) on delete cascade,
  role text not null check (role in ('agent', 'user', 'lead')),
  text text not null,
  ts timestamptz not null default now()
);

create table if not exists qualification (
  call_id uuid primary key references calls(id) on delete cascade,
  need text,
  budget text,
  timeline text,
  decision_maker text,
  objections jsonb not null default '[]'::jsonb,
  score int check (score between 1 and 10),
  score_reason text,
  next_step text,
  followup_email jsonb,
  telegram_card text
);

create table if not exists meetings (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references leads(id) on delete cascade,
  call_id uuid references calls(id) on delete set null,
  starts_at timestamptz not null,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists lead_results (
  lead_id text primary key,
  score int not null check (score between 1 and 10),
  score_reason text not null,
  next_step text not null,
  followup_email jsonb not null,
  telegram_card text not null,
  transcript_json jsonb,
  brief_json jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_calls_lead_id on calls(lead_id);
create index if not exists idx_transcript_events_call_id on transcript_events(call_id, ts);
create index if not exists idx_meetings_lead_id on meetings(lead_id);
