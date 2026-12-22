// Allowed values (the upload template's Lists sheet). Kept here, not in the database, so adding a choice is a code change only.
export const LISTS = {
  category: ["US large cap", "US small/mid cap", "US total market", "International developed", "Emerging markets", "Global stocks",
    "Target-date / balanced", "Bonds", "Stable value", "Cash / money market", "Single stock", "Other"],
  owner: ["Brendan", "Bethany", "Joint"],
  account_type: ["Brokerage", "Roth IRA", "Traditional IRA", "401(k)", "403(b)", "TSP", "529 plan", "Certificate of deposit",
    "High-yield savings", "Stock plan (RSU)", "Other"],
  tax_treatment: ["Taxable", "Tax-deferred", "Roth", "529 (tax-free for education)", "Cash (interest taxable)"],
  goal: ["Retirement", "College - BC", "College - CC", "College - TC", "General investing", "Cash reserve"],
  contributes: ["Yes - every payday", "Yes - monthly", "Occasionally", "No"],
  flow_type: ["Employee payroll", "Employer match/contribution", "Recurring deposit", "One-time deposit", "Rollover in (from outside)",
    "Transfer in (from another account here)", "Transfer out (to another account here)", "Withdrawal", "Fee"],
};
export const CASH_TYPES = ["Certificate of deposit", "High-yield savings"];
// Direction of each cash-flow type: +1 money in, -1 money out. Transfers between our own accounts are "internal".
export const FLOW_SIGN = {
  "Employee payroll": 1, "Employer match/contribution": 1, "Recurring deposit": 1, "One-time deposit": 1, "Rollover in (from outside)": 1,
  "Transfer in (from another account here)": 1, "Transfer out (to another account here)": -1, "Withdrawal": -1, "Fee": -1,
};
export const INTERNAL_FLOWS = ["Transfer in (from another account here)", "Transfer out (to another account here)"];

// Case-insensitive match to the canonical spelling, or null.
export function pick(list, v) {
  const s = String(v ?? "").trim().toLowerCase();
  return LISTS[list].find(x => x.toLowerCase() === s) ?? null;
}
