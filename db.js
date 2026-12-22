// Live database access for the bot: signs in as a normal workspace member (BOT_USER / BOT_PASS) and reads
// the rows at the moment a reconciliation is requested, so the answer can never be older than the database.
import { createClient } from "@supabase/supabase-js";
import { buildSnapshot } from "./recon-core.mjs";

const URL_ = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY || "";
const USER = (process.env.BOT_USER || "").trim().toLowerCase();
const PASS = process.env.BOT_PASS || "";
export const dbConfigured = Boolean(URL_ && KEY && USER && PASS);

const sb = dbConfigured ? createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: true } }) : null;
export const dbState = { ok: false, at: 0, offices: 0, transactions: 0, error: dbConfigured ? "not tried yet" : "BOT_USER / BOT_PASS / SUPABASE_* missing" };

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timeout`)), ms))]);
let workspaceId = null;
let loginInFlight = null;

async function login() {
  if (!loginInFlight) {
    loginInFlight = (async () => {
      const { error } = await withTimeout(sb.auth.signInWithPassword({ email: `${USER}@sarraf.app`, password: PASS }), 15000, "login");
      if (error) throw new Error(`login: ${error.message}`);
      workspaceId = null;
    })().finally(() => { loginInFlight = null; });
  }
  return loginInFlight;
}
async function ensureSession() {
  const { data } = await sb.auth.getSession();
  if (!data.session) await login();
}

// PostgREST returns at most 1000 rows per request: page until the table is complete.
async function readAll(table, order) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    let q = sb.from(table).select("payload");
    if (order) q = q.order(order);
    const { data, error } = await withTimeout(q.range(from, from + 999), 20000, table);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...data.map((r) => r.payload));
    if (data.length < 1000) break;
  }
  return out;
}

async function fetchOnce() {
  await ensureSession();
  const { data: s } = await sb.auth.getSession();
  const uid = s.session.user.id;
  if (!workspaceId) {
    const { data, error } = await withTimeout(sb.from("members").select("workspace_id").eq("user_id", uid).maybeSingle(), 15000, "members");
    if (error) throw new Error(`members: ${error.message}`);
    if (!data) throw new Error("bot account is not a member of the workspace (create it with the invite code)");
    workspaceId = data.workspace_id;
  }
  const [st, offices, transactions] = await Promise.all([
    withTimeout(sb.from("settings").select("last_values,message").eq("workspace_id", workspaceId).maybeSingle(), 15000, "settings"),
    readAll("offices"),
    readAll("transactions", "ts"),
  ]);
  if (st.error) throw new Error(`settings: ${st.error.message}`);
  if (!st.data) throw new Error("settings row missing");
  return { settings: st.data, offices, transactions };
}

/** Fresh snapshot built from the live database. Throws if it cannot be read (the caller stays silent). */
export async function liveSnapshot() {
  if (!dbConfigured) throw new Error(dbState.error);
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = await fetchOnce();
      Object.assign(dbState, { ok: true, at: Date.now(), offices: raw.offices.length, transactions: raw.transactions.length, error: "" });
      return buildSnapshot(raw);
    } catch (e) {
      lastErr = e;
      workspaceId = null;
      try { await sb.auth.signOut({ scope: "local" }); } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  Object.assign(dbState, { ok: false, error: String(lastErr?.message || lastErr).slice(0, 200) });
  throw lastErr;
}
