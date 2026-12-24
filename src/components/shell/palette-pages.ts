/** Every page and tab, for the Ctrl/Cmd+K palette (plain module). Words in `also` match too. */
export interface PalettePage {
  href: string;
  label: string;
  /** The section it belongs to, shown beside a tab's name. */
  section?: string;
  also?: string;
  adminOnly?: boolean;
}

export const PALETTE_PAGES: PalettePage[] = [
  { href: "/overview", label: "Overview", also: "home dashboard net worth" },
  { href: "/accounts", label: "Accounts", also: "balances connections banks" },
  { href: "/accounts/coverage", label: "Data coverage", section: "Accounts", also: "gaps balance checks stale" },
  { href: "/accounts/cards", label: "Cards", section: "Accounts", also: "credit card use utilization limit closing date buffer" },
  { href: "/accounts/statements", label: "Statements", section: "Accounts", also: "reconcile lock statement balance tick off" },
  { href: "/transactions", label: "Transactions", also: "spending purchases" },
  { href: "/transactions/review", label: "Quick review", section: "Transactions", also: "needs review one by one" },
  { href: "/transactions/refunds", label: "Refunds", section: "Transactions", also: "returns money back expected" },
  { href: "/budget", label: "Budget", also: "envelopes safe to spend" },
  { href: "/budget/categories", label: "Categories", section: "Budget", also: "groups rename hide" },
  { href: "/budget/year", label: "Year", section: "Budget", also: "annual months side by side csv" },
  { href: "/reports", label: "Cash flow", section: "Reports", also: "income spending savings rate" },
  { href: "/reports/categories", label: "Categories", section: "Reports", also: "spending by category" },
  { href: "/reports/year-over-year", label: "Year over year", section: "Reports" },
  { href: "/reports/merchants", label: "Merchants", section: "Reports", also: "payees stores" },
  { href: "/reports/fees", label: "Fees", section: "Reports", also: "interest overdraft atm late bank charges" },
  { href: "/reports/flow", label: "Flow", section: "Reports", also: "sankey treemap where money goes" },
  { href: "/reports/custom", label: "Custom", section: "Reports", also: "saved reports watchlists tags filters" },
  { href: "/investments", label: "Investments", also: "holdings performance portfolio" },
  { href: "/recurring", label: "Bills & income", section: "Recurring", also: "recurring upcoming" },
  { href: "/recurring/subscriptions", label: "Subscriptions", section: "Recurring", also: "audit price" },
  { href: "/recurring/forecast", label: "Forecast", section: "Recurring", also: "cash flow low balance" },
  { href: "/planning", label: "Debt payoff", section: "Planning", also: "loans cards avalanche snowball" },
  { href: "/planning/goals", label: "Goals", section: "Planning", also: "sinking funds savings" },
  { href: "/planning/bonuses", label: "Bonuses", section: "Planning", also: "tax refund" },
  { href: "/planning/retirement", label: "Retirement", section: "Planning", also: "social security pension projection" },
  { href: "/taxes", label: "Tax year", section: "Taxes" },
  { href: "/taxes/paystubs", label: "Paystubs", section: "Taxes", also: "paperless w-2" },
  { href: "/taxes/pay-history", label: "Pay history", section: "Taxes", also: "raises salary" },
  { href: "/taxes/contributions", label: "401(k) & HSA", section: "Taxes", also: "retirement contributions limit" },
  { href: "/rules", label: "Rules", section: "Rules & Learning", also: "automation categorize split" },
  { href: "/rules/memory", label: "Merchant memory", section: "Rules & Learning" },
  { href: "/rules/ai", label: "AI categorizer", section: "Rules & Learning" },
  { href: "/rules/transfers", label: "Transfers", section: "Rules & Learning", also: "link pairs" },
  { href: "/import", label: "Import files", section: "Import", also: "csv pdf statements" },
  { href: "/import/email", label: "Email alerts", section: "Import", also: "imap synchrony" },
  { href: "/settings", label: "Your account", section: "Settings", also: "password two-factor 2fa profile" },
  { href: "/settings/notifications", label: "Notifications", section: "Settings", also: "push digest alerts" },
  { href: "/settings/household", label: "Household", section: "Settings", also: "members invite" },
  { href: "/settings/data", label: "Data & backup", section: "Settings", also: "export restore nightly" },
  { href: "/settings/system", label: "System", section: "Settings", also: "providers cron folders", adminOnly: true },
];

/**
 * The palette's matcher: every typed word must appear in the item's words (its keywords when it has
 * them, else its value), better at the start of a word. Scattered letters don't match. 0 = hidden.
 */
export function paletteMatch(value: string, search: string, keywords?: string[]): number {
  const words = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const text = ` ${(keywords?.length ? keywords.join(" ") : value).toLowerCase()}`;
  let score = 0;
  for (const w of words) {
    const at = text.indexOf(w);
    if (at < 0) return 0;
    const wordStart = text.indexOf(` ${w}`) >= 0;
    score += at === 1 ? 3 : wordStart ? 2 : 1;
  }
  return score / (words.length * 3);
}
