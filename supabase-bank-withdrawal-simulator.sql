-- NexaTrade to Banking Simulator integration
-- DEMO ONLY. No real KCB transfer or payment rail is involved.

-- 1. Extend the existing NexaTrade transaction history.
ALTER TABLE public.real_test_transactions
  ADD COLUMN IF NOT EXISTS counterparty_identifier text,
  ADD COLUMN IF NOT EXISTS request_id uuid;

ALTER TABLE public.real_test_transactions
  DROP CONSTRAINT IF EXISTS real_test_transactions_transaction_type_check;

ALTER TABLE public.real_test_transactions
  ADD CONSTRAINT real_test_transactions_transaction_type_check
  CHECK (transaction_type IN (
    'deposit',
    'withdrawal',
    'transfer_sent',
    'transfer_received',
    'bank_withdrawal'
  ));

CREATE UNIQUE INDEX IF NOT EXISTS
  real_test_transactions_user_request_unique
ON public.real_test_transactions(user_id, request_id)
WHERE request_id IS NOT NULL;


-- 2. Create the shared Banking Simulator demo account.
CREATE TABLE IF NOT EXISTS public.banking_simulator_demo_account (
  id smallint PRIMARY KEY CHECK (id = 1),
  balance numeric(14,2) NOT NULL CHECK (balance >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.banking_simulator_demo_account (id, balance)
VALUES (1, 125450.00)
ON CONFLICT (id) DO NOTHING;


-- 3. Create the simulator transaction history.
CREATE TABLE IF NOT EXISTS public.banking_simulator_demo_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_type text NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  balance_after numeric(14,2) NOT NULL CHECK (balance_after >= 0),
  reference text NOT NULL UNIQUE,
  source_transaction_id uuid UNIQUE,
  details text NOT NULL DEFAULT 'Demo transaction',
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.banking_simulator_demo_transactions (
  transaction_type,
  amount,
  balance_after,
  reference,
  details
)
VALUES (
  'opening_balance',
  125450.00,
  125450.00,
  'SIMULATOR-OPENING-BALANCE',
  'Opening demo balance'
)
ON CONFLICT (reference) DO NOTHING;


-- 4. Protect both simulator tables from direct public access.
ALTER TABLE public.banking_simulator_demo_account
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.banking_simulator_demo_transactions
  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.banking_simulator_demo_account
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.banking_simulator_demo_transactions
  FROM PUBLIC, anon, authenticated;


-- 5. Atomic NexaTrade bank withdrawal and simulator credit.
CREATE OR REPLACE FUNCTION public.real_test_bank_withdraw(
  p_amount numeric,
  p_request_id uuid,
  p_bank text,
  p_recipient_name text,
  p_account_number text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid;
  v_balance numeric(14,2);
  v_simulator_balance numeric(14,2);
  v_kes_amount numeric(14,2);
  v_existing public.real_test_transactions%ROWTYPE;
  v_transaction_id uuid;
  v_reference text;
  v_masked_account text;
BEGIN
  v_user_id := auth.uid();

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0
     OR round(p_amount, 2) <> p_amount THEN
    RAISE EXCEPTION 'Invalid withdrawal amount.';
  END IF;

  v_kes_amount := round(p_amount * 130.12, 2);

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request ID is required.';
  END IF;

  IF trim(coalesce(p_bank, '')) <> 'KCB Bank Kenya' THEN
    RAISE EXCEPTION 'This demo supports KCB Bank Kenya only.';
  END IF;

  IF lower(trim(coalesce(p_recipient_name, ''))) <> 'abel odhiambo' THEN
    RAISE EXCEPTION 'Invalid demo recipient.';
  END IF;

  IF coalesce(p_account_number, '') !~ '^[0-9]{5,20}$' THEN
    RAISE EXCEPTION 'Invalid demo account number.';
  END IF;

  -- Lock the user's NexaTrade account to serialize requests.
  SELECT balance
  INTO v_balance
  FROM public.real_test_accounts
  WHERE user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NexaTrade account not found.';
  END IF;

  -- Return the previous result if this request was already processed.
  SELECT *
  INTO v_existing
  FROM public.real_test_transactions
  WHERE user_id = v_user_id
    AND request_id = p_request_id;

  IF FOUND THEN
    SELECT balance
    INTO v_simulator_balance
    FROM public.banking_simulator_demo_account
    WHERE id = 1;

    RETURN jsonb_build_object(
      'success', true,
      'duplicate', true,
      'amount', v_existing.amount,
      'nexatrade_balance', v_existing.balance_after,
      'simulator_balance', v_simulator_balance,
      'transaction_id', v_existing.id
    );
  END IF;

  IF v_balance < p_amount THEN
    RAISE EXCEPTION 'Insufficient NexaTrade balance.';
  END IF;

  -- Lock the shared simulator account.
  SELECT balance
  INTO v_simulator_balance
  FROM public.banking_simulator_demo_account
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Simulator account is unavailable.';
  END IF;

  -- Debit NexaTrade.
  UPDATE public.real_test_accounts
  SET balance = balance - p_amount
  WHERE user_id = v_user_id
  RETURNING balance INTO v_balance;

  v_masked_account := '****' || right(p_account_number, 4);
  v_reference := 'KCB-' || upper(substr(
    replace(gen_random_uuid()::text, '-', ''), 1, 12
  ));

  INSERT INTO public.real_test_transactions (
    user_id,
    transaction_type,
    amount,
    balance_after,
    counterparty_identifier,
    request_id
  )
  VALUES (
    v_user_id,
    'bank_withdrawal',
    p_amount,
    v_balance,
    'KCB Bank Kenya - Abel Odhiambo - ' || v_masked_account,
    p_request_id
  )
  RETURNING id INTO v_transaction_id;

  -- Credit the Banking Simulator.
  UPDATE public.banking_simulator_demo_account
  SET balance = balance + v_kes_amount
  WHERE id = 1
  RETURNING balance INTO v_simulator_balance;

  INSERT INTO public.banking_simulator_demo_transactions (
    transaction_type,
    amount,
    balance_after,
    reference,
    source_transaction_id,
    details
  )
  VALUES (
    'bank_transfer_received',
    v_kes_amount,
    v_simulator_balance,
    v_reference,
    v_transaction_id,
    'Bank transfer received (demo) - KCB Bank Kenya'
  );

  RETURN jsonb_build_object(
    'success', true,
    'duplicate', false,
    'amount', p_amount,
    'nexatrade_balance', v_balance,
    'simulator_balance', v_simulator_balance,
    'reference', v_reference,
    'transaction_id', v_transaction_id
  );
END;
$$;


-- 6. Read-only ledger access for the Banking Simulator.
CREATE OR REPLACE FUNCTION public.banking_simulator_get_demo_ledger()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object(
    'balance',
    (
      SELECT balance
      FROM public.banking_simulator_demo_account
      WHERE id = 1
    ),
    'transactions',
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', t.id,
            'transaction_type', t.transaction_type,
            'amount', t.amount,
            'balance_after', t.balance_after,
            'reference', t.reference,
            'details', t.details,
            'created_at', t.created_at
          )
          ORDER BY t.created_at DESC
        )
        FROM (
          SELECT *
          FROM public.banking_simulator_demo_transactions
          ORDER BY created_at DESC
          LIMIT 100
        ) AS t
      ),
      '[]'::jsonb
    )
  );
$$;


-- 7. Restrict function permissions.
REVOKE ALL ON FUNCTION public.real_test_bank_withdraw(
  numeric, uuid, text, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.real_test_bank_withdraw(
  numeric, uuid, text, text, text
) TO authenticated;

REVOKE ALL ON FUNCTION public.banking_simulator_get_demo_ledger()
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.banking_simulator_get_demo_ledger()
  TO anon, authenticated;
