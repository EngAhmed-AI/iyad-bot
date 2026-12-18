// IYAD FOR EXCHANGE - always-on WhatsApp listener bot.
// Env: SERVER_URL, BOT_SECRET, OWNER_NUMBERS (comma separated, digits), PAIR_KEY (optional), PORT
import http from "node:http";
import makeWASocket, { initAuthCreds, BufferJSON, proto, Browsers, DisconnectReason, fetchLatestBaileysVersion } from "@whiskeysockets/baileys";

const SERVER = (process.env.SERVER_URL || "").replace(/\/$/, "");
const SECRET = process.env.BOT_SECRET || "";
const OWNERS = (process.env.OWNER_NUMBERS || "").split(",").map((s) => s.replace(/\D/g, "")).filter(Boolean);
const PAIR_KEY = process.env.PAIR_KEY || SECRET.slice(0, 12);
const PORT = Number(process.env.PORT || 10000);
if (!SERVER || !SECRET) { console.error("SERVER_URL and BOT_SECRET are required"); process.exit(1); }

const api = async (kind, body) => {
  const r = await fetch(`${SERVER}/api/bot?kind=${kind}`, {
    method: body === undefined ? "GET" : "PUT",
    headers: { "x-bot-secret": SECRET, "content-type": "application/json" },
    body,
  });
  if (!r.ok) throw new Error(`${kind} ${r.status}`);
  return body === undefined ? r.text() : null;
};

// ---------- auth state stored on the server ----------
const loadAuth = async () => {
  let data = {};
  try { data = JSON.parse(await api("auth"), BufferJSON.reviver) || {}; } catch (e) { console.log("auth load:", e.message); }
  const creds = data.creds || initAuthCreds();
  const keys = data.keys || {};
  let timer = null, saving = false, dirty = false;
  const flush = async () => {
    if (saving) { dirty = true; return; }
    saving = true;
    try { await api("auth", JSON.stringify({ creds, keys }, BufferJSON.replacer)); } catch (e) { console.log("auth save:", e.message); }
    saving = false;
    if (dirty) { dirty = false; touch(); }
  };
  const touch = () => { clearTimeout(timer); timer = setTimeout(flush, 3000); };
  const state = {
    creds,
    keys: {
      get: async (type, ids) => {
        const out = {};
        for (const id of ids) {
          let v = keys[type]?.[id];
          if (v && type === "app-state-sync-key") v = proto.Message.AppStateSyncKeyData.fromObject(v);
          if (v) out[id] = v;
        }
        return out;
      },
      set: async (data) => {
        for (const type in data) {
          keys[type] = keys[type] || {};
          for (const id in data[type]) { const v = data[type][id]; if (v) keys[type][id] = v; else delete keys[type][id]; }
        }
        touch();
      },
    },
  };
  const reset = async () => { for (const k of Object.keys(keys)) delete keys[k]; Object.assign(creds, initAuthCreds()); await flush(); };
  return { state, touch, flush, reset };
};

// ---------- admins state ----------
let admins = {}; // { [groupJid]: [phoneDigits] }
const loadAdmins = async () => { try { admins = JSON.parse(await api("state")).admins || {}; } catch { admins = {}; } };
const saveAdmins = () => api("state", JSON.stringify({ admins })).catch((e) => console.log("state save:", e.message));

const hebron = (d = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Hebron", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === "24" ? "00" : p.hour}:${p.minute}:${p.second}` };
};
const getSnapshot = async () => { try { return JSON.parse(await api("snapshot")); } catch { return {}; } };

// ---------- socket ----------
let sock = null, auth = null, starting = false, status = "starting", pairPhone = null, pairCode = null;
const imageCache = new Map(); // msg id -> message (group images)
const reacted = new Set();
const norm = (s) => (s || "").replace(/[\u064B-\u065F\u0640\u200f\u200e]/g, "").replace(/\s+/g, " ").trim();

const senderPhone = async (key) => {
  const cands = [key.participantPn, key.participantAlt, key.participant, key.fromMe ? sock?.user?.id : null].filter(Boolean);
  for (const c of cands) if (/@s\.whatsapp\.net$/.test(c) || /^\d+:?\d*@/.test(c) && !/@lid$/.test(c)) return c.split("@")[0].split(":")[0];
  const lid = cands.find((c) => /@lid$/.test(c));
  if (lid) { try { const pn = await sock.signalRepository.lidMapping.getPNForLID(lid); if (pn) return pn.split("@")[0].split(":")[0]; } catch {} }
  return null;
};
const isAllowed = (jid, phone) => !!phone && (OWNERS.includes(phone) || (admins[jid] || []).includes(phone));

const handleText = async (m) => {
  const jid = m.key.remoteJid;
  if (!jid?.endsWith("@g.us")) return;
  const msg = m.message || {};
  const text = msg.conversation || msg.extendedTextMessage?.text || "";
  const body = norm(text);
  if (m.message) { imageCache.set(m.key.id, m); if (imageCache.size > 1000) imageCache.delete(imageCache.keys().next().value); }
  if (!body) return;
  const isBind = /^ربط (?:ال)?مشرف(?: |$)/.test(body);
  const isRecon = /^مطابقه$|^مطابقة$/.test(body);
  if (!isBind && !isRecon) return;
  const phone = await senderPhone(m.key);
  if (isBind) {
    if (!isAllowed(jid, phone)) return;
    const reply = msg.extendedTextMessage?.contextInfo?.participant;
    let target = phone;
    if (reply) { target = await senderPhone({ participant: reply, remoteJid: jid }) || phone; }
    admins[jid] = Array.from(new Set([...(admins[jid] || []), target]));
    await saveAdmins();
    await sock.sendMessage(jid, { text: "تم الربط ✅" }, { quoted: m });
    return;
  }
  if (!isAllowed(jid, phone)) return;
  const snap = await getSnapshot();
  const g = snap.groups?.[jid];
  if (!g) { await sock.sendMessage(jid, { text: "هاد القروب مش مربوط بمكتب بالبرنامج ⚠️" }, { quoted: m }); return; }
  const { date, time } = hebron();
  let out = g.message;
  if (snap.dateTok) out = out.split(snap.dateTok).join(date);
  if (snap.timeTok) out = out.split(snap.timeTok).join(time);
  await sock.sendMessage(jid, { text: out });
};

