// IYAD FOR EXCHANGE - always-on WhatsApp listener bot.
// Env: SERVER_URL, BOT_SECRET, OWNER_NUMBERS (comma separated, digits), PAIR_KEY (optional), PORT
import http from "node:http";
import crypto from "node:crypto";
import { createClient as createRedis } from "redis";
import fs from "node:fs/promises";
import { liveSnapshot, dbState, dbConfigured } from "./db.js";
import { renderStatementPdf } from "./statement-pdf.mjs";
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

// ---------- storage: local disk first (no limits), rare best-effort backup to the server ----------
const DATA = "/tmp/iyad-data";
await fs.mkdir(DATA, { recursive: true }).catch(() => {});
// Render Key Value (Redis): survives bot restarts/redeploys, no operation limits.
let kv = null;
if (process.env.REDIS_URL) {
  kv = createRedis({ url: process.env.REDIS_URL, socket: { reconnectStrategy: (n) => Math.min(n * 500, 5000) } });
  kv.on("error", (e) => console.log("redis:", e.message));
  kv.connect().then(() => console.log("redis connected")).catch((e) => console.log("redis connect:", e.message));
}
const kvGet = async (name) => { try { return kv?.isReady ? await kv.get(`iyad:${name}`) : null; } catch { return null; } };
const kvSet = async (name, text) => { try { if (kv?.isReady) await kv.set(`iyad:${name}`, text); } catch (e) { console.log("redis save:", e.message); } };
const readLocal = async (name) => { try { return await fs.readFile(`${DATA}/${name}.json`, "utf8"); } catch { return null; } };
const writeLocal = async (name, text) => { await fs.writeFile(`${DATA}/${name}.json`, text).catch((e) => console.log("local save:", e.message)); await kvSet(name, text); };
const remoteDirty = { add: (k) => { if (!kv) remoteSet.add(k); }, delete: (k) => remoteSet.delete(k), [Symbol.iterator]: () => remoteSet[Symbol.iterator]() };
const remoteSet = new Set();
const BACKUP_MS = 30 * 60 * 1000;
let backupFns = {};
const backupNow = async () => {
  for (const kind of [...remoteDirty]) {
    try { await api(kind, await backupFns[kind]()); remoteDirty.delete(kind); } catch (e) { console.log("backup", kind, e.message); }
  }
};
setInterval(() => { backupNow().catch(() => {}); }, BACKUP_MS);
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { backupNow().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 8000); });

