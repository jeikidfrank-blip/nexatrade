-- Repair the demo reset RPC if the deployed database does not expose it.
-- Safe to re-run. Execute in the Supabase SQL Editor.

create or replace function public.demo_set_balance(p_balance numeric)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_balance numeric;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  if p_balance is null or p_balance < 0 then
    raise exception 'Enter a demo balance of 0 or more.';
  end if;

  if p_balance > 100000000 then
    raise exception 'That demo balance is too large.';
  end if;

  insert into public.demo_accounts (user_id, balance)
  values (v_uid, 0)
  on conflict (user_id) do nothing;

  update public.demo_accounts
     set balance = round(p_balance, 2)
   where user_id = v_uid
  returning balance into v_balance;

  return jsonb_build_object('balance', v_balance);
end;
$$;

revoke all on function public.demo_set_balance(numeric) from public, anon;
grant execute on function public.demo_set_balance(numeric) to authenticated;

notify pgrst, 'reload schema';
