// Supabase Edge Function: admin-create-user
// Deploy with Supabase server-managed secrets. Never expose the service-role key in the browser.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const publishableKeysRaw = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
  const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
  const authHeader = req.headers.get("Authorization");
  if (!url || !anonKey || !serviceKey || !authHeader) return json({ error: "Server configuration or authorization missing" }, 401);

  try {
    const caller = createClient(url, publishableKey, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: { user }, error: userError } = await caller.auth.getUser();
    if (userError || !user) return json({ error: "Unauthorized" }, 401);
    const { data: allowed, error: permissionError } = await caller.rpc("hd_has_perm", { p: "admin_panel" });
    if (permissionError || allowed !== true) return json({ error: "Not allowed" }, 403);

    const body = await req.json();
    const username = String(body.username || "").trim().toLowerCase();
    const password = String(body.password || "");
    const profileData = body.profileData;
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) return json({ error: "Invalid username" }, 400);
    if (password.length < 6 || password.length > 72) return json({ error: "Password must be 6 to 72 characters" }, 400);
    if (!profileData || typeof profileData !== "object" || Array.isArray(profileData)) return json({ error: "Invalid profile data" }, 400);

    const admin = createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: `${username}@helpdesk.local`, password, email_confirm: true, user_metadata: { username },
    });
    if (createError) return json({ error: createError.message }, 400);
    if (!created.user) return json({ error: "User creation failed" }, 500);

    const { error: profileError } = await admin.from("hd_profiles").insert({
      id: created.user.id, username, data: profileData,
    });
    if (profileError) {
      await admin.auth.admin.deleteUser(created.user.id);
      return json({ error: `Profile creation failed; auth user rolled back: ${profileError.message}` }, 400);
    }
    return json({ user_id: created.user.id });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unexpected error" }, 500);
  }
});
