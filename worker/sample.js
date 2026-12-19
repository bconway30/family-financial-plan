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
// [account, name, ticker, units now, price now, growth per year, flow type for quarterly additions or null]
const FUNDS = [
  ["Brendan Schwab Brokerage", "Schwab Total Stock Market Index", "SWTSX", 1450.25, 17.8, 0.09, "One-time deposit"],
  ["Brendan Schwab Brokerage", "Schwab US Dividend Equity ETF", "SCHD", 310, 29.4, 0.06, null],
  ["Brendan Schwab Brokerage", "Schwab Value Advantage Money Fund", "SWVXX", 2500, 1, 0, null],
  ["Brendan Schwab Roth IRA", "Schwab S&P 500 Index", "SWPPX", 520.4, 10.1, 0.1, "One-time deposit"],
  ["Brendan Schwab Roth IRA", "Schwab International Index", "SWISX", 180.75, 26.2, 0.05, null],
  ["Bethany Schwab Roth IRA", "Schwab Target 2055 Index", "SWYJX", 690.3, 21.5, 0.08, "One-time deposit"],
  ["Bethany Schwab Traditional IRA", "Schwab Total Stock Market Index", "SWTSX", 980, 17.8, 0.09, null],
  ["Bethany Schwab Traditional IRA", "Schwab US Aggregate Bond Index", "SWAGX", 820, 9.15, 0.01, null],
  ["Brendan Capital One CD", "12-month CD", null, 10000, 1, 0, null],
  ["Brendan Capital One HYSA", "360 Performance Savings", null, 15250, 1, 0, "One-time deposit"],
  ["Brendan T. Rowe Price 401(k)", "Retirement 2050 Trust (CIT)", null, 2150.6, 38.42, 0.08, "Employee payroll"],
  ["Brendan T. Rowe Price 401(k)", "Stable Value Fund (CIT)", null, 410.2, 12.05, 0.025, null],
  ["Brendan Fidelity Brokerage", "Fidelity 500 Index Fund", "FXAIX", 45.3, 215.4, 0.1, "Transfer in (from another account here)"],
  ["Brendan Fidelity Brokerage", "Fidelity Government Money Market", "SPAXX", 1200, 1, 0, null],
  ["Brendan Fidelity RSUs", "Employer stock (example)", "EXMPL", 120, 85, 0.12, null],
  ["Bethany TIAA 403(b)", "CREF Stock Account R1", "QCSTRX", 95.4, 520.1, 0.08, "Employee payroll"],
  ["Bethany TIAA 403(b)", "TIAA Traditional", null, 9800, 1, 0, null],
  ["Brendan TSP - Uniformed Services", "C Fund", null, 410.8, 98.77, 0.1, null],
  ["Brendan TSP - Uniformed Services", "G Fund", null, 900, 19.05, 0.04, null],
  ["Brendan TSP - Civilian", "L 2050 Fund", null, 1240.5, 42.6, 0.08, "Employee payroll"],
  ["Brendan TSP - Civilian", "S Fund", null, 120, 88.3, 0.07, null],
  ["BC NY 529", "Target Enrollment 2034/2035 Portfolio", null, 1520.3, 15.62, 0.06, "One-time deposit"],
  ["CC NY 529", "Target Enrollment 2036/2037 Portfolio", null, 980, 14.88, 0.07, "One-time deposit"],
  ["TC NY 529", "Target Enrollment 2036/2037 Portfolio", null, 975.5, 14.88, 0.07, "One-time deposit"],
  ["BC Virginia 529", "Target Enrollment 2034 Portfolio", null, 410, 21.3, 0.06, null],
  ["CC Virginia 529", "Target Enrollment 2037 Portfolio", null, 305, 19.95, 0.07, null],
  ["TC Virginia 529", "Target Enrollment 2037 Portfolio", null, 300.2, 19.95, 0.07, null],
];

export function sampleDates() {
  const d = [];
  for (let y = 2022; y <= 2026; y++) for (const md of ["03-31", "06-30", "09-30", "12-31"]) {
    const s = `${y}-${md}`;
    if (s >= "2022-12-31" && s <= "2026-09-30") d.push(s);
  }
  d.push("2026-11-30");
  return d;
}

// Deterministic wiggle so the history isn't a straight line.
const wiggle = (i, seed) => Math.sin(i * 1.7 + seed) * 0.04 + Math.sin(i * 0.6 + seed * 2) * 0.03;
const round = (x, p) => Math.round(x * 10 ** p) / 10 ** p;

export function samplePayload() {
  const dates = sampleDates(), n = dates.length - 1;
  const accounts = ACCOUNTS.map(([label, owner, provider, account_type, tax_treatment, goal, contributes], i) =>
    ({ _row: i + 2, label, owner, provider, account_type, tax_treatment, goal, contributes, notes: "Made-up sample" }));
  const holdings = [], contributions = [];
  FUNDS.forEach(([account, name, ticker, unitsNow, priceNow, growth, flowType], f) => {
    const years = i => (n - i) * 0.25 - (i === n ? 0 : 1 / 6);          // last step is 2 months
    // Accounts that receive money start smaller; others hold roughly the same units.
    const startShare = flowType ? 0.45 : 0.97;
    dates.forEach((as_of, i) => {
      const t = Math.min(1, i / n), price = priceNow === 1 ? 1 : round(priceNow * Math.exp(-growth * years(i) + (i === n ? 0 : wiggle(i, f))), 4);
      const units = round(unitsNow * (startShare + (1 - startShare) * t), 3);
      holdings.push({ _row: holdings.length + 2, account, as_of, name, ticker, units, unit_value: price, vested: "Yes" });
      if (flowType && i > 0) {
        const prevUnits = unitsNow * (startShare + (1 - startShare) * ((i - 1) / n));
        const amount = round((units - prevUnits) * price, 2);
        if (amount > 0) contributions.push({ _row: contributions.length + 2, account, date: as_of, type: flowType, amount });
        if (flowType === "Employee payroll" && amount > 0)
          contributions.push({ _row: contributions.length + 2, account, date: as_of, type: "Employer match/contribution", amount: round(amount * 0.4, 2) });
        if (flowType === "Transfer in (from another account here)" && amount > 0)
          contributions.push({ _row: contributions.length + 2, account: "Brendan Fidelity RSUs", date: as_of, type: "Transfer out (to another account here)", amount });
      }
    });
  });
  // Unvested RSUs: shown separately, left out of totals.
  holdings.push({ _row: holdings.length + 2, account: "Brendan Fidelity RSUs", as_of: "2026-11-30", name: "Employer stock (example)",
    ticker: "EXMPL", units: 200, unit_value: 85, vested: "No", notes: "Unvested; vests 2027-2029" });
  const cd = holdings.filter(h => h.account === "Brendan Capital One CD");
  for (const h of cd) { h.interest_rate = 0.041; h.maturity = "2027-06-15"; }
  return { accounts, holdings, contributions };
}
