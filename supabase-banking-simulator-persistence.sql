-- Banking Simulator: persistent shared demo deposits and mobile transfers.
-- This is a DEMO ledger, not a real payment integration.

ALTER TABLE public.banking_simulator_demo_transactions
  DROP CONSTRAINT IF EXISTS banking_simulator_demo_transactions_amount_check;

ALTER TABLE public.banking_simulator_demo_transactions
  DROP CONSTRAINT IF EXISTS banking_simulator_demo_transactions_amount_nonzero_check;

ALTER TABLE public.banking_simulator_demo_transactions
  ADD CONSTRAINT banking_simulator_demo_transactions_amount_nonzero_check
  CHECK (amount <> 0);

CREATE OR REPLACE FUNCTION public.banking_simulator_record_demo_transaction(
  p_amount numeric,
  p_transaction_type text,
  p_details text,
  p_reference text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_amount numeric(14,2);
  v_balance numeric(14,2);
  v_existing public.banking_simulator_demo_transactions%ROWTYPE;
  v_transaction public.banking_simulator_demo_transactions%ROWTYPE;
  v_delta numeric(14,2);
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Enter an amount greater than zero.';
  END IF;

  v_amount := round(p_amount, 2);

  IF p_amount <> v_amount THEN
    RAISE EXCEPTION 'Amount must have no more than two decimal places.';
  END IF;

  IF p_transaction_type IS NULL OR
     p_transaction_type NOT IN ('Send to Mobile', 'M-PESA deposit', 'Cash deposit') THEN
    RAISE EXCEPTION 'Unsupported demo transaction type.';
  END IF;

  IF p_reference IS NULL OR length(trim(p_reference)) = 0 OR length(p_reference) > 100 THEN
    RAISE EXCEPTION 'A valid transaction reference is required.';
  END IF;

  IF p_details IS NULL OR length(p_details) > 300 THEN
    RAISE EXCEPTION 'Transaction details are invalid.';
  END IF;

  -- Serialize ledger writes so the same reference cannot debit twice.
  SELECT balance
    INTO v_balance
    FROM public.banking_simulator_demo_account
   WHERE id = 1
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The shared demo account is unavailable.';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.banking_simulator_demo_transactions
   WHERE reference = p_reference;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'duplicate', true,
      'balance', v_balance,
      'amount', abs(v_existing.amount),
      'reference', v_existing.reference,
      'transaction_id', v_existing.id,
      'transaction_type', v_existing.transaction_type,
      'created_at', v_existing.created_at
    );
  END IF;

  IF p_transaction_type = 'Send to Mobile' THEN
    IF v_balance < v_amount THEN
      RAISE EXCEPTION 'Insufficient account balance.';
    END IF;
    v_delta := -v_amount;
  ELSE
    v_delta := v_amount;
  END IF;

  UPDATE public.banking_simulator_demo_account
     SET balance = balance + v_delta
   WHERE id = 1
   RETURNING balance INTO v_balance;

  INSERT INTO public.banking_simulator_demo_transactions (
    transaction_type,
    amount,
    balance_after,
    reference,
    details
  )
  VALUES (
    p_transaction_type,
    v_delta,
    v_balance,
    trim(p_reference),
    p_details
  )
  RETURNING * INTO v_transaction;

  RETURN jsonb_build_object(
    'success', true,
    'duplicate', false,
    'balance', v_balance,
    'amount', v_amount,
    'reference', v_transaction.reference,
    'transaction_id', v_transaction.id,
    'transaction_type', v_transaction.transaction_type,
    'created_at', v_transaction.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.banking_simulator_record_demo_transaction(
  numeric, text, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.banking_simulator_record_demo_transaction(
  numeric, text, text, text
) TO anon, authenticated;

