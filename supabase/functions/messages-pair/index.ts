import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const encoder = new TextEncoder();

async function hash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function randomCode(length = 10): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

type StoredPushSubscription = {
  endpoint: string;
  expirationTime: number | null;
  keys: {
    auth: string;
    p256dh: string;
  };
};

function parsePushSubscription(value: unknown): StoredPushSubscription | null {
  if (typeof value !== "object" || value === null) return null;

  const candidate = value as Record<string, unknown>;
  if (typeof candidate.endpoint !== "string") return null;
  if (typeof candidate.keys !== "object" || candidate.keys === null) return null;

  const keys = candidate.keys as Record<string, unknown>;
  if (typeof keys.auth !== "string" || typeof keys.p256dh !== "string") return null;

  try {
    if (new URL(candidate.endpoint).protocol !== "https:") return null;
  } catch {
    return null;
  }

  return {
    endpoint: candidate.endpoint,
    expirationTime: typeof candidate.expirationTime === "number" ? candidate.expirationTime : null,
    keys: { auth: keys.auth, p256dh: keys.p256dh },
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!url || !anonKey || !serviceKey) {
    return json({ error: "Server configuration is incomplete." }, 500);
  }

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const body = await req.json();
    const action = String(body.action || "");

    if (action === "create") {
      const authorization = req.headers.get("Authorization") || "";
      const jwt = authorization.replace(/^Bearer\s+/i, "");

      if (!jwt) return json({ error: "Sign in to NexaTrade first." }, 401);

      const authClient = createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const { data: authData, error: authError } =
        await authClient.auth.getUser(jwt);

      if (authError || !authData.user) {
        return json({ error: "Your NexaTrade session is invalid. Sign in again." }, 401);
      }

      const code = randomCode();
      const codeHash = await hash(code);
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

      const { error } = await admin
        .from("messages_pairing_codes")
        .insert({
          code_hash: codeHash,
          user_id: authData.user.id,
          expires_at: expiresAt,
        });

      if (error) throw error;

      return json({
        code,
        expires_at: expiresAt,
        message: "Enter this code in your standalone Messages app. It expires in five minutes.",
      });
    }

    if (action === "exchange") {
      const code = String(body.code || "").trim().toUpperCase();

      if (!/^[A-HJ-NP-Z2-9]{10}$/.test(code)) {
        return json({ error: "Enter a valid 10-character pairing code." }, 400);
      }

      const codeHash = await hash(code);
      const now = new Date().toISOString();

      const { data: pairing, error: consumeError } = await admin
        .from("messages_pairing_codes")
        .update({ used_at: now })
        .eq("code_hash", codeHash)
        .is("used_at", null)
        .gt("expires_at", now)
        .select("user_id")
        .maybeSingle();

      if (consumeError) throw consumeError;
      if (!pairing) {
        return json({ error: "That code is invalid, expired, or already used. Generate a new code in NexaTrade." }, 400);
      }

      const token = randomToken();
      const tokenHash = await hash(token);
      const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

      const { error: tokenError } = await admin
        .from("messages_device_tokens")
        .insert({
          token_hash: tokenHash,
          user_id: pairing.user_id,
          device_label: "Standalone Messages app",
          expires_at: expiresAt,
        });

      if (tokenError) throw tokenError;

      return json({
        access_token: token,
        expires_at: expiresAt,
        message: "Messages app paired successfully.",
      });
    }

    if (action === "push-subscription") {
      const authorization = req.headers.get("Authorization") || "";
      const token = authorization.replace(/^Bearer\s+/i, "");
      if (!token) return json({ error: "Messages app is not paired." }, 401);

      const tokenHash = await hash(token);
      const now = new Date().toISOString();
      const { data: device, error: deviceError } = await admin
        .from("messages_device_tokens")
        .select("user_id")
        .eq("token_hash", tokenHash)
        .is("revoked_at", null)
        .gt("expires_at", now)
        .maybeSingle();

      if (deviceError) throw deviceError;
      if (!device) return json({ error: "Pairing expired. Pair the Messages app again." }, 401);

      const subscription = parsePushSubscription(body.subscription);
      if (!subscription) return json({ error: "The phone returned an invalid push subscription." }, 400);

      const { data: existing, error: existingError } = await admin
        .from("nexatrade_push_subscriptions")
        .select("user_id")
        .eq("endpoint", subscription.endpoint)
        .maybeSingle();
      if (existingError) throw existingError;
      if (existing && existing.user_id !== device.user_id) {
        return json({ error: "This phone notification subscription belongs to another account." }, 409);
      }

      const { error: subscriptionError } = await admin
        .from("nexatrade_push_subscriptions")
        .upsert({
          endpoint: subscription.endpoint,
          user_id: device.user_id,
          subscription,
          updated_at: now,
        }, { onConflict: "endpoint" });
      if (subscriptionError) throw subscriptionError;

      const { error: lastUsedError } = await admin
        .from("messages_device_tokens")
        .update({ last_used_at: now })
        .eq("token_hash", tokenHash);
      if (lastUsedError) throw lastUsedError;

      return json({ ok: true, message: "Phone notifications enabled." });
    }

    if (action === "messages") {
      const authorization = req.headers.get("Authorization") || "";
      const token = authorization.replace(/^Bearer\s+/i, "");

      if (!token) return json({ error: "Messages app is not paired." }, 401);

      const tokenHash = await hash(token);
      const now = new Date().toISOString();

      const { data: device, error: deviceError } = await admin
        .from("messages_device_tokens")
        .select("user_id")
        .eq("token_hash", tokenHash)
        .is("revoked_at", null)
        .gt("expires_at", now)
        .maybeSingle();

      if (deviceError) throw deviceError;
      if (!device) return json({ error: "Pairing expired. Pair the Messages app again." }, 401);

      await admin
        .from("messages_device_tokens")
        .update({ last_used_at: now })
        .eq("token_hash", tokenHash);

      const { data: messages, error: messagesError } = await admin
        .from("nexatrade_withdrawal_messages")
        .select("id,phone,amount,currency,status,reference,transaction_id,sender,body,created_at")
        .eq("user_id", device.user_id)
        .order("created_at", { ascending: false })
        .limit(200);

      if (messagesError) throw messagesError;

      return json({ messages: messages || [] });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (error) {
    console.error("Messages pairing error:", error);
    return json({ error: "The Messages pairing request could not be completed." }, 500);
  }
});
