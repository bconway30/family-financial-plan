// MADE-UP sample data for the preview site and tests: the family's account list with invented holdings,
// quarter-end snapshots from Dec 2022 to Sep 2026 plus Nov 2026, and quarterly contributions.
// Nothing here is real; refused on production (see index.js).

const ACCOUNTS = [
  ["Brendan Schwab Brokerage", "Brendan", "Schwab", "Brokerage", "Taxable", "General investing", "Occasionally"],
  ["Brendan Schwab Roth IRA", "Brendan", "Schwab", "Roth IRA", "Roth", "Retirement", "Occasionally"],
  ["Bethany Schwab Roth IRA", "Bethany", "Schwab", "Roth IRA", "Roth", "Retirement", "Occasionally"],
  ["Bethany Schwab Traditional IRA", "Bethany", "Schwab", "Traditional IRA", "Tax-deferred", "Retirement", "No"],
  ["Brendan Capital One CD", "Brendan", "Capital One", "Certificate of deposit", "Cash (interest taxable)", "Cash reserve", "No"],
  ["Brendan Capital One HYSA", "Brendan", "Capital One", "High-yield savings", "Cash (interest taxable)", "Cash reserve", "Occasionally"],
  ["Brendan T. Rowe Price 401(k)", "Brendan", "T. Rowe Price", "401(k)", "Tax-deferred", "Retirement", "Yes - every payday"],
  ["Brendan Fidelity Brokerage", "Brendan", "Fidelity NetBenefits", "Brokerage", "Taxable", "General investing", "Occasionally"],
  ["Brendan Fidelity RSUs", "Brendan", "Fidelity NetBenefits", "Stock plan (RSU)", "Taxable", "General investing", "No"],
  ["Bethany TIAA 403(b)", "Bethany", "TIAA", "403(b)", "Tax-deferred", "Retirement", "Yes - every payday"],
  ["Brendan TSP - Uniformed Services", "Brendan", "Thrift Savings Plan", "TSP", "Tax-deferred", "Retirement", "No"],
  ["Brendan TSP - Civilian", "Brendan", "Thrift Savings Plan", "TSP", "Tax-deferred", "Retirement", "Yes - every payday"],
  ["BC NY 529", "Joint", "NY 529 (NYSaves)", "529 plan", "529 (tax-free for education)", "College - BC", "Yes - monthly"],
  ["CC NY 529", "Joint", "NY 529 (NYSaves)", "529 plan", "529 (tax-free for education)", "College - CC", "Yes - monthly"],
  ["TC NY 529", "Joint", "NY 529 (NYSaves)", "529 plan", "529 (tax-free for education)", "College - TC", "Yes - monthly"],
  ["BC Virginia 529", "Joint", "Virginia 529 (Invest529)", "529 plan", "529 (tax-free for education)", "College - BC", "Occasionally"],
  ["CC Virginia 529", "Joint", "Virginia 529 (Invest529)", "529 plan", "529 (tax-free for education)", "College - CC", "Occasionally"],
  ["TC Virginia 529", "Joint", "Virginia 529 (Invest529)", "529 plan", "529 (tax-free for education)", "College - TC", "Occasionally"],
];
// [account, name, ticker, units on Nov 30, price on Nov 30]
const FUNDS = [
  ["Brendan Schwab Brokerage", "Schwab Total Stock Market Index", "SWTSX", 1450.25, 17.8],
  ["Brendan Schwab Brokerage", "Schwab US Dividend Equity ETF", "SCHD", 310, 29.4],
  ["Brendan Schwab Brokerage", "Schwab Value Advantage Money Fund", "SWVXX", 2500, 1],
  ["Brendan Schwab Roth IRA", "Schwab S&P 500 Index", "SWPPX", 520.4, 10.1],
  ["Brendan Schwab Roth IRA", "Schwab International Index", "SWISX", 180.75, 26.2],
  ["Bethany Schwab Roth IRA", "Schwab Target 2055 Index", "SWYJX", 690.3, 21.5],
  ["Bethany Schwab Traditional IRA", "Schwab Total Stock Market Index", "SWTSX", 980, 17.8],
  ["Bethany Schwab Traditional IRA", "Schwab US Aggregate Bond Index", "SWAGX", 820, 9.15],
  ["Brendan Capital One CD", "12-month CD", null, 10000, 1],
  ["Brendan Capital One HYSA", "360 Performance Savings", null, 15250, 1],
  ["Brendan T. Rowe Price 401(k)", "Retirement 2050 Trust (CIT)", null, 2150.6, 38.42],
  ["Brendan T. Rowe Price 401(k)", "Stable Value Fund (CIT)", null, 410.2, 12.05],
  ["Brendan Fidelity Brokerage", "Fidelity 500 Index Fund", "FXAIX", 45.3, 215.4],
  ["Brendan Fidelity Brokerage", "Fidelity Government Money Market", "SPAXX", 1200, 1],
  ["Brendan Fidelity RSUs", "Employer stock (example)", "EXMPL", 60, 85],
  ["Bethany TIAA 403(b)", "CREF Stock Account R1", "QCSTRX", 95.4, 520.1],
  ["Bethany TIAA 403(b)", "TIAA Traditional", null, 9800, 1],
  ["Brendan TSP - Uniformed Services", "C Fund", null, 410.8, 98.77],
  ["Brendan TSP - Uniformed Services", "G Fund", null, 900, 19.05],
  ["Brendan TSP - Civilian", "L 2050 Fund", null, 1240.5, 42.6],
  ["Brendan TSP - Civilian", "S Fund", null, 120, 88.3],
  ["BC NY 529", "Target Enrollment 2034/2035 Portfolio", null, 1520.3, 15.62],
  ["CC NY 529", "Target Enrollment 2036/2037 Portfolio", null, 980, 14.88],
  ["TC NY 529", "Target Enrollment 2036/2037 Portfolio", null, 975.5, 14.88],
  ["BC Virginia 529", "Target Enrollment 2033 Portfolio", null, 410, 21.3],
  ["CC Virginia 529", "Target Enrollment 2036 Portfolio", null, 305, 19.95],
  ["TC Virginia 529", "Target Enrollment 2036 Portfolio", null, 300.2, 19.95],
];
// Which holding a deposit into an account buys (first fund of the account otherwise).
const BUYS = { "Brendan Fidelity Brokerage": "Fidelity 500 Index Fund", "Brendan Capital One HYSA": "360 Performance Savings" };

