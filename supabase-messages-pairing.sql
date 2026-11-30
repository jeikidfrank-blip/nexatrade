create table if not exists public.messages_pairing_codes (
  code_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists messages_pairing_codes_user_idx
  on public.messages_pairing_codes (user_id, created_at desc);

create table if not exists public.messages_device_tokens (
  token_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  device_label text not null default 'Messages app',
  expires_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists messages_device_tokens_user_idx
  on public.messages_device_tokens (user_id, created_at desc);

alter table public.messages_pairing_codes enable row level security;
alter table public.messages_device_tokens enable row level security;

revoke all on public.messages_pairing_codes from public, anon, authenticated;
revoke all on public.messages_device_tokens from public, anon, authenticated;

grant all on public.messages_pairing_codes to service_role;
grant all on public.messages_device_tokens to service_role;
