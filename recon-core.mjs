// src/lib/exchange-base.ts
var CURS = ["ILS", "USDT", "BOX"];
var NAME = { ILS: "\u0634\u064A\u0643\u0644", USD: "\u0635\u0646\u062F\u0648\u0642", USDT: "USDT", BOX: "\u0635\u0646\u062F\u0648\u0642" };
function foldUSD(amounts) {
  if (amounts.USD === void 0) return amounts;
  const { USD, ...rest } = amounts;
  return { ...rest, BOX: (rest.BOX ?? 0) + USD };
}
var potCurrency = (cur) => cur === "USD" ? "BOX" : cur;
var r2 = (n) => Math.round(n * 100) / 100 || 0;
var r4 = (n) => Math.round(n * 1e4) / 1e4 || 0;
var fmt = (n) => (r2(n) || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
var fmtExact = (x) => String(Number(x));
var rateText = (t) => t.cur === "ILS" ? t.rate ? `\u0642\u0635 ${fmtExact(t.rate)}${t.pct ? ` + ${fmtExact(t.pct)}%` : ""}` : "" : t.pct !== void 0 ? `\u0646\u0633\u0628\u0629 ${fmtExact(t.pct)}%` : "";
var balance = (txs, o, c) => r4(txs.filter((t) => (t.type === "x" || t.type === "p") && t.officeId === o).reduce((s, t) => s + (foldUSD(t.d ?? {})[potCurrency(c)] ?? 0), 0));
function potLabel(cur, role = "pot", office) {
  if (potCurrency(cur) !== "BOX") return NAME[potCurrency(cur)];
  if (role === "reconciliation") return "\u062F\u0648\u0644\u0627\u0631";
  return role === "executed" ? (office?.dollarLabel?.trim() || "").replace(/^دولار بنكي$/, "\u062F\u0648\u0644\u0627\u0631") || "\u062F\u0648\u0644\u0627\u0631" : role === "settlement" ? "\u062F\u0648\u0644\u0627\u0631 \u0635\u0646\u062F\u0648\u0642" : "\u0635\u0646\u062F\u0648\u0642";
}
var officeCurrencyLabel = (t, cur = normalizeTx(t).cur, office) => potLabel(cur, t.type === "x" ? "executed" : "settlement", office);
var displayOffice = (office, values) => ({ ...office, dollarLabel: (values[`${office.id}:dollarLabel`] || "").trim().replace(/^دولار بنكي$/, "\u062F\u0648\u0644\u0627\u0631") || potLabel("BOX", "executed") });
function officeBalanceLines(txs, officeId, office, recon = false) {
  return CURS.map((cur) => ({ key: cur, label: potLabel(cur, recon ? "reconciliation" : "executed", office), balance: balance(txs.map(normalizeTx), officeId, cur) })).filter((line) => line.balance !== 0);
}
var after = (o) => (t) => (t.type === "x" || t.type === "p") && t.officeId === o.id && (o.cut === void 0 || t.ts > o.cut);
var executed = (txs, o, c) => r4(txs.filter(after(o)).filter((t) => t.type === "x" && t.dir !== "u").reduce((s, t) => s + (foldUSD(t.po ?? {})[potCurrency(c)] ?? 0), 0));
var executedForUs = (txs, o, c) => r4(txs.filter(after(o)).filter((t) => t.type === "x" && t.dir === "u").reduce((s, t) => s + (foldUSD(t.po ?? {})[potCurrency(c)] ?? 0), 0));
var paid = (txs, o, c) => r4(txs.filter(after(o)).filter((t) => t.type === "p" && potCurrency(t.cur) === potCurrency(c)).reduce((s, t) => s + (t.dir === "u" ? -t.amt : t.amt), 0));
var officeTxs = (txs, o) => txs.filter(after(o));
var pad = (n) => String(n).padStart(2, "0");
var dateStr = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
var timeStr = (ts, sec = false) => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}${sec ? ":" + pad(d.getSeconds()) : ""}`;
};
var STYLES = {
  // top1 top2 box office money n1 n2 date clock web s1 s2 brush
  gold: { label: "\u{1F451} \u0630\u0647\u0628\u064A \u0645\u0644\u0643\u064A", e: ["\u{1F451}\u2728", "\u2728\u{1F451}", "\u{1F48E}", "\u{1F3DB}\uFE0F", "\u{1F4B0}", "\u23F3", "\u{1F514}", "\u{1F5D3}\uFE0F", "\u23F0", "\u{1F310}", "\u{1F90D}\u{1F91D}", "\u{1F91D}\u{1F90D}", "\u{1F3A8}"] },
  classic: { label: "\u{1F30D} \u0643\u0644\u0627\u0633\u064A\u0643", e: ["\u{1F30D}\u2728", "\u2728\u{1F30D}", "\u{1F4B1}", "\u{1F3E6}", "\u{1F4B5}", "\u23F1\uFE0F", "\u{1F4CC}", "\u{1F4C5}", "\u{1F550}", "\u{1F310}", "\u{1F499}\u{1F91D}", "\u{1F91D}\u{1F499}", "\u{1F3A8}"] },
  modern: { label: "\u{1F680} \u0639\u0635\u0631\u064A", e: ["\u{1F680}\u{1F4AB}", "\u{1F4AB}\u{1F680}", "\u26A1", "\u{1F3E2}", "\u{1F4B8}", "\u231B", "\u2705", "\u{1F4C6}", "\u{1F558}", "\u{1F537}", "\u{1F48E}\u{1F91D}", "\u{1F91D}\u{1F48E}", "\u2728"] }
};
var DEFAULT_MSG = {
  lk: "\u0639\u0644\u064A\u0643\u0645",
  ly: "\u0644\u0643\u0645",
  nm: "\u0645\u0643\u062A\u0628 \u0625\u064A\u0627\u062F \u0644\u0644\u0635\u0631\u0627\u0641\u0629 \u0648\u0627\u0644\u062D\u0648\u0627\u0644\u0627\u062A \u0627\u0644\u0645\u0627\u0644\u064A\u0629",
  bt: "\u0628\u064A\u0627\u0646\u0627\u062A \u0627\u0644\u062D\u0648\u0627\u0644\u0629",
  n1: "\u064A\u0631\u062C\u0649 \u0627\u0644\u0645\u0637\u0627\u0628\u0642\u0629 \u062E\u0644\u0627\u0644 \u0645\u062F\u0629 24 \u0633\u0627\u0639\u0629",
  n2: "\u0644\u0636\u0645\u0627\u0646 \u062C\u0648\u062F\u0629 \u0648\u0633\u0644\u0627\u0645\u0629 \u0627\u0644\u0639\u0645\u0644.",
  br: "IYAD FOR EXCHANGE",
  sl: "\u062B\u0642\u062A\u0643\u0645 \u0645\u0633\u0624\u0648\u0644\u064A\u062A\u0646\u0627",
  st: "classic"
};
function reconMessage(m, o, txs, now = Date.now()) {
  const [t1, t2, box, of, money, n1, n2, de, ce, web, s1, s2] = STYLES[m.st].e;
  const lines = officeBalanceLines(txs, o.id, o, true).map((x) => `${money} ${x.balance > 0 ? m.lk : m.ly}: ${fmt(Math.abs(x.balance))} ${x.label}`);
  const amounts = lines.length ? lines.join("\n\n") : `${money} \u0627\u0644\u0645\u0628\u0644\u063A: 0`;
  return [
    `${t1} ${m.nm} ${t2}`,
    "",
    "\u256D\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u256E",
    `${box} ${m.bt} ${box}`,
    "\u2570\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u256F",
    "",
    `${of} \u0627\u0633\u0645 \u0627\u0644\u0645\u0643\u062A\u0628: ${o.name} - ${o.code}`,
    "",
    amounts,
    "",
    "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501",
    "",
    `${n1} ${m.n1}`,
    `${n2} ${m.n2}`,
    "",
    "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501",
    "",
    `${de} ${dateStr(now)}`,
    `${ce} ${timeStr(now, true)}`,
    "",
    `${web} ${m.br} ${web}`,
    `${s1} ${m.sl} ${s2}`
  ].join("\n");
}
function statementRows(txs, office) {
  const list = office ? officeTxs(txs.map(normalizeTx), office) : txs.map(normalizeTx).filter((t) => t.type === "d" || t.type === "w");
  return [...list].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id)).map((t) => {
    const cur = t.type === "x" ? t.d?.BOX !== void 0 ? "BOX" : t.d?.USDT !== void 0 ? "USDT" : t.cur : t.cur;
    return {
      id: t.id,
      date: `${dateStr(t.ts)} ${timeStr(t.ts)}`,
      movement: t.type === "x" ? t.dir === "u" ? "\u062A\u0646\u0641\u064A\u0630 \u0644\u0643\u0645" : "\u062A\u0646\u0641\u064A\u0630" : t.type === "p" ? t.dir === "u" ? "\u062F\u0641\u0639\u0629 \u0644\u0644\u0645\u0643\u062A\u0628" : "\u062F\u0641\u0639\u0629" : t.type === "d" ? "\u0625\u064A\u062F\u0627\u0639" : "\u0633\u062D\u0628",
      base: r2(t.amt),
      percentage: rateText(t) || "\u2014",
      total: r2(t.type === "x" ? Math.abs(t.d?.[cur] ?? t.amt) : t.amt),
      baseLabel: officeCurrencyLabel(t, t.cur, office),
      label: officeCurrencyLabel(t, cur, office),
      cur
    };
  });
}
function statementTotals(rows) {
  const groups = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const key = `${row.baseLabel}:${row.label}`;
    const group = groups.get(key) ?? { key, baseLabel: row.baseLabel, label: row.label, base: 0, total: 0 };
    group.base = r2(group.base + row.base);
    group.total = r2(group.total + row.total);
    groups.set(key, group);
  }
  return [...groups.values()];
}
function normalizeTx(tx) {
  const hasUSD = tx.cur === "USD" || tx.from === "USD" || tx.to === "USD" || [tx.cf, tx.d, tx.po].some((a) => a?.USD !== void 0);
  if (hasUSD) tx = {
    ...tx,
    cur: potCurrency(tx.cur),
    ...tx.from ? { from: potCurrency(tx.from) } : {},
    ...tx.to ? { to: potCurrency(tx.to) } : {},
    ...tx.cf ? { cf: foldUSD(tx.cf) } : {},
    ...tx.d ? { d: foldUSD(tx.d) } : {},
    ...tx.po ? { po: foldUSD(tx.po) } : {}
  };
  if (tx.currencyVersion === 2 || tx.cf || tx.type !== "x" && tx.type !== "p") return tx;
  const target = tx.pay === "usdt" ? "USDT" : "BOX";
  const remap = (amounts) => {
    if (!amounts || target === "USDT" || amounts.USDT === void 0) return amounts ?? {};
    const { USDT, ...rest } = amounts;
    return { ...rest, BOX: (rest.BOX ?? 0) + USDT };
  };
  return {
    ...tx,
    currencyVersion: 2,
    cur: tx.cur === "USDT" ? target : tx.cur,
    ...tx.d ? { d: remap(tx.d) } : {},
    ...tx.po ? { po: remap(tx.po) } : {}
  };
}

// src/lib/exchange.ts
var EXTRA_STYLES = ["royal", "table", "minimal", "official", "bold"];
var LABELS = {
  royal: "\u{1F451} \u0645\u0644\u0643\u064A \u0645\u0632\u062E\u0631\u0641",
  table: "\u25A6 \u062C\u062F\u0648\u0644 \u0645\u0631\u062A\u0628",
  minimal: "\u25AB\uFE0F \u0628\u0633\u064A\u0637 \u0648\u0623\u0646\u064A\u0642",
  official: "\u{1F4C4} \u0631\u0633\u0645\u064A (\u0643\u0634\u0641)",
  bold: "\u{1F534}\u{1F7E2} \u0623\u0644\u0648\u0627\u0646 \u0648\u0627\u0636\u062D\u0629"
};
for (const k of EXTRA_STYLES) STYLES[k] = { label: LABELS[k], e: STYLES.classic.e };
var ltr = (n) => `\u200E${fmt(Math.abs(n))}\u200E`;
function reconMessage2(m, o, txs, now = Date.now()) {
  const st = m.st;
  if (!EXTRA_STYLES.includes(st)) return reconMessage(m, o, txs, now);
  const rows = officeBalanceLines(txs, o.id, o, true).map((x) => ({ debit: x.balance > 0, word: x.balance > 0 ? m.lk : m.ly, amount: ltr(x.balance), label: x.label }));
  const d = dateStr(now), t = timeStr(now, true), hm = t.slice(0, 5);
  const name = `${o.name} - ${o.code}`;
  const none = !rows.length;
  switch (st) {
    case "royal": {
      const body = none ? ["\u{1F4B0} *\u0627\u0644\u0645\u0628\u0644\u063A:* 0"] : rows.map((r) => `${r.debit ? "\u{1F53B}" : "\u{1F53A}"} *${r.word}:* ${r.amount} ${r.label}`);
      return [
        "\u{1F451}\u2728\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2728\u{1F451}",
        `   *${m.nm}*`,
        "\u{1F451}\u2728\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2728\u{1F451}",
        "",
        `\u{1F4D1} *${m.bt}*`,
        `\u{1F3E6} \u0627\u0644\u0645\u0643\u062A\u0628: *${name}*`,
        "",
        ...body.flatMap((b) => [b, ""]),
        `\u23F3 ${m.n1}`,
        `\u{1F514} ${m.n2}`,
        "",
        `\u{1F4C5} ${d}   \u{1F550} ${t}`,
        `\u{1F48E} ${m.br} \u{1F48E}`,
        `\u{1F91D} _${m.sl}_`
      ].join("\n");
    }
    case "table": {
      const body = none ? ["\u2503 \u0627\u0644\u0645\u0628\u0644\u063A \u200E\u2502 0"] : rows.map((r) => `\u2503 ${r.debit ? "\u{1F534}" : "\u{1F7E2}"} ${r.word} \u200E\u2502 *${r.amount}* ${r.label}`);
      return [
        "\u250F\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2513",
        `\u2503 \u{1F451} *${m.nm}* \u{1F451}`,
        "\u2523\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u252B",
        `\u2503 \u{1F3E6} ${name}`,
        "\u2523\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u252B",
        ...body,
        "\u2523\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u252B",
        `\u2503 \u23F3 ${m.n1}`,
        `\u2503 \u{1F4C5} ${d}  \u{1F550} ${hm}`,
        "\u2517\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u251B",
        ` \u{1F48E} ${m.br}`,
        ` _${m.sl}_`
      ].join("\n");
    }
    case "minimal": {
      const body = none ? ["\u0627\u0644\u0645\u0628\u0644\u063A: 0"] : rows.map((r) => `${r.word}: *${r.amount}* ${r.label}`);
      return [`*${m.nm}*`, "\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500", name, "", ...body, "", `_${m.n1}_`, "\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500", `${d} \xB7 ${hm}`, `${m.br}`].join("\n");
    }
    case "official": {
      const body = none ? ["\u25AA\uFE0F \u0627\u0644\u0631\u0635\u064A\u062F: 0"] : rows.map((r, i) => `\u25AA\uFE0F ${rows.length > 1 ? `(${i + 1}) ` : ""}${r.word}: *${r.amount}* ${r.label}`);
      return [
        `\u{1F4C4} *\u0645\u0637\u0627\u0628\u0642\u0629 \u062A\u0646\u0641\u064A\u0630 \u0627\u0644\u062A\u062D\u0648\u064A\u0644*`,
        `*${m.nm}*`,
        "\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550",
        `\u{1F3E6} \u0627\u0644\u0645\u0643\u062A\u0628: ${name}`,
        `\u{1F4C5} \u0627\u0644\u062A\u0627\u0631\u064A\u062E: ${d}`,
        `\u{1F550} \u0627\u0644\u0648\u0642\u062A: ${t}`,
        "\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550",
        "*\u0627\u0644\u0623\u0631\u0635\u062F\u0629 \u0627\u0644\u0645\u0642\u064A\u062F\u0629 \u0644\u062F\u064A\u0646\u0627:*",
        ...body,
        "\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550",
        `\u{1F4CC} ${m.n1}`,
        `\u{1F4CC} ${m.n2}`,
        "",
        `\u270D\uFE0F ${m.br}`,
        `${m.sl}`
      ].join("\n");
    }
    case "bold": {
      const body = none ? ["\u26AA *\u0627\u0644\u0645\u0628\u0644\u063A: 0*"] : rows.flatMap((r) => [`${r.debit ? "\u{1F534}" : "\u{1F7E2}"} *${r.word.toUpperCase()}*`, `\u{1F4B5} *${r.amount}* ${r.label}`, ""]);
      return [
        `\u{1F3DB}\uFE0F *${m.nm}*`,
        `\u{1F3E6} *${name}*`,
        "\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC",
        "",
        ...body,
        "\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC\u25AC",
        `\u23F3 ${m.n1}`,
        `\u{1F4C5} ${d} | \u{1F550} ${hm}`,
        `\u2728 ${m.br} \u2728`
      ].join("\n");
    }
  }
}

// bot-entry.ts
var SENTINEL = Date.UTC(2001, 0, 2, 3, 4, 5);
var readGroup = (lv, officeId) => {
  try {
    const g = JSON.parse(lv[`${officeId}:wagroup`] ?? "null");
    return g?.jid ? g : null;
  } catch {
    return null;
  }
};
function buildSnapshot(raw) {
  const lastValues = { ...raw.settings?.last_values ?? {} };
  const msg = { ...DEFAULT_MSG, ...raw.settings?.message ?? {} };
  const offices = raw.offices, txs = raw.transactions;
  const groups = {};
  for (const o of offices) {
    const g = readGroup(lastValues, o.id);
    if (!g) continue;
    const od = displayOffice(o, lastValues);
    const lines = officeBalanceLines(txs, od.id, od, true).map((x) => ({ bal: x.balance, amount: fmt(Math.abs(x.balance)), label: x.label }));
    groups[g.jid] = {
      office: o.name,
      message: reconMessage2(msg, od, txs, SENTINEL),
      card: { officeName: `${o.name} - ${o.code}`, lines, note1: msg.n1, note2: msg.n2, slogan: msg.sl },
      // Same numbers the app's PDF statement shows (statementRows/Totals/officeBalanceLines), so the bot never recomputes them.
      statement: (() => {
        const rows = statementRows(txs, od);
        const ils = balance(txs, od.id, "ILS");
        return {
          name: o.name,
          code: o.code ?? "",
          nm: msg.nm,
          br: msg.br,
          lk: msg.lk,
          ly: msg.ly,
          rows,
          totals: statementTotals(rows),
          lines: officeBalanceLines(txs, od.id, od, false).map((x) => ({ bal: x.balance, amount: fmt(Math.abs(x.balance)), label: x.label })),
          ils: { out: fmt(executed(txs, od, "ILS")), forUs: fmt(executedForUs(txs, od, "ILS")), paid: fmt(paid(txs, od, "ILS")), state: ils === 0 ? "\u062E\u0627\u0644\u0635" : ils > 0 ? msg.lk : msg.ly }
        };
      })()
    };
  }
  const meta = { offices: offices.length, linked: offices.filter((o) => readGroup(lastValues, o.id)).map((o) => `${o.name}=${readGroup(lastValues, o.id).jid}`), unlinked: offices.filter((o) => !readGroup(lastValues, o.id)).map((o) => o.name), lastValueKeys: Object.keys(lastValues).filter((k) => k.endsWith(":wagroup")).length };
  return { meta, groups, dateTok: dateStr(SENTINEL), timeTok: timeStr(SENTINEL, true) };
}
export {
  buildSnapshot
};
