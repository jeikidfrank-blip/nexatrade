-- Fix Demo win probability at 90% for Standard and VIP.
-- Real Test continues using Admin-configured win rates.
-- Existing open positions are preserved.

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
  v_win_rate numeric(5,2) := 90.00;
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
