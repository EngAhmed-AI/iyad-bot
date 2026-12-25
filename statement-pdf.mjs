// Statement PDF for the bot: A4 pages drawn as SVG (Tajawal), rasterised by resvg and wrapped in a minimal PDF.
// All numbers come from the app's own statement code (see `statement` in recon-core.mjs); nothing is recomputed here.
import { Resvg } from "@resvg/resvg-js";
import zlib from "node:zlib";

const W = 1240, H = 1754, PAD = 60, NAVY = "#0b2a6b", INK = "#14213d", GREY = "#5b6478", LINE = "#d9deea", HEAD = "#e8eefb", STRIPE = "#f4f7fd";
const ROW = 58, HEAD_ROW = 64, FOOT = 72, HDR1 = 210, HDR2 = 100, TITLE = 120;
const COLS = [0.05, 0.19, 0.13, 0.19, 0.23, 0.21]; // right-to-left: #, date, movement, amount, percentage, total
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmt = (n) => (Math.round(n * 100) / 100 || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const T = (x, y, s, { size = 24, weight = 700, fill = INK, anchor = "end", ltr = false } = {}) =>
  `<text x="${x}" y="${y}" font-family="Tajawal" font-weight="${weight}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" direction="${ltr ? "ltr" : "rtl"}">${esc(s)}</text>`;

export function planPages(st) {
  const rows = st.rows, n = rows.length;
  const totalsN = st.totals.length, linesN = Math.max(st.lines.length, 1);
  const summaryH = 30 + totalsN * ROW + 190 + linesN * 100 + 20;
  const avail = (first) => H - (first ? HDR1 + TITLE + 20 : HDR2 + 24) - FOOT - 36;
  const pages = []; let i = 0, first = true;
  do {
    const room = avail(first) - (n ? HEAD_ROW : 90);
    const k = Math.min(Math.max(Math.floor(room / ROW), 0), n - i);
    pages.push({ rows: rows.slice(i, i + k), firstRow: i, summary: false });
    i += k; first = false;
  } while (i < n);
  const last = pages[pages.length - 1];
  const used = (pages.length === 1 ? HDR1 + TITLE + 20 : HDR2 + 24) + (last.rows.length ? HEAD_ROW + last.rows.length * ROW : 90);
  if (H - FOOT - 24 - used >= summaryH) last.summary = true; else pages.push({ rows: [], firstRow: n, summary: true });
  return pages;
}

function pageSvg(st, p, idx, count, date, time, logo) {
  const first = idx === 0, out = [];
  out.push(`<rect width="${W}" height="${H}" fill="#fff"/>`);
  const hh = first ? HDR1 : HDR2;
  out.push(`<rect width="${W}" height="${hh}" fill="${NAVY}"/>`);
  let tx = W - PAD;
  if (logo) { const s = first ? 140 : 70; out.push(`<rect x="${tx - s}" y="${(hh - s) / 2}" width="${s}" height="${s}" rx="22" fill="#fff"/><image href="${logo}" x="${tx - s + 6}" y="${(hh - s) / 2 + 6}" width="${s - 12}" height="${s - 12}" preserveAspectRatio="xMidYMid meet"/>`); tx -= s + 28; }
  out.push(T(tx, first ? 100 : 62, st.nm, { size: first ? 46 : 30, weight: 800, fill: "#fff" }));
  if (first && st.br) out.push(T(tx, 150, st.br, { size: 24, weight: 700, fill: "#c9d6f5", ltr: true }));
  let y = hh;
  if (first) {
    y += 70;
    out.push(T(W - PAD, y, `كشف حساب: ${st.name}${st.code ? "  " + st.code : ""}`, { size: 38, weight: 800 }));
    out.push(T(PAD, y, `${date}  ${time}`, { size: 24, weight: 700, fill: GREY, anchor: "start", ltr: true }));
    out.push(`<rect x="${PAD}" y="${hh + TITLE - 18}" width="${W - 2 * PAD}" height="3" fill="${NAVY}"/>`);
    y = hh + TITLE + 8;
  } else y = hh + 24;
  const tw = W - 2 * PAD;
  const edges = []; { let x = W - PAD; for (const c of COLS) { edges.push([x, x - c * tw]); x -= c * tw; } }
  const cell = (c, s, yy, o = {}) => T(edges[c][0] - 14, yy, s, o);
  if (p.rows.length) {
    out.push(`<rect x="${PAD}" y="${y}" width="${tw}" height="${HEAD_ROW}" fill="${HEAD}"/>`);
    ["#", "التاريخ", "الحركة", "المبلغ", "النسبة", "المبلغ مع النسبة"].forEach((h, c) => out.push(cell(c, h, y + 42, { size: 23, weight: 800 })));
    y += HEAD_ROW;
    p.rows.forEach((r, i) => {
      const n = p.firstRow + i;
      if (n % 2) out.push(`<rect x="${PAD}" y="${y}" width="${tw}" height="${ROW}" fill="${STRIPE}"/>`);
      out.push(`<rect x="${PAD}" y="${y + ROW - 1}" width="${tw}" height="1" fill="${LINE}"/>`);
      const base = 38;
      out.push(cell(0, String(n + 1), y + base, { size: 23 }), cell(1, r.date, y + base, { size: 22 }), cell(2, r.movement, y + base, { size: 23 }),
        cell(3, `${fmt(r.base)} ${r.baseLabel}`, y + base, { size: 23 }), cell(4, r.percentage, y + base, { size: 22 }),
        cell(5, `${fmt(r.total)} ${r.label}`, y + base, { size: 24, weight: 800 }));
      y += ROW;
    });
  } else if (first) { out.push(T(W / 2, y + 70, "لا توجد حركات", { size: 30, fill: GREY, anchor: "middle" })); y += 90; }
  if (p.summary) {
    y += 30;
    if (st.totals.length) {
      out.push(`<rect x="${PAD}" y="${y}" width="${tw}" height="3" fill="${NAVY}"/>`);
      for (const g of st.totals) {
        out.push(cell(0, "الإجمالي", y + 42, { size: 24, weight: 800 }), cell(3, `${fmt(g.base)} ${g.baseLabel}`, y + 42, { size: 24, weight: 800 }), cell(4, "—", y + 42, { size: 24, weight: 800 }), cell(5, `${fmt(g.total)} ${g.label}`, y + 42, { size: 24, weight: 800 }));
        y += ROW;
      }
      y += 6;
    }
    const boxes = [["شيكل: طلع له", st.ils.out], ["شيكل: نفّذ لنا", st.ils.forUs], ["شيكل: دفعات", st.ils.paid], ["شيكل: الحالة", st.ils.state]];
    const bw = (tw - 3 * 16) / 4;
    boxes.forEach(([l, v], i) => {
      const x = W - PAD - bw - i * (bw + 16);
      out.push(`<rect x="${x}" y="${y + 14}" width="${bw}" height="120" rx="14" fill="#fff" stroke="${LINE}" stroke-width="2"/>`, T(x + bw / 2, y + 58, l, { size: 21, fill: GREY, anchor: "middle" }), T(x + bw / 2, y + 108, v, { size: 32, weight: 800, anchor: "middle" }));
    });
    y += 160;
    const lines = st.lines.length ? st.lines.map((l) => ({ w: l.bal > 0 ? st.lk : st.ly, v: `${l.amount} ${l.label}` })) : [{ w: "خالص", v: "" }];
    for (const l of lines) {
      out.push(`<rect x="${PAD}" y="${y}" width="${tw}" height="88" rx="14" fill="${NAVY}"/>`, T(W - PAD - 30, y + 58, l.w, { size: 36, weight: 800, fill: "#fff" }));
      if (l.v) out.push(T(PAD + 30, y + 58, l.v, { size: 36, weight: 800, fill: "#fff", anchor: "start" }));
      y += 100;
    }
  }
  out.push(`<rect y="${H - FOOT}" width="${W}" height="${FOOT}" fill="${STRIPE}"/>`, T(W - PAD, H - 26, `صدر بتاريخ ${date}`, { size: 21, fill: GREY }), T(PAD, H - 26, `صفحة ${idx + 1} من ${count}`, { size: 21, fill: GREY, anchor: "start" }));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${out.join("")}</svg>`;
}

/** One RGB image per page (Flate), A4 sheet. */
function buildPdf(pages) {
  const parts = [], offs = []; let size = 0;
  const push = (d) => { const b = Buffer.isBuffer(d) ? d : Buffer.from(d, "latin1"); parts.push(b); size += b.length; };
  const obj = (n, body, stream, dict = "") => { offs[n] = size; if (stream) { push(`${n} 0 obj\n<< ${dict} /Length ${stream.length} >>\nstream\n`); push(stream); push("\nendstream\nendobj\n"); } else push(`${n} 0 obj\n${body}\nendobj\n`); };
  const A = { w: 595.28, h: 841.89 }, N = pages.length;
  push("%PDF-1.4\n");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Count ${N} /Kids [${pages.map((_, i) => `${4 + i * 3} 0 R`).join(" ")}] >>`);
  obj(3, "<< /Title (Statement) /Producer (Mizan) >>");
  pages.forEach((p, i) => {
    obj(4 + i * 3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A.w} ${A.h}] /Resources << /XObject << /Im0 ${6 + i * 3} 0 R >> >> /Contents ${5 + i * 3} 0 R >>`);
    obj(5 + i * 3, "", Buffer.from(`q ${A.w} 0 0 ${A.h} 0 0 cm /Im0 Do Q`));
    obj(6 + i * 3, "", p.data, `/Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`);
  });
  const xref = size, total = 4 + N * 3;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) push(`${String(offs[i]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return Buffer.concat(parts);
}

/** st = group.statement from the snapshot; fontFiles = Tajawal paths; logo = data URI or null. Returns a PDF Buffer. */
export function renderStatementPdf(st, { fontFiles, date, time, logo }) {
  const pages = planPages(st);
  const imgs = pages.map((p, i) => {
    const svg = pageSvg(st, p, i, pages.length, date, time, logo);
    const r = new Resvg(svg, { background: "#ffffff", font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "Tajawal" } }).render();
    const rgba = r.pixels, rgb = Buffer.alloc(r.width * r.height * 3);
    for (let s = 0, d = 0; s < rgba.length; s += 4) { rgb[d++] = rgba[s]; rgb[d++] = rgba[s + 1]; rgb[d++] = rgba[s + 2]; }
    return { width: r.width, height: r.height, data: zlib.deflateSync(rgb, { level: 9 }) };
  });
  return buildPdf(imgs);
}