const REPLIES = { "📌": "تم تسجيل الحركة ✏️", "♻️": "المعاملة جارية ♻️", "♻": "المعاملة جارية ♻️", "✅": "تمت المعاملة ✅", "✔️": "تمت المعاملة ✅", "❌": "المعاملة ملغية ❌" };
const handleReaction = async ({ key, reaction }) => {
  const jid = key.remoteJid;
  const text = REPLIES[reaction.text];
  if (!jid?.endsWith("@g.us") || !text) return;
  const rk = reaction.key || key;
  const phone = await senderPhone({ participant: rk.participant || key.participant, participantPn: rk.participantPn, participantAlt: rk.participantAlt, fromMe: rk.fromMe, remoteJid: jid });
  if (!isAllowed(jid, phone)) return;
  const id = `${key.id}:${text}`;
  if (reacted.has(id)) return;
  reacted.add(id); if (reacted.size > 2000) reacted.delete(reacted.values().next().value);
  const quoted = imageCache.get(key.id);
  await sock.sendMessage(jid, { text }, quoted ? { quoted } : undefined);
};

const silent = { level: "silent", trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child() { return silent; } };

const start = async () => {
  if (starting) return; starting = true;
  try {
    if (!auth) auth = await loadAuth();
    await loadAdmins();
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
    sock = makeWASocket({ version, auth: auth.state, logger: silent, browser: Browsers.macOS("Chrome"), markOnlineOnConnect: false, syncFullHistory: false, printQRInTerminal: false });
    sock.ev.on("creds.update", auth.touch);
    sock.ev.on("messages.upsert", ({ messages }) => { for (const m of messages) handleText(m).catch((e) => console.log("msg:", e.message)); });
    sock.ev.on("messages.reaction", (rs) => { for (const r of rs) handleReaction(r).catch((e) => console.log("react:", e.message)); });
    sock.ev.on("connection.update", async (u) => {
      if (u.connection === "open") { status = "connected"; pairCode = null; console.log("connected as", sock.user?.id); auth.flush(); }
      if (u.connection === "close") {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        status = "closed";
        console.log("closed", code);
        starting = false;
        if (code === DisconnectReason.loggedOut) { await auth.reset(); status = "logged_out"; auth = null; }
        setTimeout(start, code === DisconnectReason.restartRequired ? 500 : 5000);
      }
    });
    if (!sock.authState.creds.registered && pairPhone) {
      const phone = pairPhone; pairPhone = null;
      setTimeout(async () => { try { pairCode = await sock.requestPairingCode(phone); status = "pairing"; console.log("pairing code ready"); } catch (e) { console.log("pair:", e.message); } }, 3000);
    }
  } catch (e) { console.log("start:", e.message); starting = false; setTimeout(start, 8000); }
};

// ---------- http (health + pairing page) ----------
const page = (inner) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><body dir=rtl style="font-family:sans-serif;max-width:420px;margin:40px auto;padding:0 16px;text-align:center">${inner}</body>`;
http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/health") { res.writeHead(200, { "content-type": "text/plain" }); return res.end(`ok ${status}`); }
  if (u.pathname === "/pair") {
    if (u.searchParams.get("key") !== PAIR_KEY) { res.writeHead(403); return res.end("forbidden"); }
    const phone = (u.searchParams.get("phone") || "").replace(/\D/g, "");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (status === "connected") return res.end(page("<h2>✅ البوت مربوط وشغال</h2>"));
    if (phone && !pairCode && sock && !sock.authState.creds.registered) {
      try { pairCode = await sock.requestPairingCode(phone); status = "pairing"; } catch (e) { return res.end(page(`<p>خطأ: ${e.message}</p><p><a href="">جرب مرة تانية</a></p>`)); }
    }
    if (pairCode) return res.end(page(`<h2>كود الربط</h2><div style="font-size:36px;letter-spacing:6px;font-weight:bold;direction:ltr">${pairCode.match(/.{1,4}/g).join("-")}</div><p>واتساب ← الأجهزة المرتبطة ← ربط برقم الهاتف ← دخّل الكود بسرعة</p>`));
    return res.end(page(`<h2>ربط البوت</h2><form><input type=hidden name=key value="${PAIR_KEY}"><input name=phone placeholder="972592331778" style="padding:10px;width:100%;box-sizing:border-box;direction:ltr"><br><br><button style="padding:10px 20px">اطلب الكود</button></form>`));
  }
  res.writeHead(404); res.end("not found");
}).listen(PORT, () => console.log("listening", PORT));

// keep Render free instance awake: inbound traffic via the public URL
const self = process.env.RENDER_EXTERNAL_URL;
if (self) setInterval(() => fetch(`${self}/health`).catch(() => {}), 10 * 60 * 1000);

start();
