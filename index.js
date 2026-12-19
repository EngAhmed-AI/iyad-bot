// IYAD FOR EXCHANGE - always-on WhatsApp listener bot.
// Env: SERVER_URL, BOT_SECRET, OWNER_NUMBERS (comma separated, digits), PAIR_KEY (optional), PORT
import http from "node:http";
import fs from "node:fs/promises";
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

// ---------- reconciliation image card (SVG -> PNG) ----------
const FONT_BASE = "https://raw.githubusercontent.com/google/fonts/main/ofl/tajawal/";
const fontFiles = {};
const loadFonts = async () => {
  for (const f of ["Tajawal-Medium", "Tajawal-Bold", "Tajawal-ExtraBold"]) {
    if (fontFiles[f]) continue;
    const path = `/tmp/${f}.ttf`;
    try { await fs.access(path); } catch { const r = await fetch(`${FONT_BASE}${f}.ttf`); if (!r.ok) throw new Error(`font ${f} ${r.status}`); await fs.writeFile(path, Buffer.from(await r.arrayBuffer())); }
    fontFiles[f] = path;
  }
  return Object.values(fontFiles);
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const NAVY = "#0b2a6b", GOLD = "#c9a24a";
let logoUri = null;
const getLogo = async () => {
  if (logoUri !== null) return logoUri;
  try { logoUri = "data:image/png;base64," + (await fs.readFile(new URL("./logo.png", import.meta.url))).toString("base64"); } catch { logoUri = ""; }
  return logoUri;
};

const buildCardSvg = (card, date, time, logo) => {
  const W = 1080;
  const lines = (card.lines && card.lines.length ? card.lines : [{ bal: 0, amount: "0.00", label: "" }]).slice(0, 6);
  const rowH = lines.length === 1 ? 230 : 178;
  const mainH = 150 + lines.length * rowH + 20;
  const mainY = 330;
  const noteY = mainY + mainH + 40;
  const footY = noteY + 190;
  const H = footY + 400;
  const dateTxt = date.replace(/-/g, "/");
  const logoImg = (x, y, s) => logo ? `<image href="${logo}" x="${x}" y="${y}" width="${s}" height="${s}"/>` : `<text x="${x + s / 2}" y="${y + s * 0.65}" font-family="Tajawal" font-weight="800" font-size="${s * 0.45}" fill="${NAVY}" text-anchor="middle">IF</text>`;
  const rows = lines.map((l, i) => {
    const top = mainY + 130 + i * rowH;
    const single = lines.length === 1;
    const h = rowH - 24;
    const zero = Math.abs(l.bal) < 0.005;
    const col = zero ? "#6b7385" : l.bal > 0 ? "#c62828" : "#1b8a3a";
    const soft = zero ? "#f1f3f7" : l.bal > 0 ? "#fdeeee" : "#eaf7ee";
    const word = zero ? "مطابقة كاملة" : l.bal > 0 ? "عليكم" : "لكم";
    const cy = top + h / 2;
    const big = single ? 104 : 78;
    return `
    <rect x="95" y="${top}" width="890" height="${h}" rx="30" fill="${soft}" stroke="${col}" stroke-opacity="0.25" stroke-width="2"/>
    <rect x="955" y="${top + 22}" width="8" height="${h - 44}" rx="4" fill="${col}"/>
    <text x="925" y="${cy - (single ? 14 : 6)}" font-family="Tajawal" font-weight="800" font-size="${single ? 46 : 40}" fill="${NAVY}" text-anchor="end" direction="rtl">${esc(l.label)}</text>
    <text x="925" y="${cy + (single ? 44 : 36)}" font-family="Tajawal" font-weight="700" font-size="30" fill="${col}" text-anchor="end" direction="rtl">${word}</text>
    <text x="520" y="${cy + big * 0.34}" font-family="Tajawal" font-weight="800" font-size="${big}" fill="${NAVY}" text-anchor="middle">${esc(l.amount)}</text>
    <circle cx="190" cy="${cy}" r="${single ? 46 : 38}" fill="${col}"/>
    <path d="${zero ? `M${190 - 18} ${cy}h36` : l.bal > 0 ? `M${190 - 16} ${cy - 8}l16 18 16 -18` : `M${190 - 16} ${cy + 8}l16 -18 16 18`}" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eaf0fb"/><stop offset="1" stop-color="#f8faff"/></linearGradient>
    <linearGradient id="navy" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b2a6b"/><stop offset="1" stop-color="#1c4fb0"/></linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#a8812c"/><stop offset="0.5" stop-color="#e8c873"/><stop offset="1" stop-color="#a8812c"/></linearGradient>
    <filter id="sh" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="8" stdDeviation="12" flood-color="#0b2a6b" flood-opacity="0.15"/></filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <path d="M0 0H${W}V150C800 250 520 120 0 230Z" fill="url(#navy)" opacity="0.95"/>
  <path d="M0 220C420 110 720 250 ${W} 120" fill="none" stroke="url(#gold)" stroke-width="7"/>
  <path d="M0 ${H - 190}C300 ${H - 120} 600 ${H - 260} ${W} ${H - 150}V${H}H0Z" fill="url(#navy)"/>
  <path d="M0 ${H - 205}C300 ${H - 135} 600 ${H - 275} ${W} ${H - 165}" fill="none" stroke="url(#gold)" stroke-width="7"/>

  <!-- header -->
  <rect x="650" y="62" width="370" height="150" rx="34" fill="#fff" filter="url(#sh)"/>
  <text x="975" y="128" font-family="Tajawal" font-weight="800" font-size="56" fill="${NAVY}" text-anchor="end" direction="rtl">${esc(card.officeName)}</text>
  <text x="975" y="180" font-family="Tajawal" font-weight="500" font-size="28" fill="#5b6478" text-anchor="end" direction="rtl">التاريخ: ${dateTxt}  ${time.slice(0, 5)}</text>
  <circle cx="150" cy="135" r="76" fill="#fff" stroke="url(#gold)" stroke-width="6"/>
  ${logoImg(84, 69, 132)}
  <text x="250" y="118" font-family="Tajawal" font-weight="800" font-size="40" fill="#fff" direction="rtl">${esc(card.brandShort || "مكتب إياد للصرافة")}</text>
  <text x="250" y="170" font-family="Tajawal" font-weight="500" font-size="30" fill="#f2d88a" direction="rtl">${esc(card.brandSub || "IYAD FOR EXCHANGE")}</text>

  <!-- main card -->
  <rect x="60" y="${mainY}" width="960" height="${mainH}" rx="40" fill="#fff" filter="url(#sh)"/>
  <rect x="60" y="${mainY}" width="960" height="${mainH}" rx="40" fill="none" stroke="#dbe3f3" stroke-width="2"/>
  <text x="900" y="${mainY + 90}" font-family="Tajawal" font-weight="800" font-size="46" fill="${NAVY}" text-anchor="end" direction="rtl">${esc(card.title || "صافي الرصيد الحالي المقيد لدينا")}</text>
  ${rows}

  <!-- notice -->
  <rect x="60" y="${noteY}" width="960" height="150" rx="75" fill="#eaf1fd" stroke="#cdd9f0" stroke-width="2"/>
  <circle cx="965" cy="${noteY + 75}" r="34" fill="${NAVY}"/>
  <text x="965" y="${noteY + 90}" font-family="Tajawal" font-weight="800" font-size="44" fill="#fff" text-anchor="middle">i</text>
  <rect x="918" y="${noteY + 35}" width="4" height="80" fill="${GOLD}"/>
  <text x="890" y="${noteY + 68}" font-family="Tajawal" font-weight="500" font-size="31" fill="#1f2a44" text-anchor="end" direction="rtl">${esc(card.note1)}</text>
  <text x="890" y="${noteY + 115}" font-family="Tajawal" font-weight="500" font-size="31" fill="#1f2a44" text-anchor="end" direction="rtl">${esc(card.note2)}</text>

  <!-- footer -->
  <text x="100" y="${footY + 40}" font-family="Tajawal" font-weight="800" font-size="52" fill="${NAVY}" direction="rtl" text-anchor="start">${esc(card.brandShort || "مكتب إياد للصرافة")}</text>
  <text x="100" y="${footY + 98}" font-family="Tajawal" font-weight="800" font-size="38" fill="${GOLD}" direction="rtl" text-anchor="start">توقيع معتمد</text>
  <circle cx="900" cy="${footY + 130}" r="128" fill="#fff" stroke="${NAVY}" stroke-width="5"/>
  <circle cx="900" cy="${footY + 130}" r="112" fill="none" stroke="url(#gold)" stroke-width="5"/>
  ${logoImg(840, footY + 12, 120)}
  <text x="900" y="${footY + 170}" font-family="Tajawal" font-weight="800" font-size="30" fill="${NAVY}" text-anchor="middle" direction="rtl">مكتب إياد</text>
  ${[0, 1, 2, 3, 4].map((i) => { const x = 836 + i * 32, y = footY + 196; return `<polygon transform="translate(${x} ${y})" points="0,-14 4,-4 15,-4 6,3 9,14 0,7 -9,14 -6,3 -15,-4 -4,-4" fill="${GOLD}"/>`; }).join("")}
  <text x="540" y="${H - 78}" font-family="Tajawal" font-weight="700" font-size="34" fill="#f2d88a" text-anchor="middle" direction="rtl">${esc(card.slogan || "ثقتكم مسؤوليتنا")}</text>
  <text x="540" y="${H - 34}" font-family="Tajawal" font-weight="500" font-size="24" fill="#fff" text-anchor="middle">© ${date.slice(0, 4)} IYAD FOR EXCHANGE</text>
</svg>`;
};

const renderCard = async (card, date, time) => {
  const { Resvg } = await import("@resvg/resvg-js");
  const fontFiles = await loadFonts();
  const svg = buildCardSvg(card, date, time, await getLogo());
  return new Resvg(svg, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "Tajawal" }, fitTo: { mode: "width", value: 1080 } }).render().asPng();
};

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
  if (g.card) {
    try {
      const png = await renderCard(g.card, date, time);
      const cap = (g.card.lines || []).map((l) => `${l.bal > 0 ? "عليكم" : l.bal < 0 ? "لكم" : "خالص"}: ${l.amount} ${l.label}`).join("\n");
      await sock.sendMessage(jid, { image: png, caption: `*${g.card.officeName}*\n${cap}\n${date} ${time.slice(0, 5)}` });
      return;
    } catch (e) { console.log("card:", e.message); }
  }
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
