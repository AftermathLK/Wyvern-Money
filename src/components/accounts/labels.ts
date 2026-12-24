import {
  Banknote,
  Building2,
  Car,
  CreditCard,
  FlaskConical,
  HandCoins,
  Home,
  Landmark,
  LineChart,
  PencilRuler,
  PiggyBank,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { AccountClass, ProviderId } from "@/lib/db/schema/enums";

export const ACCOUNT_CLASS_LABELS: Record<AccountClass, string> = {
  checking: "Checking",
  savings: "Savings",
  cash: "Cash",
  credit_card: "Credit card",
  loan: "Loan / mortgage",
  investment: "Brokerage",
  retirement: "Retirement",
  real_estate: "Real estate",
  vehicle: "Vehicle",
  other_asset: "Other asset",
  other_liability: "Other liability",
};

export const ACCOUNT_CLASS_ICONS: Record<AccountClass, LucideIcon> = {
  checking: Landmark,
  savings: PiggyBank,
  cash: Wallet,
  credit_card: CreditCard,
  loan: HandCoins,
  investment: LineChart,
  retirement: LineChart,
  real_estate: Home,
  vehicle: Car,
  other_asset: Banknote,
  other_liability: HandCoins,
};

export const LIABILITY_CLASSES: ReadonlySet<AccountClass> = new Set(["credit_card", "loan", "other_liability"]);

export const ACCOUNT_GROUPS: { key: string; label: string; classes: AccountClass[] }[] = [
  { key: "cash", label: "Cash", classes: ["checking", "savings", "cash"] },
  { key: "credit", label: "Credit cards", classes: ["credit_card"] },
  { key: "investments", label: "Investments", classes: ["investment", "retirement"] },
  { key: "property", label: "Property & other assets", classes: ["real_estate", "vehicle", "other_asset"] },
  { key: "loans", label: "Loans & liabilities", classes: ["loan", "other_liability"] },
];

export const PROVIDER_ICONS: Record<ProviderId, LucideIcon> = {
  plaid: Building2,
  snaptrade: LineChart,
  simplefin: Landmark,
  teller: Banknote,
  manual: PencilRuler,
  demo: FlaskConical,
};

export const CONNECTION_STATUS: Record<string, { label: string; className: string }> = {
  active: { label: "Healthy", className: "border-inflow/30 text-inflow" },
  error: { label: "Error", className: "border-outflow/40 text-outflow" },
  reauth_required: { label: "Needs sign-in", className: "border-warning/40 text-warning" },
  disabled: { label: "Disabled", className: "border-border text-muted-foreground" },
};

export const SYNC_STATUS: Record<string, string> = {
  running: "text-sky-400",
  success: "text-inflow",
  partial: "text-warning",
  error: "text-outflow",
  skipped: "text-muted-foreground",
};

/** Load a third-party <script> once (Plaid Link). */
const scriptCache = new Map<string, Promise<void>>();
export function loadScript(src: string): Promise<void> {
  let p = scriptCache.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src;
      el.async = true;
      // Plaid's script passes the page's nonce on to what it adds itself (the page's policy: `http/csp.ts`).
      el.nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce ?? "";
      el.onload = () => resolve();
      el.onerror = () => {
        scriptCache.delete(src);
        reject(new Error(`Could not load ${new URL(src).host}. Check your network or content blockers.`));
      };
      document.head.appendChild(el);
    });
    scriptCache.set(src, p);
  }
  return p;
}
