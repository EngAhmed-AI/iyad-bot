import http from "node:http";
const N = 2500;
const office = { id: "o1", name: "الشام", code: "A1" };
const txs = Array.from({ length: N }, (_, i) => ({ id: "t" + i, ts: 1000 + i, type: "x", officeId: "o1", cur: "BOX", d: { BOX: 1 } }));
let version = 0; // bump to simulate new transactions
let logins = 0;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const json = (o, code = 200, extra = {}) => { res.writeHead(code, { "content-type": "application/json", ...extra }); res.end(JSON.stringify(o)); };
  if (u.pathname === "/auth/v1/token") { logins++; return json({ access_token: "tok" + logins, token_type: "bearer", expires_in: 3600, refresh_token: "r", user: { id: "u1", aud: "authenticated" } }); }
  if (u.pathname === "/rest/v1/members") return json({ workspace_id: "w1" });
  if (u.pathname === "/rest/v1/settings") return json({ last_values: { "o1:wagroup": JSON.stringify({ jid: "123@g.us", name: "الشام" }) }, message: {} });
  if (u.pathname === "/rest/v1/offices") return json([{ payload: office }]);
  if (u.pathname === "/rest/v1/transactions") {
    const off = Number(u.searchParams.get("offset") || 0), lim = Number(u.searchParams.get("limit") || 1000);
    const all = version ? [...txs, { id: "new", ts: 99999, type: "x", officeId: "o1", cur: "BOX", d: { BOX: 500 } }] : txs;
    return json(all.slice(off, off + lim).map((payload) => ({ payload })));
  }
  json({ error: "nope " + u.pathname }, 404);
});
await new Promise((r) => srv.listen(0, r));
process.env.SUPABASE_URL = `http://127.0.0.1:${srv.address().port}`;
process.env.SUPABASE_PUBLISHABLE_KEY = "pk"; process.env.BOT_USER = "Bot"; process.env.BOT_PASS = "x";
const { liveSnapshot, dbState } = await import("../db.js");
const a = await liveSnapshot();
const assert = (c, m) => { if (!c) { console.error("FAIL", m); process.exit(1); } console.log("ok", m); };
assert(dbState.transactions === N, `reads all ${N} rows across pages (got ${dbState.transactions})`);
assert(a.groups["123@g.us"]?.card.lines[0].bal === N, `balance ${N}`);
version = 1;
const b = await liveSnapshot();
assert(b.groups["123@g.us"].card.lines[0].bal === N + 500, "next call sees the new transaction immediately (no stale copy)");
assert(logins === 1, "session reused (1 login)");
srv.close(); process.exit(0);