export const SAMPLE_DATES = ["2026-09-30", "2026-10-31", "2026-11-30"];
export function sampleDates() { return SAMPLE_DATES; }
const round = (x, p) => Math.round(x * 10 ** p) / 10 ** p;
// Prices a month and two months earlier (made up): a dip in October, recovery in November.
const PRICE_MULT = { "2026-09-30": 0.97, "2026-10-31": 0.95, "2026-11-30": 1 };

/** Made-up contributions covering every kind the app handles. */
function sampleFlows() {
  const f = [];
  const add = (account, date, type, amount, notes = "") => f.push({ account, date, type, amount, notes });
  for (const d of ["2026-10-02", "2026-10-16", "2026-10-30", "2026-11-13", "2026-11-27"]) {            // paydays, every 2 weeks
    add("Brendan T. Rowe Price 401(k)", d, "Employee payroll", 900); add("Brendan T. Rowe Price 401(k)", d, "Employer match/contribution", 450);
    add("Bethany TIAA 403(b)", d, "Employee payroll", 600); add("Bethany TIAA 403(b)", d, "Employer match/contribution", 300);
    add("Brendan TSP - Civilian", d, "Employee payroll", 500); add("Brendan TSP - Civilian", d, "Employer match/contribution", 250);
  }
  for (const d of ["2026-10-01", "2026-11-02"]) for (const k of ["BC", "CC", "TC"]) add(`${k} NY 529`, d, "Recurring deposit", 250, "Monthly 529 deposit");
  add("CC Virginia 529", "2026-11-20", "One-time deposit", 500, "Birthday gift");
  add("Brendan Schwab Brokerage", "2026-10-09", "One-time deposit", 1000);
  add("Brendan Fidelity RSUs", "2026-11-10", "Transfer out (to another account here)", 5100, "Sold 60 vested shares");
  add("Brendan Fidelity Brokerage", "2026-11-10", "Transfer in (from another account here)", 5100, "RSU sale proceeds");
  add("Brendan Capital One HYSA", "2026-10-20", "Withdrawal", 2000, "Home repair");
  add("Brendan Capital One HYSA", "2026-11-03", "One-time deposit", 1000);
  return f;
}

