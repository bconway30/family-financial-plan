// One-off check of price sources (round 2: NY 529 data source, Virginia 529 portfolio pages). Public data only.
const UA = { "user-agent": "Mozilla/5.0 (compatible; family-financial-plan price check)" };
const get = async (u, h = {}) => { try { const r = await fetch(u, { headers: { ...UA, ...h } }); return { s: r.status, t: await r.text(), ct: r.headers.get("content-type") }; } catch (e) { return { s: "ERR " + e.message, t: "" }; } };

const js = await get("https://www.nysaves.org/scripts/global/FundApiDataManager.js");
console.log("NY js", js.s, js.t.length);
for (const m of js.t.matchAll(/(https?:\/\/[^"'`\s]+|\/[a-zA-Z0-9_\-\/]*(?:api|Api|fund|Fund|perf|price)[a-zA-Z0-9_\-\/.?=&{}$]*)/g)) console.log("  url:", m[1]);
const i = js.t.search(/fetch\(|ajax|XMLHttpRequest/);
console.log("  around fetch:", js.t.slice(Math.max(0, i - 600), i + 900).replace(/\s+/g, " "));

const page = await get("https://www.nysaves.org/price-and-performance/1003045/");
for (const m of page.t.matchAll(/x-data="([^"]{0,300})"/g)) console.log("NY x-data:", m[1]);
for (const m of page.t.matchAll(/(fundId|FundId|fund_id|apiBase|ApiBase)[^;]{0,200}/g)) console.log("NY cfg:", m[0].replace(/\s+/g, " "));

const te = await get("https://www.invest529.com/investment-options/portfolios-performance/target-enrollment/");
const hrefs = [...new Set([...te.t.matchAll(/href="([^"#]+)"/g)].map(m => m[1]).filter(h => /portfolio|enrollment|20[3-4]\d/i.test(h)))];
console.log("VA target links:", hrefs.join(" "));
for (const m of te.t.matchAll(/<option[^>]*value="([^"]*)"[^>]*>([^<]*)</g)) console.log("VA option:", m[1], m[2].trim());
const k = te.t.search(/20(34|37)/); console.log("VA around 2034/2037:", te.t.slice(Math.max(0, k - 300), k + 500).replace(/\s+/g, " "));
