import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './config.ts';

import type { Provider } from './config.ts';
export type { Provider } from './config.ts';
export type { Role } from './roles.ts';
import type { Role } from './roles.ts';
import type { Platform } from './platforms.ts';
export type Status = 'joining' | 'waiting' | 'ready' | 'warming' | 'capturing' | 'pausing' | 'paused' | 'ending' | 'processing' | 'complete' | 'failed' | 'canceled';
export type PlanItem = { text: string; owner: string; due: string; sources: number[] };
export type Plan = { summary: string; decisions: PlanItem[]; actions: PlanItem[]; dependencies: PlanItem[]; questions: PlanItem[] };
export type Meeting = {
  id: string; bot_id: string | null; mode: 'room' | 'local'; room_token: string | null; meeting_url: string | null;
  title: string; bot_name: string; role: Role; platform: Platform; provider: Provider; model: string;
  capture_from: number | null; capture_until: number | null;
  actual_model: string | null; screen: boolean; demo: boolean; status: Status; consent_at: Date | null;
  created_at: Date; ended_at: Date | null; finalize_at: Date | null; updated_at: Date;
  notice: string[]; summary: Plan | null; draft: Plan | null; checkpoint: number; revision: number;
  calls: number; evidence_expired: boolean; provider_changed: boolean;
  last_bot_event_at: Date | null; saw_share: boolean;
};
export type Evidence = {
  id: number; meeting_id: string; kind: 'transcript' | 'frame'; seconds: number; speaker: string;
  content: string; frame_key: string | null;
};

interface SqlDriver {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
  exec?: (sql: string) => Promise<unknown>;
  close?: () => Promise<void>;
  end?: () => Promise<void>;
}

await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
const usePostgres = Boolean(config.database);
// Lazy-load only the active SQL driver so live PostgreSQL boots without compiling PGlite WebAssembly.
const db: SqlDriver = usePostgres
  ? new (await import('pg')).default.Pool({ connectionString: config.database }) as unknown as SqlDriver
  : new (await import('@electric-sql/pglite')).PGlite(join(config.dataDir, 'postgres')) as unknown as SqlDriver;
export async function query<T>(sql: string, values: unknown[] = []): Promise<T[]> {
  const result = await db.query(sql, values);
  return result.rows as T[];
}
export const closeDb = () => db.end ? db.end() : db.close!();

const schema = `
create table if not exists meetings (
  id uuid primary key, bot_id text unique, title text not null, bot_name text not null,
  role text not null, provider text not null, model text not null, actual_model text,
  screen boolean not null, demo boolean not null, status text not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  ended_at timestamptz, finalize_at timestamptz, consent_at timestamptz,
  notice jsonb not null default '[]', summary jsonb, draft jsonb,
  checkpoint integer not null default 0, revision integer not null default 0,
  calls integer not null default 0, evidence_expired boolean not null default false,
  provider_changed boolean not null default false
);
alter table meetings add column if not exists last_bot_event_at timestamptz;
alter table meetings add column if not exists saw_share boolean not null default false;
alter table meetings add column if not exists platform text not null default 'meet';
alter table meetings add column if not exists capture_from double precision;
alter table meetings add column if not exists capture_until double precision;
alter table meetings add column if not exists meeting_url text;
alter table meetings add column if not exists mode text not null default 'room';
alter table meetings add column if not exists room_token text;
create unique index if not exists only_one_live_bot_v2 on meetings ((true))
where not demo and status in ('joining','waiting','ready','warming','capturing','pausing','paused','ending');
drop index if exists only_one_live_bot;
create table if not exists evidence (
  id serial primary key, meeting_id uuid not null references meetings on delete cascade,
  kind text not null, seconds double precision not null, speaker text not null, content text not null,
  marker text not null, frame_key text, unique (meeting_id, marker)
);
create index if not exists evidence_meeting on evidence (meeting_id, id);
create table if not exists usage_reservations (
  id uuid primary key, amount numeric not null, created_at timestamptz not null default now()
);
`;
if (usePostgres) await db.query(schema);
else await db.exec!(schema);

export async function getMeeting(id: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return undefined;
  return (await query<Meeting>('select * from meetings where id = $1', [id]))[0];
}
export async function notice(id: string, message: string) {
  await query(`update meetings set notice = notice || to_jsonb($2::text), updated_at = now()
    where id = $1 and not notice @> to_jsonb($2::text)`, [id, message]);
}
