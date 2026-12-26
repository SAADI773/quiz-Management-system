-- QuizArena Supabase Database Schema
-- Run this in Supabase Dashboard -> SQL Editor -> New Query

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
  updated_at timestamptz not null default now()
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

-- Enable Row Level Security (server accesses via service_role key; public anon clients blocked)
alter table public.quiz_rooms enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.quiz_teams enable row level security;
alter table public.quiz_answers enable row level security;

-- Defense in depth: only server-side service_role key may access these tables
revoke all on table public.quiz_rooms from anon, authenticated;
revoke all on table public.quiz_questions from anon, authenticated;
revoke all on table public.quiz_teams from anon, authenticated;
revoke all on table public.quiz_answers from anon, authenticated;
