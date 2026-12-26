-- QuizArena Supabase Database Schema v2
-- Run this in Supabase Dashboard -> SQL Editor -> New Query
-- Safe to run multiple times (all statements use IF NOT EXISTS / ADD COLUMN IF NOT EXISTS)

-- ============================================================
-- CORE QUIZ TABLES
-- ============================================================

create table if not exists public.quiz_rooms (
  code text primary key,
  name text not null default '',
  status text not null default 'lobby' check (status in ('lobby', 'running', 'finished')),
  question_time_sec integer not null default 7,
  current_index integer not null default -1,
  question_phase text not null default 'idle' check (question_phase in ('idle', 'active', 'review')),
  question_started_at bigint,
  question_deadline bigint,
  locked_at bigint,
  created_at bigint not null,
  started_at bigint,
  finished_at bigint,
  updated_at timestamptz not null default now(),
  expected_teams jsonb not null default '[]'::jsonb,
  code_expires_at bigint,
  -- Per-room timing overrides: { "q1": 10, "q2": 15 } (questionId -> seconds)
  question_time_overrides jsonb not null default '{}'::jsonb,
  -- Viewer access: 'public' (anyone can watch) or 'code' (requires viewer_code)
  viewer_access text not null default 'public' check (viewer_access in ('public', 'code')),
  viewer_code text,
  -- Soft-delete / archive flag
  archived boolean not null default false
);

create table if not exists public.quiz_questions (
  id text not null,
  room_code text not null references public.quiz_rooms(code) on delete cascade,
  number integer not null,
  round_idx integer not null default 0,
  round_name text not null default 'Admin Questions',
  q text not null,
  options jsonb not null,
  correct_index integer not null check (correct_index between 0 and 3),
  answer text not null,
  is_custom boolean not null default false,
  -- Per-question timer override in seconds (null = use room default)
  time_override_sec integer check (time_override_sec is null or (time_override_sec between 3 and 300)),
  primary key (room_code, id)
);

create index if not exists idx_quiz_questions_room_num
  on public.quiz_questions (room_code, number);

create table if not exists public.quiz_teams (
  id text primary key,
  room_code text not null references public.quiz_rooms(code) on delete cascade,
  name text not null,
  token text not null unique,
  joined_at bigint not null,
  overrides jsonb not null default '{}'::jsonb
);

create index if not exists idx_quiz_teams_room
  on public.quiz_teams (room_code, joined_at);

create table if not exists public.quiz_answers (
  room_code text not null references public.quiz_rooms(code) on delete cascade,
  team_id text not null references public.quiz_teams(id) on delete cascade,
  question_id text not null,
  option_index integer not null check (option_index between 0 and 3),
  text text not null default '',
  answered_at bigint not null,
  response_ms integer not null default 0,
  primary key (team_id, question_id)
);

create index if not exists idx_quiz_answers_room
  on public.quiz_answers (room_code);

-- ============================================================
-- VIEWERS / SPECTATORS TABLE
-- Tracks everyone who is currently watching or has watched a room.
-- ============================================================

create table if not exists public.quiz_viewers (
  id text primary key,                      -- random hex id
  room_code text not null references public.quiz_rooms(code) on delete cascade,
  display_name text not null default 'Anonymous',
  token text not null unique,               -- session token for SSE auth
  joined_at bigint not null,
  last_seen_at bigint not null,
  ip_hash text,                             -- sha256(ip) for unique-viewer counting, no PII stored
  user_agent_hint text                      -- browser hint, truncated to 80 chars
);

create index if not exists idx_quiz_viewers_room
  on public.quiz_viewers (room_code, last_seen_at desc);

create index if not exists idx_quiz_viewers_token
  on public.quiz_viewers (token);

-- ============================================================
-- ADMIN SESSIONS TABLE
-- Persists admin tokens in Supabase so a server restart doesn't
-- invalidate active admin sessions.
-- ============================================================

create table if not exists public.quiz_admin_sessions (
  token text primary key,
  email text not null,
  created_at bigint not null,
  expires_at bigint not null,
  last_used_at bigint not null,
  ip_hash text
);

create index if not exists idx_quiz_admin_sessions_expires
  on public.quiz_admin_sessions (expires_at);

-- ============================================================
-- QUESTION BANK TABLE
-- A reusable pool of MCQ questions separate from any room.
-- Admin can import from bank into a room, or use in future rooms.
-- ============================================================

create table if not exists public.quiz_question_bank (
  id text primary key,                    -- 'bank_xxxxxxxx'
  round_name text not null default 'General',
  q text not null,
  options jsonb not null,                 -- array of 4 strings
  correct_index integer not null check (correct_index between 0 and 3),
  answer text not null,
  tags text[] not null default '{}',      -- free-form tag array for filtering
  difficulty text not null default 'medium' check (difficulty in ('easy', 'medium', 'hard')),
  source text not null default 'manual',  -- 'manual' | 'json_import' | 'questions_json'
  created_at bigint not null,
  updated_at bigint not null default extract(epoch from now()) * 1000
);

create index if not exists idx_quiz_bank_round
  on public.quiz_question_bank (round_name);

create index if not exists idx_quiz_bank_difficulty
  on public.quiz_question_bank (difficulty);

-- ============================================================
-- REGISTRATIONS TABLE
-- ============================================================

create table if not exists public.quiz_registrations (
  id text primary key,
  team_name text not null,
  captain_name text not null,
  contact text not null,
  note text not null default '',
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at bigint not null,
  -- Admin notes / reason for rejection
  admin_note text not null default ''
);

create index if not exists idx_quiz_registrations_status
  on public.quiz_registrations (status, created_at desc);

-- ============================================================
-- SETTINGS TABLE
-- ============================================================

create table if not exists public.quiz_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- ============================================================
-- ROW LEVEL SECURITY
-- All tables are locked down — only service_role key (server) can access.
-- ============================================================

alter table public.quiz_rooms enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.quiz_teams enable row level security;
alter table public.quiz_answers enable row level security;
alter table public.quiz_viewers enable row level security;
alter table public.quiz_admin_sessions enable row level security;
alter table public.quiz_question_bank enable row level security;
alter table public.quiz_registrations enable row level security;
alter table public.quiz_settings enable row level security;

revoke all on table public.quiz_rooms from anon, authenticated;
revoke all on table public.quiz_questions from anon, authenticated;
revoke all on table public.quiz_teams from anon, authenticated;
revoke all on table public.quiz_answers from anon, authenticated;
revoke all on table public.quiz_viewers from anon, authenticated;
revoke all on table public.quiz_admin_sessions from anon, authenticated;
revoke all on table public.quiz_question_bank from anon, authenticated;
revoke all on table public.quiz_registrations from anon, authenticated;
revoke all on table public.quiz_settings from anon, authenticated;

-- ============================================================
-- CLEANUP FUNCTION
-- Call periodically to prune stale viewer records (> 2 hrs old)
-- and expired admin sessions.
-- ============================================================

create or replace function public.cleanup_stale_records()
returns void language sql security definer as $$
  delete from public.quiz_viewers
    where last_seen_at < (extract(epoch from now()) * 1000)::bigint - 7200000;
  delete from public.quiz_admin_sessions
    where expires_at < (extract(epoch from now()) * 1000)::bigint;
$$;
