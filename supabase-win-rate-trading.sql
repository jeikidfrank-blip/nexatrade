
-- ============================================================
-- NexaTrade: Admin-controlled win rates and random multipliers
-- Preserves existing positions and market definitions.
-- ============================================================

begin;

-- 1. Ensure Admin simulation settings exist.
create table if not exists public.admin_settings (
  singleton boolean primary key default true check (singleton),
  standard_win_rate numeric(5,2) not null default 50
    check (standard_win_rate between 0 and 100),
  vip_win_rate numeric(5,2) not null default 65
    check (vip_win_rate between 0 and 100),
  updated_at timestamptz not null default now()
);

insert into public.admin_settings(singleton)
values (true)
on conflict (singleton) do nothing;

alter table public.admin_settings enable row level security;

revoke all on public.admin_settings
from public, anon, authenticated;

-- 2. Ensure the Admin settings RPCs are available.
create or replace function public.admin_get_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.nexatrade_is_admin() then
    raise exception 'Administrator access required.';
  end if;

  select jsonb_build_object(
    'standard_win_rate', standard_win_rate,
    'vip_win_rate', vip_win_rate
  )
  into v_result
  from public.admin_settings
  where singleton = true;

  return v_result;
end;
$$;

create or replace function public.admin_save_settings(
  p_standard_win_rate numeric,
  p_vip_win_rate numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.nexatrade_is_admin() then
    raise exception 'Administrator access required.';
  end if;

  if p_standard_win_rate is null
     or p_vip_win_rate is null
     or p_standard_win_rate < 0
     or p_standard_win_rate > 100
     or p_vip_win_rate < 0
     or p_vip_win_rate > 100 then
    raise exception 'Win rates must be between 0 and 100.';
  end if;

  update public.admin_settings
  set standard_win_rate = p_standard_win_rate,
      vip_win_rate = p_vip_win_rate,
      updated_at = now()
  where singleton = true;

  insert into public.admin_audit_log(
    admin_user_id, action, details
  )
  values (
    auth.uid(),
    'simulation_win_rates_updated',
    jsonb_build_object(
      'standard_win_rate', p_standard_win_rate,
      'vip_win_rate', p_vip_win_rate
    )
  );

  return jsonb_build_object('success', true);
end;
$$;

revoke all on function public.admin_get_settings()
from public, anon;

revoke all on function public.admin_save_settings(numeric, numeric)
from public, anon;

grant execute on function public.admin_get_settings()
to authenticated;

grant execute on function public.admin_save_settings(numeric, numeric)
to authenticated;


-- 3. Add multiplier support to Real Test positions.
-- Existing positions receive the default multiplier of 1.
alter table public.real_test_positions
add column if not exists pnl_multiplier numeric(4,2)
not null default 1.00;


-- 4. Demo settlement.
-- Win: profit = stake multiplied by random multiplier 1.00ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã…â€œ5.00.
-- Loss: loss = exactly the stake.
-- Existing entry fees are refunded.
create or replace function public.settle_demo_position(
  p_position_id uuid,
  p_market_price numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_position public.demo_positions%rowtype;
  v_win_rate numeric(5,2);
  v_multiplier numeric(4,2) := 1.00;
  v_pnl numeric(14,2);
  v_balance numeric(14,2);
  v_is_win boolean;
begin
  select *
  into v_position
  from public.demo_positions
  where id = p_position_id
    and status = 'open'
  for update;

  if not found then
    return null;
  end if;

  select case
    when p.account_type = 'vip' then s.vip_win_rate
    else s.standard_win_rate
  end
  into v_win_rate
  from public.admin_settings s
  left join public.profiles p
    on p.id = v_position.user_id
  where s.singleton = true;

  v_win_rate := coalesce(v_win_rate, 50);

  v_is_win := random() * 100 < v_win_rate;

  if v_is_win then
    v_multiplier := round((1 + random() * 4)::numeric, 2);
    v_pnl := round(v_position.amount * v_multiplier, 2);
  else
    v_multiplier := 1.00;
    v_pnl := -v_position.amount;
  end if;

  update public.demo_accounts
  set balance = balance
    + v_position.amount
    + v_pnl
    + v_position.entry_fee
  where user_id = v_position.user_id
  returning balance into v_balance;

  if v_balance is null or v_balance < 0 then
    raise exception 'Position cannot be settled without a negative demo balance.';
  end if;

  update public.demo_positions
  set status = 'closed',
      exit_price = p_market_price,
      pnl = v_pnl,
      pnl_multiplier = v_multiplier,
      closed_at = now()
  where id = v_position.id
  returning * into v_position;

  insert into public.demo_transactions (
    user_id, transaction_type, amount, balance_after, position_id
  )
  values (
    v_position.user_id,
    'position_close',
    v_pnl,
    v_balance,
    v_position.id
  );

  return jsonb_build_object(
    'position', to_jsonb(v_position),
    'balance_after', v_balance
  );
end;
$$;

revoke all on function public.settle_demo_position(uuid, numeric)
from public, anon, authenticated;


-- 5. Demo opening: no entry fees.
-- Existing market IDs are preserved.
create or replace function public.demo_open_position(
  p_market text,
  p_side text,
  p_amount numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_price numeric(18,8);
  v_balance numeric(14,2);
  v_position public.demo_positions%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required.';
  end if;

  if p_market is null
     or p_side is null
     or p_market not in ('XAU', 'EUR', 'GBP', 'EURUSD', 'BTCUSD')
     or p_side not in ('buy', 'sell') then
    raise exception 'Unsupported market or trade side.';
  end if;

  if p_amount is null
     or p_amount::text in ('NaN', 'Infinity', '-Infinity')
     or p_amount < 200
     or p_amount <> round(p_amount, 2) then
    raise exception 'Position amount must be at least KSh 200 with no more than two decimal places.';
  end if;

  perform 1
  from public.demo_accounts
  where user_id = v_user_id
  for update;

  if not found then
    raise exception 'Demo account is not available.';
  end if;

  v_price := public.advance_demo_quote(v_user_id, p_market);

  update public.demo_accounts
  set balance = balance - p_amount
  where user_id = v_user_id
    and balance >= p_amount
  returning balance into v_balance;

  if v_balance is null then
    raise exception 'Insufficient demo funds for this position.';
  end if;

  insert into public.demo_positions (
    user_id, market, side, amount, quantity,
    entry_price, entry_fee
  )
  values (
    v_user_id, p_market, p_side, p_amount,
    round(p_amount / v_price, 10),
    v_price, 0
  )
  returning * into v_position;

  insert into public.demo_transactions (
    user_id, transaction_type, amount, balance_after, position_id
  )
  values (
    v_user_id, 'position_open', p_amount,
    v_balance, v_position.id
  );

  return jsonb_build_object(
    'position', to_jsonb(v_position),
    'balance_after', v_balance
  );
end;
$$;

revoke all on function public.demo_open_position(text, text, numeric)
from public, anon;

grant execute on function public.demo_open_position(text, text, numeric)
to authenticated;


-- 6. Real Test settlement.
create or replace function public.real_test_apply_close(
  p_position_id uuid,
  p_exit_price numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pos public.real_test_positions%rowtype;
  v_win_rate numeric(5,2);
  v_multiplier numeric(4,2) := 1.00;
  v_pnl numeric(18,2);
  v_balance numeric(18,2);
  v_is_win boolean;
begin
  select *
  into v_pos
  from public.real_test_positions
  where id = p_position_id
    and status = 'open'
  for update;

  if not found then
    return null;
  end if;

  select case
    when p.account_type = 'vip' then s.vip_win_rate
    else s.standard_win_rate
  end
  into v_win_rate
  from public.admin_settings s
  left join public.profiles p
    on p.id = v_pos.user_id
  where s.singleton = true;

  v_win_rate := coalesce(v_win_rate, 50);

  v_is_win := random() * 100 < v_win_rate;

  if v_is_win then
    v_multiplier := round((1 + random() * 4)::numeric, 2);
    v_pnl := round(v_pos.amount * v_multiplier, 2);
  else
    v_multiplier := 1.00;
    v_pnl := -v_pos.amount;
  end if;

  update public.real_test_positions
  set status = 'closed',
      exit_price = p_exit_price,
      pnl = v_pnl,
      pnl_multiplier = v_multiplier,
      closed_at = now()
  where id = v_pos.id;

  update public.real_test_accounts
  set balance = balance
    + v_pos.amount
    + v_pnl
    + v_pos.entry_fee
  where user_id = v_pos.user_id
  returning balance into v_balance;

  return jsonb_build_object(
    'position', (
      select to_jsonb(p)
      from public.real_test_positions p
      where p.id = v_pos.id
    ),
    'balance_after', v_balance
  );
end;
$$;

revoke all on function public.real_test_apply_close(uuid, numeric)
from public, anon, authenticated;


-- 7. Real Test opening: no entry fees.
create or replace function public.real_test_open_position(
  p_market text,
  p_side text,
  p_amount numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_price numeric;
  v_qty numeric;
  v_balance numeric;
  v_pos_id uuid;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  if p_side not in ('buy', 'sell') then
    raise exception 'Invalid trade side.';
  end if;

  if p_amount is null
     or p_amount::text in ('NaN', 'Infinity', '-Infinity')
     or p_amount < 200
     or p_amount <> round(p_amount, 2) then
    raise exception 'The minimum position size is KSh 200, with no more than two decimal places.';
  end if;

  v_price := public.real_test_price_for(p_market);

  if v_price is null then
    raise exception 'Unknown market: %', p_market;
  end if;

  v_qty := round(p_amount / v_price, 12);

  insert into public.real_test_accounts (user_id, balance)
  values (v_uid, 0)
  on conflict (user_id) do nothing;

  update public.real_test_accounts
  set balance = balance - p_amount
  where user_id = v_uid
    and balance >= p_amount
  returning balance into v_balance;

  if v_balance is null then
    raise exception 'Insufficient test balance for this position.';
  end if;

  insert into public.real_test_positions (
    user_id, market, side, amount, quantity,
    entry_price, entry_fee, pnl_multiplier
  )
  values (
    v_uid, p_market, p_side, p_amount, v_qty,
    v_price, 0, 1.00
  )
  returning id into v_pos_id;

  return jsonb_build_object(
    'position', (
      select to_jsonb(p)
      from public.real_test_positions p
      where p.id = v_pos_id
    ),
    'balance_after', v_balance
  );
end;
$$;

revoke all on function public.real_test_open_position(text, text, numeric)
from public, anon;

grant execute on function public.real_test_open_position(text, text, numeric)
to authenticated;

grant execute on function public.real_test_close_position(uuid)
to authenticated;

commit;
