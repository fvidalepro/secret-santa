-- Secret Santa des lutins: draw, personal links and anonymous gift chat.
-- Everything lives in its own schema, which the public API does not expose:
-- only the `santa` Edge Function reads and writes it (through SUPABASE_DB_URL).

create schema if not exists santa;
revoke all on schema santa from public, anon, authenticated;

create table santa.events (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  budget        text not null default '',
  exchange_date text not null default '',
  admin_token   text not null unique,
  combos        int  not null,
  created_at    timestamptz not null default now()
);

create table santa.participants (
  id             uuid primary key default gen_random_uuid(),
  event_id       uuid not null references santa.events(id) on delete cascade,
  idx            int  not null,
  name           text not null,
  email          text not null,
  elf            int  not null,
  token          text not null unique,
  receiver_id    uuid references santa.participants(id),
  invite_sent_at timestamptz,
  invite_count   int  not null default 0,
  opened_at      timestamptz,
  unique (event_id, idx)
);

-- One conversation per (giver -> receiver) pair, identified by the giver.
-- from_giver = true: written by the secret Santa (shown to the receiver as « Ton lutin secret »).
create table santa.messages (
  id         bigint generated always as identity primary key,
  giver_id   uuid not null references santa.participants(id) on delete cascade,
  from_giver boolean not null,
  body       text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index messages_giver_idx on santa.messages (giver_id, id);

-- Last e-mail sent per recipient and conversation, so a burst of messages sends one e-mail.
create table santa.mail_throttle (
  participant_id uuid not null references santa.participants(id) on delete cascade,
  kind           text not null,
  last_sent_at   timestamptz not null,
  primary key (participant_id, kind)
);

revoke all on all tables in schema santa from public, anon, authenticated;
