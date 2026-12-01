window.NEXATRADE_SUPABASE_CONFIG = {
  url: "https://itqcevznvmqpewksipvo.supabase.co",
  publishableKey: "sb_publishable_UjuUEr1lSX0G9CYhaehyXg_vMYwfMPv",
  webPushPublicKey: "BFMkXO5KIl3dYZj_WDupwbjLPvnM3CjlFBMjRUtw0_DOC99oHj5yWjhAKWZ51zuGZ3fCrEWR4vkWHWmoP_DH39E",
};

// Megapay payment integration (STK push) via Supabase Edge Functions.
// Secrets (MEGAPAY_API_KEY, MEGAPAY_EMAIL) are read in Edge Functions from
// Supabase secrets via Deno.env.get() - never put them in frontend code.
// - localTest: true = local UI test only (no external request, no DB pending record).
// - localTest: false = call megapay-payment Edge Function (creates pending deposit,
//   initiates STK push). Credit happens only after verified server-side webhook/status.
window.NEXATRADE_MEGAPAY_CONFIG = {
  id: "megapay",
  label: "M-Pesa (STK push)",
  localTest: false,
  mode: "live",
  currency: "KES",
  // Supabase Edge Functions (deploy with CLI - see deployment instructions):
  checkoutUrl: "https://itqcevznvmqpewksipvo.supabase.co/functions/v1/megapay-payment",
  // statusUrl is used by the UI "Check payment status" button. The megapay-webhook
  // function also handles POST status checks when called with {transaction_request_id,email}.
  statusUrl: "https://itqcevznvmqpewksipvo.supabase.co/functions/v1/megapay-webhook",
  // Public callback URL to register with MegaPay (if required) - webhook verifies via transaction status API:
  webhookUrl: "https://itqcevznvmqpewksipvo.supabase.co/functions/v1/megapay-webhook",
  merchantId: "",
  publicKey: "",          // not required for this STK push
  callbackUrl: ""         // optional
};
