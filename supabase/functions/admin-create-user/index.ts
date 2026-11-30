// supabase/functions/admin-create-user/index.ts
// إنشاء مستخدم جديد للمنظومة — يتحقق من هوية المتصل وصلاحية admin_panel بنفسه قبل أي عملية إدارية.
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGIN = "https://mounirazzab-source.github.io"; // غيّره لو نقلت الموقع لدومين آخر
const cors = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// كل فشل يرجع JSON فيه "stage" عشان نعرف أي مرحلة فشلت (بدون طباعة أي مفتاح أو توكن)
const fail = (status: number, stage: string, message: string) => {
  console.error(`[admin-create-user] stage=${stage} status=${status} msg=${message}`);
  return json(status, { ok: false, stage, message });
};

// المتغيرات الحديثة قواميس JSON؛ نقرأ "default" ونرجع للأسماء القديمة لو وُجدت
function pickKey(dictVar: string, legacyVar: string): string {
  const raw = Deno.env.get(dictVar);
  if (raw) {
    try {
      const d = JSON.parse(raw);
      if (d && typeof d === "object" && typeof d.default === "string") return d.default;
    } catch (_) { /* نكمل للاحتياطي */ }
  }
  return Deno.env.get(legacyVar) ?? "";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail(405, "method", "POST only");

  // 1) البيئة
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const publishable = pickKey("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
  const secret = pickKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
  const missing = [!url && "SUPABASE_URL", !publishable && "publishable key", !secret && "secret key"].filter(Boolean);
  if (missing.length) return fail(500, "env", `missing: ${missing.join(", ")}`);

  // 2) هوية المتصل (نتحقق عبر خادم Auth نفسه، فلا نعتمد على نوع توقيع الـ JWT)
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return fail(401, "no_token", "Missing Authorization bearer token");

  const caller = createClient(url, publishable, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: u, error: ue } = await caller.auth.getUser(token);
  if (ue || !u?.user) return fail(401, "get_user", ue?.message ?? "invalid or expired session");

  // 3) صلاحية الأدمن (دالة hd_has_perm من schema.sql)
  const { data: isAdmin, error: pe } = await caller.rpc("hd_has_perm", { p: "admin_panel" });
  if (pe) return fail(500, "perm_rpc", pe.message);
  if (isAdmin !== true) return fail(403, "not_admin", "Admin permission required");

  // 4) المدخلات
  let body: any;
  try { body = await req.json(); } catch (_) { return fail(400, "body", "Invalid JSON body"); }
  const username = String(body?.username ?? "").trim().toLowerCase();
  const password = String(body?.password ?? "");
  const pd = body?.profileData;
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) return fail(400, "validate", "invalid username");
  if (password.length < 6 || password.length > 72) return fail(400, "validate", "password must be 6-72 chars");
  if (!pd || typeof pd !== "object" || Array.isArray(pd)) return fail(400, "validate", "profileData must be an object");
  const data = {
    name: String(pd.name ?? "").trim().slice(0, 100),
    role: String(pd.role ?? ""),
    roleLabel: String(pd.roleLabel ?? ""),
    facilityIds: Array.isArray(pd.facilityIds) ? pd.facilityIds.map(String) : [],
    permissions: Array.isArray(pd.permissions) ? pd.permissions.map(String) : [],
  };
  if (!data.name) return fail(400, "validate", "name is required");

  // 5) إنشاء الحساب (مفتاح secret يبقى داخل الدالة فقط)
  const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  const email = `${username}@${Deno.env.get("LOGIN_DOMAIN") ?? "helpdesk.local"}`;
  const { data: created, error: ce } = await admin.auth.admin.createUser({
    email, password, email_confirm: true, user_metadata: { username },
  });
  if (ce || !created?.user) {
    const msg = ce?.message ?? "createUser returned no user";
    return fail(/already|exists|registered/i.test(msg) ? 409 : 500, "create_user", msg);
  }

  // 6) الملف الشخصي — ولو فشل نحذف الحساب حتى لا يبقى حساب يتيم
  const { error: ie } = await admin.from("hd_profiles").insert({ id: created.user.id, username, data });
  if (ie) {
    const { error: de } = await admin.auth.admin.deleteUser(created.user.id);
    return fail(500, "insert_profile", `${ie.message} | ${de ? "rollback FAILED: " + de.message : "rolled back"}`);
  }

  return json(200, { ok: true, user_id: created.user.id, username });
});