export function samplePayload() {
  const accounts = ACCOUNTS.map(([label, owner, provider, account_type, tax_treatment, goal, contributes], i) =>
    ({ _row: i + 2, label, owner, provider, account_type, tax_treatment, goal, contributes, notes: "Made-up sample" }));
  const flows = sampleFlows();
  const buys = a => BUYS[a] || FUNDS.find(f => f[0] === a)[1];
  const holdings = [];
  for (const [account, name, ticker, unitsNow, priceNow] of FUNDS) {
    for (const as_of of SAMPLE_DATES) {
      const price = priceNow === 1 ? 1 : round(priceNow * PRICE_MULT[as_of], 4);
      let units = unitsNow;
      if (buys(account) === name) {                                    // undo money that arrived after this date
        for (const f of flows.filter(f => f.account === account && f.date > as_of)) {
          const sign = /^(Transfer out|Withdrawal|Fee)/.test(f.type) ? -1 : 1;
          units -= sign * f.amount / priceNow;
        }
      }
      if (account === "Brendan Fidelity RSUs" && as_of < "2026-11-10") units = 120;     // 60 sold on Nov 10
      holdings.push({ _row: holdings.length + 2, account, as_of, name, ticker, units: round(units, 3), unit_value: price, vested: "Yes" });
    }
  }
  for (const as_of of SAMPLE_DATES)                                    // unvested RSUs: shown separately, not in totals
    holdings.push({ _row: holdings.length + 2, account: "Brendan Fidelity RSUs", as_of, name: "Employer stock (example)",
      ticker: "EXMPL", units: 200, unit_value: round(85 * PRICE_MULT[as_of], 4), vested: "No", notes: "Unvested; vests 2027-2029" });
  for (const h of holdings.filter(h => h.account === "Brendan Capital One CD")) { h.interest_rate = 0.041; h.maturity = "2027-06-15"; }
  const contributions = flows.map((f, i) => ({ _row: i + 2, ...f }));
  return { accounts, holdings, contributions };
}

// A payday schedule so estimates appear after the latest upload.
export const SAMPLE_SCHEDULE = { account: "Brendan T. Rowe Price 401(k)", frequency: "Every 2 weeks", first_date: "2026-10-02",
  employee_cents: 90000, employer_cents: 45000 };

// Made-up planning inputs for the preview site's Goals tab.
export const SAMPLE_PLAN = {
  rental: { rent_monthly: 2500, mgmt_pct: 8, upkeep_pct: 5, pi_monthly: 1600, escrow_monthly: 450, payoff: "2048-06", balance: 240000, value: 420000 },
  social_security: { you: 30000, you_start: 2053, spouse: 22000, spouse_start: 2055 },
};

// Made-up budget for the preview site: a weekly allowance, monthly plan amounts and ~3 months of transactions.
export const SAMPLE_BUDGET_PLAN = { allowance_cents: 60000, monthly: { Paychecks: 910000, Mortgage: 260000, Electric: 24000, "Life insurance": 31000,
  "Cable & internet": 14000, Subscriptions: 4500, Gifts: 50000, "Home improvements": 50000, "Savings & investing": 150000, "529 contributions": 50000 } };
export function sampleBudgetTxns() {
  const checking = [], card = [];
  const add = (list, date, description, cents, bank_category = null) => list.push({ date, description, amount_cents: cents, bank_category });
  const d = (m, day) => `2026-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  let seed = 7; const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  for (const m of [10, 11, 12]) {
    add(checking, d(m, 1), "SAMPLE MORTGAGE CO PAYMENT", -260000);
    add(checking, d(m, 5), "SAMPLE ELECTRIC UTILITY", -Math.round(18000 + rnd() * 9000));
    add(checking, d(m, 8), "SAMPLE AUTO HOME INSURANCE", -31000);
    add(checking, d(m, 12), "SAMPLE WIRELESS + INTERNET", -14000);
    add(checking, d(m, 15), "TRANSFER TO SAMPLE BROKERAGE", -150000);
    add(checking, d(m, 20), "SAMPLE 529 PLAN CONTRIBUTION", -50000);
    add(checking, d(m, 25), "CHASE CREDIT CRD AUTOPAY", -Math.round(240000 + rnd() * 40000));
    add(card, d(m, 3), "SAMPLE STREAMING SERVICE", -1599, "Entertainment");
    for (const day of [2, 16]) add(checking, d(m, day + 1), "SAMPLE EMPLOYER PAYROLL", 455000);
    for (let day = 1; day <= 28; day += 7) {
      add(card, d(m, day + 1), "SAMPLE GROCERY MARKET", -Math.round(15000 + rnd() * 8000), "Groceries");
      add(card, d(m, day + 3), "SAMPLE CAFE", -Math.round(2500 + rnd() * 4000), "Food & Drink");
      add(card, d(m, day + 4), "SAMPLE FUEL STATION", -Math.round(4500 + rnd() * 2000), "Gas");
      if (rnd() > 0.5) add(card, d(m, day + 5), "SAMPLE ONLINE STORE", -Math.round(3000 + rnd() * 12000), "Shopping");
      if (rnd() > 0.7) add(card, d(m, day + 6), "SAMPLE KIDS ACTIVITY", -Math.round(4000 + rnd() * 6000));
    }
    if (m === 12) add(card, d(m, 14), "SAMPLE TOY STORE GIFTS", -42000, "Gifts & Donations");
    if (m === 11) add(card, d(m, 9), "SAMPLE HARDWARE STORE", -31500, "Home");
    add(card, d(m, 26), "Payment Thank You-Mobile", Math.round(240000 + rnd() * 40000));
  }
  return [["Checking (sample)", checking], ["Card (sample)", card]];
}
