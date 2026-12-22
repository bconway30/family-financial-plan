// Reads an .xlsx or .csv file in the browser (no libraries; the file never leaves the device as a file) and
// turns the template's sheets into the JSON the import API expects. Also runs under Node for tests.

const td = new TextDecoder();

// ---------- zip ----------
async function inflateRaw(bytes) {
  const ds = new DecompressionStream("deflate-raw");
  const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}

async function unzip(buf, wanted) {
  const b = new Uint8Array(buf), v = new DataView(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("This isn't an .xlsx file (or it's damaged).");
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const files = {};
  for (let n = 0; n < count; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error("The .xlsx file is damaged.");
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = td.decode(b.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = b.subarray(start, start + csize);
    if (method === 0) files[name] = td.decode(data);
    else if (method === 8) files[name] = td.decode(await inflateRaw(data));
    else throw new Error("The .xlsx file uses an unsupported compression.");
  }
  return files;
}

// ---------- xlsx ----------
const unxml = s => s.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (m, e, d, h) =>
  d ? String.fromCodePoint(+d) : h ? String.fromCodePoint(parseInt(h, 16)) : { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[e.toLowerCase()]);
const attr = (s, k) => { const m = s.match(new RegExp(`(?:^|\\s)${k}="([^"]*)"`)); return m ? unxml(m[1]) : null; };
const texts = s => [...s.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => unxml(m[1])).join("");
const colIndex = ref => { let n = 0; for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

export async function readXlsx(buf) {
  const files = await unzip(buf, n => n === "xl/workbook.xml" || n === "xl/_rels/workbook.xml.rels" ||
    n === "xl/sharedStrings.xml" || /^xl\/worksheets\/[^/]+\.xml$/.test(n));
  const wb = files["xl/workbook.xml"], rels = files["xl/_rels/workbook.xml.rels"] || "";
  if (!wb) throw new Error("This isn't an .xlsx file (no workbook found).");
  const shared = files["xl/sharedStrings.xml"] ? [...files["xl/sharedStrings.xml"].matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map(m => texts(m[1].replace(/<rPh[\s\S]*?<\/rPh>/g, ""))) : [];
  const target = {};
  for (const m of rels.matchAll(/<Relationship\s[^>]*>/g)) target[attr(m[0], "Id")] = attr(m[0], "Target");
  const sheets = {};
  for (const m of wb.matchAll(/<sheet\s[^>]*\/?>/g)) {
    const name = attr(m[0], "name"), rid = attr(m[0], "r:id");
    let t = target[rid] || ""; t = t.startsWith("/") ? t.slice(1) : "xl/" + t.replace(/^\.\//, "");
    const xml = files[t];
    if (!xml) continue;
    const rows = [];
    for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const r = +attr(rm[1], "r") - 1;
      if (!rm[2] || !(r >= 0)) continue;
      const cells = [];
      for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(cm[1], "r"), type = attr(cm[1], "t"), inner = cm[2] || "";
        const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
        let val = null;
        if (type === "s" && vm) val = shared[+vm[1]] ?? null;
        else if (type === "inlineStr") val = texts(inner);
        else if (type === "str" && vm) val = unxml(vm[1]);
        else if (type === "b" && vm) val = vm[1] === "1";
        else if (type === "e") val = null;
        else if (vm) val = Number(vm[1]);
        if (ref) cells[colIndex(ref)] = val;
      }
      rows[r] = cells;
    }
    sheets[name] = rows;
  }
  return sheets;
}

// ---------- csv ----------
export function readCsv(text) {
  const rows = [];
  let row = [], f = "", q = false;
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

// ---------- template sheets -> import payload ----------
const norm = h => String(h ?? "").toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z0-9]/g, "");
const COLUMNS = {
  accounts: { accountlabel: "label", owner: "owner", provider: "provider", accounttype: "account_type", taxtreatment: "tax_treatment",
    goal: "goal", contributesregularly: "contributes", notes: "notes" },
  holdings: { accountlabel: "account", asofdate: "as_of", fundorsecurityname: "name", ticker: "ticker", unitsshares: "units",
    priceorunitvalue: "unit_value", marketvalue: "market_value", costbasis: "cost_basis", vested: "vested",
    interestrate: "interest_rate", maturitydate: "maturity", notes: "notes" },
  contributions: { accountlabel: "account", date: "date", type: "type", amount: "amount", notes: "notes" },
  profiles: { fundorsecurityname: "name", ticker: "ticker", stocks: "stocks_pct", bonds: "bonds_pct", cash: "cash_pct", us: "region_us",
    europe: "region_europe", developedasiapacific: "region_dev_apac", emergingasia: "region_em_asia", other: "region_other",
    ofwhichchina: "china_pct", china: "china_pct", employerstock: "employer_stock", category: "category", source: "profile_source", asof: "profile_as_of", notes: "notes" },
};
const DATE_FIELDS = new Set(["as_of", "maturity", "date", "profile_as_of"]);
// A row needs one of these to count; a row with only an account, a dropdown choice or a note is skipped with a notice.
const SUBSTANCE = { accounts: ["label"], holdings: ["name", "ticker", "units", "unit_value"], contributions: ["date", "amount"], profiles: ["name", "ticker"] };
const REQUIRED = { accounts: ["label", "owner"], holdings: ["account", "as_of", "name"], contributions: ["account", "date", "amount"], profiles: ["name"] };

// Excel serial day (1900 system) or a text date -> YYYY-MM-DD; anything else is passed through for the server to reject.
export function toDate(v) {
  if (typeof v === "number" && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000).toISOString().slice(0, 10);
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (m) return `${m[3].length === 2 ? "20" + m[3] : m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return s;
}

function sheetKind(name, header) {
  const n = norm(name);
  if (COLUMNS[n]) return n;
  const keys = header.map(norm);
  if (!keys.includes("accountlabel")) return null;          // e.g. the Lists and Read me sheets
  if (keys.includes("asofdate") && keys.includes("unitsshares")) return "holdings";
  if (keys.includes("accounttype") && keys.includes("goal")) return "accounts";
  if (keys.includes("type") && keys.includes("amount") && keys.includes("date")) return "contributions";
  return null;
}

export function toPayload(sheets) {
  const out = { accounts: [], holdings: [], contributions: [], profiles: [] }, found = [], skipped = [];
  for (const [name, rows] of Object.entries(sheets)) {
    const header = rows[0] || [];
    const kind = sheetKind(name, header);
    if (!kind) continue;
    const map = header.map(h => COLUMNS[kind][norm(h)] || null);
    const missing = REQUIRED[kind].filter(f => !map.includes(f));
    if (missing.length) throw new Error(`The ${name} sheet is missing column(s): ${missing.join(", ")}.`);
    found.push(kind);
    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r];
      if (!cells) continue;
      const o = { _row: r + 1 };
      let any = false;
      map.forEach((f, c) => {
        if (!f) return;
        let v = cells[c];
        if (v === null || v === undefined || (typeof v === "string" && !v.trim())) return;
        if (DATE_FIELDS.has(f)) v = toDate(v);
        o[f] = v;
        if (f !== "market_value") any = true;       // a row with only the formula's result is empty
      });
      if (!any) continue;
      if (SUBSTANCE[kind].some(f => f in o)) out[kind].push(o);
      else skipped.push({ sheet: name, row: r + 1, msg: "skipped: no " + (kind === "contributions" ? "date or amount" : kind === "holdings" ? "fund name, ticker or units" : kind === "profiles" ? "fund name or ticker" : "account label") });
    }
  }
  if (!found.length) throw new Error("No Accounts, Holdings, Contributions or Profiles sheet found. Use the upload template's column headings.");
  Object.defineProperty(out, "skipped", { value: skipped, enumerable: false });   // shown in the app, never sent
  return out;
}

export async function readFile(file) {
  const name = (file.name || "").toLowerCase();
  if (name.endsWith(".csv")) return toPayload({ [file.name.replace(/\.csv$/i, "")]: readCsv(await file.text()) });
  if (name.endsWith(".xlsx")) return toPayload(await readXlsx(await file.arrayBuffer()));
  throw new Error("Choose an .xlsx or .csv file.");
}