const loadAuth = async () => {
  let data = {};
  const local = await readLocal("auth");
  if (local) { try { data = JSON.parse(local, BufferJSON.reviver) || {}; console.log("auth: restored from local disk"); } catch { /* ignore */ } }
  else {
    // wait briefly for redis to connect after a fresh start
    for (let i = 0; i < 20 && kv && !kv.isReady; i++) await new Promise((r) => setTimeout(r, 250));
    const fromKv = await kvGet("auth");
    if (fromKv) { try { data = JSON.parse(fromKv, BufferJSON.reviver) || {}; console.log("auth: restored from redis"); } catch { /* ignore */ } }
    else { try { data = JSON.parse(await api("auth"), BufferJSON.reviver) || {}; if (data.creds) console.log("auth: restored from server backup"); } catch (e) { console.log("auth load:", e.message); } }
  }
  const creds = data.creds || initAuthCreds();
  const keys = data.keys || {};
  let timer = null;
  const serialize = () => JSON.stringify({ creds, keys }, BufferJSON.replacer);
  backupFns.auth = async () => serialize();
  const flush = async () => { await writeLocal("auth", serialize()); remoteDirty.add("auth"); };
  const touch = () => { clearTimeout(timer); timer = setTimeout(flush, 1500); };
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
backupFns.state = async () => JSON.stringify({ admins });
const loadAdmins = async () => {
  const local = await readLocal("state");
  if (local) { try { admins = JSON.parse(local).admins || {}; return; } catch { /* ignore */ } }
  const k = await kvGet("state"); if (k) { try { admins = JSON.parse(k).admins || {}; return; } catch { /* ignore */ } }
  try { admins = JSON.parse(await api("state")).admins || {}; } catch { admins = {}; }
};
const saveAdmins = async () => { await writeLocal("state", JSON.stringify({ admins })); remoteDirty.add("state"); };

// ---------- snapshot pushed by the app (kept in memory + local disk) ----------
let snapMem = null;
backupFns.snapshot = async () => JSON.stringify(snapMem || {});
const setSnapshot = async (text) => { snapMem = JSON.parse(text); await writeLocal("snapshot", text); remoteDirty.add("snapshot"); };

const hebron = (d = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Hebron", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === "24" ? "00" : p.hour}:${p.minute}:${p.second}` };
};
// The reconciliation is always built from the LIVE database at request time (never from an old copy).
// The snapshot pushed by the app is no longer used for answers; it is only kept for backward compatibility.
const getSnapshot = async () => {
  try { return await liveSnapshot(); }
  catch (e) { console.log("live data unavailable:", e.message); return { _failed: true }; }
};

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
  const W = 1024;
  const lines = (card.lines && card.lines.length ? card.lines : [{ bal: 0, amount: "0.00", label: "" }]).slice(0, 6);
  const n = lines.length;
  const withWallet = n <= 2;
  const rowH = n === 1 ? 300 : n === 2 ? 270 : 210;
  const cardY = 380;
  const cardH = 140 + n * rowH + 10;
  const noteY = cardY + cardH + 45;
  const H = Math.max(1536, noteY + 140 + 420);
  const dateTxt = date.replace(/-/g, "/");
  const name = String(card.officeName || "");
  const nameSize = name.length > 14 ? 26 : name.length > 9 ? 32 : 38;
  const isPal = /^\s*فلسطين/.test(name);
  const flag = isPal
    ? `<clipPath id="fl"><rect x="68" y="150" width="56" height="40" rx="6"/></clipPath>
       <g clip-path="url(#fl)"><rect x="68" y="150" width="56" height="13.4" fill="#111"/><rect x="68" y="163.4" width="56" height="13.4" fill="#fff"/><rect x="68" y="176.8" width="56" height="13.4" fill="#1e8a3c"/><path d="M68 150L93 170 68 190z" fill="#d32f2f"/></g>`
    : `<rect x="72" y="152" width="48" height="36" rx="8" fill="${NAVY}"/><rect x="82" y="161" width="9" height="9" fill="#f2d88a"/><rect x="101" y="161" width="9" height="9" fill="#f2d88a"/><rect x="82" y="175" width="28" height="7" fill="#f2d88a"/>`;
  const logoImg = (x, y, w, h) => logo ? `<image href="${logo}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet"/>` : `<text x="${x + w / 2}" y="${y + h * 0.65}" font-family="Tajawal" font-weight="800" font-size="${h * 0.45}" fill="${NAVY}" text-anchor="middle">IF</text>`;
  const rowX0 = withWallet ? 450 : 70, rowX1 = 975;
  const rows = lines.map((l, i) => {
    const top = cardY + 130 + i * rowH;
    const zero = Math.abs(l.bal) < 0.005;
    const grn = "#1b9a3e", red = "#c62828";
    const col = zero ? grn : l.bal > 0 ? red : grn;
    const word = zero ? "تمت المطابقة بنجاح" : l.bal > 0 ? "عليكم" : "لكم";
    const cx = (rowX0 + rowX1) / 2;
    const amt = n === 1 ? 104 : n === 2 ? 86 : 70;
    const pillH = n <= 2 ? 84 : 70;
    const amtY = top + (n <= 2 ? 40 : 30) + amt * 0.9;
    const pillY = amtY + 28;
    const icon = zero
      ? `<path d="M${rowX1 - 63} ${pillY + pillH / 2}l11 12 21 -24" fill="none" stroke="${col}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`
      : l.bal > 0
        ? `<path d="M${rowX1 - 64} ${pillY + pillH / 2 - 8}l12 14 12 -14" fill="none" stroke="${col}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`
        : `<path d="M${rowX1 - 64} ${pillY + pillH / 2 + 8}l12 -14 12 14" fill="none" stroke="${col}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`;
    const pw = rowX1 - rowX0 - 40;
    return `
    <text x="${rowX1 - 20}" y="${top + 8}" font-family="Tajawal" font-weight="800" font-size="40" fill="#5b6478" text-anchor="end" direction="rtl">${esc(l.label)}</text>
    <text x="${cx - 4}" y="${amtY}" font-family="Tajawal" font-weight="800" font-size="${amt}" fill="${NAVY}" text-anchor="middle">${esc(l.amount)}</text>
    <path d="M${rowX0 + 12} ${amtY - amt * 0.55}l-22 22 22 22" fill="none" stroke="${GOLD}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" transform="translate(10 0)"/>
    <path d="M${rowX1 - 12} ${amtY - amt * 0.55}l22 22 -22 22" fill="none" stroke="${GOLD}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" transform="translate(-34 0)"/>
    <rect x="${rowX0 + 20}" y="${pillY}" width="${pw}" height="${pillH}" rx="${pillH / 2}" fill="${col}"/>
    <circle cx="${rowX1 - 52}" cy="${pillY + pillH / 2}" r="${pillH * 0.33}" fill="#fff"/>
    ${icon}
    <text x="${rowX0 + 20 + pw / 2 - 20}" y="${pillY + pillH / 2 + 14}" font-family="Tajawal" font-weight="800" font-size="40" fill="#fff" text-anchor="middle" direction="rtl">${word}</text>`;
  }).join("");
  const wy = cardY + cardH / 2;
  const wallet = !withWallet ? "" : `
  <g transform="translate(${60 + 150} ${wy + 10})">
    <ellipse cx="0" cy="150" rx="150" ry="34" fill="#dfe8f7"/><ellipse cx="0" cy="138" rx="128" ry="26" fill="#fff" stroke="url(#gold)" stroke-width="4"/>
    <circle cx="0" cy="-5" r="150" fill="none" stroke="url(#gold)" stroke-width="5" stroke-dasharray="620 400" transform="rotate(-70)"/>
    <path d="M-95 -55l150 -40a14 14 0 0 1 17 10l8 28z" fill="#2a56b8"/>
    <path d="M-100 -30l175 -34a14 14 0 0 1 17 11l10 40z" fill="#1c3f95"/>
    <rect x="-125" y="-40" width="250" height="170" rx="30" fill="url(#navy)"/>
    <rect x="-112" y="-27" width="224" height="144" rx="22" fill="none" stroke="#6f93de" stroke-width="2.5" stroke-dasharray="7 6"/>
    <path d="M-60 40l32 34 70 -80" fill="none" stroke="url(#gold)" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="62" y="12" width="72" height="62" rx="20" fill="#16378a"/><circle cx="98" cy="43" r="11" fill="#e8c873" stroke="#a8812c" stroke-width="3"/>
    <circle cx="102" cy="122" r="46" fill="#2fae4c" stroke="#fff" stroke-width="6"/>
    <path d="M80 122l16 17 30 -35" fill="none" stroke="#fff" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M-150 -70l6 18 18 6 -18 6 -6 18 -6 -18 -18 -6 18 -6z" fill="${GOLD}"/>
    <path d="M150 62l5 14 14 5 -14 5 -5 14 -5 -14 -14 -5 14 -5z" fill="${GOLD}"/>
  </g>`;
  const dots = (x0, y0, cols, rowsN, step, flip) => {
    let s = "";
    for (let r = 0; r < rowsN; r++) for (let c = 0; c < cols; c++) {
      const k = (cols - c) / cols; const rad = Math.max(0.6, 3.6 * k * (1 - r / rowsN));
      s += `<circle cx="${x0 + (flip ? -1 : 1) * c * step}" cy="${y0 + r * step}" r="${rad.toFixed(1)}" fill="#4f7fd6" opacity="0.55"/>`;
    }
    return s;
  };
  const by = H - 330;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e6eefb"/><stop offset="0.5" stop-color="#f5f8ff"/><stop offset="1" stop-color="#dfe9fa"/></linearGradient>
    <linearGradient id="navy" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b2a6b"/><stop offset="1" stop-color="#2358b8"/></linearGradient>
    <linearGradient id="navy2" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0a2360"/><stop offset="1" stop-color="#164a9e"/></linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#a8812c"/><stop offset="0.5" stop-color="#f0d48a"/><stop offset="1" stop-color="#a8812c"/></linearGradient>
    <filter id="sh" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="8" stdDeviation="12" flood-color="#0b2a6b" flood-opacity="0.14"/></filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <!-- top waves -->
  <path d="M0 0H${W}V24C760 30 560 130 330 104C200 90 90 70 0 150Z" fill="url(#navy2)"/>
  <path d="M0 150C90 70 200 90 330 104C560 130 760 30 ${W} 24" fill="none" stroke="url(#gold)" stroke-width="9"/>
  <path d="M0 168C120 100 220 120 340 126C560 150 780 60 ${W} 52" fill="none" stroke="url(#gold)" stroke-width="3" opacity="0.7"/>
  ${dots(W - 20, 300, 14, 7, 18, true)}
  <!-- header -->
  <rect x="55" y="130" width="300" height="150" rx="36" fill="#fff" filter="url(#sh)"/>
  ${flag}
  <text x="325" y="190" font-family="Tajawal" font-weight="800" font-size="${nameSize}" fill="${NAVY}" text-anchor="end" direction="rtl">${esc(name)}</text>
  <rect x="72" y="214" width="38" height="38" rx="7" fill="none" stroke="${GOLD}" stroke-width="4"/><path d="M72 228h38" stroke="${GOLD}" stroke-width="4"/><path d="M82 208v10M100 208v10" stroke="${GOLD}" stroke-width="4" stroke-linecap="round"/>
  <text x="325" y="250" font-family="Tajawal" font-weight="700" font-size="34" fill="${NAVY}" text-anchor="end">${dateTxt}</text>
  <text x="325" y="272" font-family="Tajawal" font-weight="500" font-size="20" fill="#7a8397" text-anchor="end" opacity="0">${time.slice(0, 5)}</text>
  ${logoImg(505, 128, 118, 146)}
  <rect x="648" y="150" width="3" height="110" fill="${GOLD}"/>
  <text x="990" y="205" font-family="Tajawal" font-weight="800" font-size="35" fill="${NAVY}" text-anchor="end">IYAD-FOR-EXCHANGE</text>
  <text x="990" y="255" font-family="Tajawal" font-weight="700" font-size="27" fill="#b4881f" text-anchor="end" direction="rtl">إياد للصرافة والحوالات المالية</text>

  <!-- main card -->
  <rect x="35" y="${cardY}" width="954" height="${cardH}" rx="48" fill="#f8faff" filter="url(#sh)"/>
  <rect x="35" y="${cardY}" width="954" height="${cardH}" rx="48" fill="none" stroke="#d3def3" stroke-width="2.5"/>
  <text x="940" y="${cardY + 92}" font-family="Tajawal" font-weight="800" font-size="56" fill="${NAVY}" text-anchor="end" direction="rtl">${esc(card.title || "مطابقة تنفيذ التحويل")}</text>
  ${wallet}
  ${rows}

  <!-- notice -->
  <rect x="35" y="${noteY}" width="954" height="140" rx="70" fill="#eef3fd" stroke="#c9d7f0" stroke-width="2.5" filter="url(#sh)"/>
  <circle cx="925" cy="${noteY + 70}" r="40" fill="url(#navy)"/>
  <text x="925" y="${noteY + 87}" font-family="Tajawal" font-weight="800" font-size="52" fill="#fff" text-anchor="middle" font-style="italic">i</text>
  <rect x="868" y="${noteY + 32}" width="3" height="76" fill="${GOLD}"/>
  <text x="840" y="${noteY + 84}" font-family="Tajawal" font-weight="700" font-size="32" fill="#14224a" text-anchor="end" direction="rtl">${esc(card.note || "يرجى مراجعة رصيدك وبيانات التحويل خلال 24 ساعة")}</text>

  <!-- bottom waves -->
  ${dots(30, by - 80, 14, 7, 18, false)}
  <path d="M0 ${by + 40}C220 ${by - 60} 480 ${by + 90} ${W} ${by - 90}V${H}H0Z" fill="#cfdcf4" opacity="0.7"/>
  <path d="M0 ${by + 130}C260 ${by + 20} 560 ${by + 190} ${W} ${by + 10}V${H}H0Z" fill="url(#navy2)"/>
  <path d="M0 ${by + 118}C260 ${by + 8} 560 ${by + 178} ${W} ${by - 2}" fill="none" stroke="url(#gold)" stroke-width="10"/>
  <path d="M0 ${by + 90}C260 ${by - 20} 560 ${by + 150} ${W} ${by - 30}" fill="none" stroke="url(#gold)" stroke-width="3" opacity="0.7"/>
  <path d="M0 ${by + 230}C300 ${by + 150} 620 ${by + 260} ${W} ${by + 120}V${H}H0Z" fill="#071b4d"/>
  <text x="512" y="${H - 50}" font-family="Tajawal" font-weight="500" font-size="26" fill="#9db5e8" text-anchor="middle">© ${date.slice(0, 4)} IYAD FOR EXCHANGE  ·  ${time.slice(0, 5)}</text>
</svg>`;
};

const renderCard = async (card, date, time) => {
  const { Resvg } = await import("@resvg/resvg-js");
  const fontFiles = await loadFonts();
  const svg = buildCardSvg(card, date, time, await getLogo());
  return new Resvg(svg, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "Tajawal" }, fitTo: { mode: "width", value: 1024 } }).render().asPng();
};

// ---------- socket ----------
let sock = null, auth = null, starting = false, status = "starting", pairPhone = null, pairCode = null, pairAt = 0, pairWanted = 0;
const PAIR_PHONE = (process.env.PAIR_PHONE || "972592331778").replace(/\D/g, "");
// request a fresh pairing code on the CURRENT socket (a code dies with the socket that made it)
const makePairCode = async () => {
  if (!sock || sock.authState.creds.registered || status === "connected") return;
  try { pairCode = await sock.requestPairingCode(PAIR_PHONE); pairAt = Date.now(); status = "pairing"; console.log("pairing code ready"); } catch (e) { console.log("pair:", e.message); }
};
const imageCache = new Map(); // msg id -> message (recent group messages, so reactions can quote them)
// Messages are also kept in Redis for a few days: after a restart/redeploy the bot can still quote the message a reaction is on.
const MSG_TTL = 4 * 24 * 3600;
const cacheMessage = (m) => {
  imageCache.set(m.key.id, m); if (imageCache.size > 1000) imageCache.delete(imageCache.keys().next().value);
  try { if (kv?.isReady) kv.set(`iyad:msg:${m.key.remoteJid}:${m.key.id}`, JSON.stringify(m, BufferJSON.replacer), { EX: MSG_TTL }).catch(() => {}); } catch { /* ignore */ }
};
const cachedMessage = async (jid, id) => {
  const hit = imageCache.get(id); if (hit) return hit;
  try { const t = kv?.isReady ? await kv.get(`iyad:msg:${jid}:${id}`) : null; if (t) return JSON.parse(t, BufferJSON.reviver); } catch { /* ignore */ }
  return null;
};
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
  if (m.message && (msg.imageMessage || msg.videoMessage || msg.documentMessage || body)) cacheMessage(m);
  if (!body) return;
  const isBind = /^ربط (?:ال)?مشرف(?: |$)/.test(body);
  const isRecon = /^مطابقه$|^مطابقة$/.test(body);
  const isStatement = /^كشف$|^كشف حساب$/.test(body);
  if (!isBind && !isRecon && !isStatement) return;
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
  // Never post error messages in the group: on any problem stay silent and only log.
  if (snap._failed) { console.log("snapshot unavailable, staying silent"); return; }
  if (!g) {
    let subject = "?"; try { subject = (await sock.groupMetadata(jid)).subject; } catch { /* ignore */ }
    console.log(`no office linked to group ${jid} ("${subject}"). offices=${snap.meta?.offices} linked=[${(snap.meta?.linked || []).join(", ")}] unlinked=[${(snap.meta?.unlinked || []).join(", ")}]`);
    return;
  }
  const { date, time } = hebron();
  if (isStatement) {
    // Same rules as "مطابقة": live DB, silent on any failure.
    try {
      if (!g.statement) { console.log("statement: snapshot has no statement data"); return; }
      const logo = await fs.readFile(new URL("./logo.png", import.meta.url)).then((b) => `data:image/png;base64,${b.toString("base64")}`).catch(() => null);
      const pdf = renderStatementPdf(g.statement, { fontFiles: await loadFonts(), date, time, logo });
      await sock.sendMessage(jid, { document: pdf, mimetype: "application/pdf", fileName: `كشف-${g.statement.name}-${date}.pdf` }, { quoted: m });
    } catch (e) { console.log("statement:", e.message); }
    return;
  }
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
  const quoted = await cachedMessage(jid, key.id);
  if (!quoted) console.log("reaction on a message that is not cached (older than the cache or sent before the bot joined):", key.id);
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
        status = "closed"; pairCode = null;
        console.log("closed", code);
        starting = false;
        if (code === DisconnectReason.loggedOut) { await auth.reset(); status = "logged_out"; auth = null; }
        setTimeout(start, code === DisconnectReason.restartRequired ? 500 : 5000);
      }
    });
    if (!sock.authState.creds.registered && Date.now() - pairWanted < 5 * 60 * 1000) setTimeout(makePairCode, 3000);
  } catch (e) { console.log("start:", e.message); starting = false; setTimeout(start, 8000); }
};

// ---------- http (health + pairing page) ----------
const page = (inner) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><body dir=rtl style="font-family:sans-serif;max-width:420px;margin:40px auto;padding:0 16px;text-align:center">${inner}</body>`;
http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/health") { res.writeHead(200, { "content-type": "text/plain" }); return res.end(`ok ${status}`); }
  if (u.pathname === "/pair") {
    if (u.searchParams.get("key") !== PAIR_KEY) { res.writeHead(403); return res.end("forbidden"); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    const refresh = '<meta http-equiv="refresh" content="6">';
    if (status === "connected") return res.end(page("<h2>✅ البوت مربوط وشغال</h2>"));
    pairWanted = Date.now();
    if (!pairCode || Date.now() - pairAt > 120 * 1000) { await makePairCode(); }
    if (pairCode) return res.end(page(`${refresh}<h2>كود الربط</h2><div style="font-size:36px;letter-spacing:6px;font-weight:bold;direction:ltr">${pairCode.match(/.{1,4}/g).join("-")}</div><p>واتساب ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف بدل ذلك ← دخّل الكود</p><p style="color:#888">الكود بيتجدد لحاله، إذا ما زبط اكتب الكود الجديد اللي بيظهر</p>`));
    return res.end(page(`${refresh}<h2>⏳ جاري تجهيز الكود...</h2><p>الصفحة بتتحدث لحالها</p>`));
  }
  // ---- app -> bot API (secret protected) ----
  if (["/snapshot", "/groups", "/send", "/status"].includes(u.pathname)) {
    const given = req.headers["x-bot-secret"] || "";
    if (given.length !== SECRET.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(SECRET))) { res.writeHead(403); return res.end("forbidden"); }
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
    try {
      if (u.pathname === "/status") return send(200, { linked: status === "connected", me: sock?.user?.id?.split(":")[0]?.split("@")[0], db: { configured: dbConfigured, ...dbState } });
      if (u.pathname === "/snapshot") {
        let b0 = ""; for await (const c of req) { b0 += c; if (b0.length > 4_000_000) return send(413, { error: "too large" }); }
        await setSnapshot(JSON.parse(b0).snapshot); return send(200, { ok: true });
      }
      if (status !== "connected" || !sock) return send(503, { error: "البوت مش متصل حالياً" });
      if (u.pathname === "/groups") {
        const all = await sock.groupFetchAllParticipating();
        return send(200, { groups: Object.values(all).map((g) => ({ id: g.id, name: g.subject, size: g.participants?.length || 0 })).sort((x, y) => x.name.localeCompare(y.name, "ar")) });
      }
      let body = ""; for await (const c of req) { body += c; if (body.length > 8_000_000) { return send(413, { error: "too large" }); } }
      const j = JSON.parse(body || "{}");
      if (u.pathname === "/send") {
        if (!j.jid) return send(400, { error: "القروب مطلوب" });
        if (j.image) await sock.sendMessage(j.jid, { image: Buffer.from(j.image, "base64"), caption: j.caption || undefined });
        else if (j.text) await sock.sendMessage(j.jid, { text: String(j.text).slice(0, 4000) });
        else return send(400, { error: "لا يوجد محتوى" });
        return send(200, { ok: true });
      }
    } catch (e) { console.log("api:", e.message); return send(500, { error: e.message }); }
  }
  res.writeHead(404); res.end("not found");
}).listen(PORT, () => console.log("listening", PORT));

// keep Render free instance awake: inbound traffic via the public URL
const self = process.env.RENDER_EXTERNAL_URL;
if (dbConfigured) {
  const check = () => liveSnapshot().then(() => console.log(`db ok: ${dbState.offices} offices, ${dbState.transactions} transactions`)).catch((e) => console.log("db check failed:", e.message));
  check(); setInterval(check, 30 * 60 * 1000);
} else console.log("db not configured: set BOT_USER, BOT_PASS, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY");
if (self) setInterval(() => fetch(`${self}/health`).catch(() => {}), 10 * 60 * 1000);

start();
