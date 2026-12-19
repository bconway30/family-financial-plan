// One-off check of price sources (round 3). Public data only.
const UA = { "user-agent": "Mozilla/5.0 (compatible; family-financial-plan price check)" };
const get = async (u, h = {}) => { try { const r = await fetch(u, { headers: { ...UA, ...h } }); return { s: r.status, t: await r.text(), ct: r.headers.get("content-type") }; } catch (e) { return { s: "ERR " + e.message, t: "" }; } };
const shape = (o, d = 0) => o && typeof o === "object" ? (Array.isArray(o) ? `[${o.length}× ${shape(o[0], d + 1)}]` : d > 2 ? "{…}" : "{" + Object.keys(o).slice(0, 25).map(k => k + ":" + shape(o[k], d + 1)).join(", ") + "}") : typeof o;
const ny = await get("https://api.acs529.com/api/v1/plans/newyork/funddetails/1003045?style=external", { origin: "https://www.nysaves.org", referer: "https://www.nysaves.org/" });
console.log("NY api", ny.s, ny.ct, ny.t.length);
try { const j = JSON.parse(ny.t); console.log("shape:", shape(j)); console.log("name:", j.fundName || j.name || j.details?.name, "perf:", JSON.stringify(j.perf || j.details?.perf || {}).slice(0, 400));
  const h = j.historicalPrices || j.history || j.prices || j.perf?.history; console.log("history sample:", JSON.stringify(h)?.slice(0, 400)); } catch (e) { console.log(ny.t.slice(0, 500)); }
const list = await get("https://api.acs529.com/api/v1/plans/newyork/funds?style=external", { origin: "https://www.nysaves.org" });
console.log("NY list", list.s, list.t.slice(0, 300).replace(/\s+/g, " "));

const idx = await get("https://www.invest529.com/investment-options/portfolios-performance/");
const hrefs = [...new Set([...idx.t.matchAll(/href="([^"#]+)"/g)].map(m => m[1]).filter(h => /portfolios-performance\/./.test(h)))];
console.log("VA portfolio pages:", hrefs.join("\n  "));
