-- NexaTrade minimum trade amount: KSh 200
-- Demo and Real trading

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

notify pgrst, 'reload schema';