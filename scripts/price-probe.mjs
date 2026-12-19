// One-off check of price sources from a server (run by .github/workflows/probe.yml). Prints only public price data.
const KEY = process.env.TIINGO_API_KEY;
const UA = { "user-agent": "Mozilla/5.0 (compatible; family-financial-plan price check)" };
async function get(url, headers = {}) {
  try { const r = await fetch(url, { headers: { ...UA, ...headers } }); return { status: r.status, type: r.headers.get("content-type"), text: await r.text() }; }
  catch (e) { return { status: "ERR " + e.message, text: "" }; }
}
console.log("== Tiingo (key present:", !!KEY, ")");
for (const t of ["SWTSX","SCHD","SWVXX","SWPPX","SWISX","SWYJX","SWAGX","FXAIX","SPAXX","QCSTRX","TRRMX","VTSAX","VTIAX","VBTLX","VXF","AGG"]) {
  const r = await get(`https://api.tiingo.com/tiingo/daily/${t}/prices?startDate=2026-12-10`, { authorization: "Token " + KEY });
  let s = r.text.slice(0, 120);
  try { const j = JSON.parse(r.text); if (Array.isArray(j) && j.length) { const l = j[j.length - 1]; s = `${j.length} rows, last ${l.date.slice(0,10)} close ${l.close} adjClose ${l.adjClose}`; } } catch {}
  console.log(t.padEnd(7), r.status, s);
}
const hist = await get(`https://api.tiingo.com/tiingo/daily/FXAIX/prices?startDate=2022-09-30&endDate=2022-10-07`, { authorization: "Token " + KEY });
console.log("FXAIX Oct 2022:", hist.status, hist.text.slice(0, 200));

console.log("\n== TSP");
for (const u of ["https://www.tsp.gov/data/fund-price-history.json", "https://www.tsp.gov/data/fund-price-history.csv"]) {
  const r = await get(u); console.log(u, r.status, r.type, r.text.length, "\n", r.text.slice(0, 400).replace(/\s+/g, " "));
}

console.log("\n== Virginia Invest529");
for (const u of ["https://www.invest529.com/investment-options/portfolios-performance/stock-market/", "https://www.invest529.com/investment-options/portfolios-performance/target-enrollment/"]) {
  const r = await get(u); const i = r.text.indexOf("Historical Prices");
  console.log(u, r.status, r.text.length, "HistoricalPrices@", i, "\n", i > 0 ? r.text.slice(i, i + 700).replace(/\s+/g, " ") : r.text.slice(0, 200).replace(/\s+/g, " "));
  const links = [...new Set([...r.text.matchAll(/href="([^"]*(?:target|enrollment|20\d\d)[^"]*)"/gi)].map(m => m[1]))].slice(0, 25);
  console.log("links:", links.join(" "));
  const apis = [...new Set([...r.text.matchAll(/["'](\/[^"']*(?:api|price|nav)[^"']*)["']/gi)].map(m => m[1]))].slice(0, 20);
  console.log("api-ish:", apis.join(" "));
}

console.log("\n== NY 529");
for (const u of ["https://www.nysaves.org/price-and-performance/1003022/", "https://www.nysaves.org/home/funds/1003045.html"]) {
  const r = await get(u); const i = r.text.indexOf("Unit Price");
  console.log(u, r.status, r.text.length, "\n", i > 0 ? r.text.slice(i, i + 400).replace(/\s+/g, " ") : "");
  const apis = [...new Set([...r.text.matchAll(/["']((?:https?:)?\/\/[^"']*(?:api|price|fund|perf)[^"']*|\/[^"']*(?:api|price|perf)[^"']*\.(?:json|js)[^"']*)["']/gi)].map(m => m[1]))].slice(0, 25);
  console.log("api-ish:", apis.join(" "));
}
