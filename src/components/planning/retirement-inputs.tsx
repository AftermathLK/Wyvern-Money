"use client";

import { Plus, X } from "lucide-react";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { RetirementPageData } from "@/lib/data/retirement";
import {
  AGE_MAX,
  AGE_MIN,
  AMOUNT_MAX,
  DEFAULT_ACCOUNT_CLASSES,
  DEFAULT_RATES,
  EVENTS_MAX,
  INCOMES_MAX,
  INFLATION_MAX_BPS,
  LABEL_MAX,
  parseRateBps,
  rateText,
  RETURN_MAX_BPS,
  RETURN_MIN_BPS,
  startOf,
  VOLATILITY_MAX_BPS,
  type RetirementPlan,
} from "@/lib/finance/retirement";
import { formatCents, parseMoneyToCents, type Cents } from "@/lib/money";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------------------------------------ */
/* The draft: what's typed, as typed                                                                 */
/* ------------------------------------------------------------------------------------------------ */

export interface IncomeDraft {
  key: string;
  label: string;
  amount: string;
  fromAge: string;
  inflates: boolean;
}

export interface EventDraft {
  key: string;
  label: string;
  amount: string;
  out: boolean;
  age: string;
  yearly: boolean;
  untilAge: string;
}

export interface Draft {
  name: string;
  birthYear: string;
  retireAge: string;
  endAge: string;
  accountIds: string[];
  other: string;
  contribution: string;
  spending: string;
  ret: string;
  retiredRet: string;
  swings: string;
  retiredSwings: string;
  inflation: string;
  incomes: IncomeDraft[];
  events: EventDraft[];
}

/** A row's key (and its fields' ids): the same on the server and in the browser, and not one the list already has. */
const freshKey = (prefix: string, rows: { key: string }[]) => {
  for (let n = rows.length; ; n++) if (!rows.some((r) => r.key === `${prefix}${n}`)) return `${prefix}${n}`;
};
const moneyText = (cents: Cents) => (cents ? (cents / 100).toFixed(2).replace(/\.00$/, "") : "");

export function newDraft(data: RetirementPageData, name: string): Draft {
  return {
    name,
    birthYear: data.birthYear ? String(data.birthYear) : "",
    retireAge: "65",
    endAge: "95",
    accountIds: data.accounts.filter((a) => DEFAULT_ACCOUNT_CLASSES.has(a.accountClass)).map((a) => a.id),
    other: "",
    contribution: "",
    spending: "",
    ret: rateText(DEFAULT_RATES.returnBps),
    retiredRet: rateText(DEFAULT_RATES.retiredReturnBps),
    swings: rateText(DEFAULT_RATES.volatilityBps),
    retiredSwings: rateText(DEFAULT_RATES.retiredVolatilityBps),
    inflation: rateText(DEFAULT_RATES.inflationBps),
    incomes: [],
    events: [],
  };
}

export function draftOf(name: string, p: RetirementPlan): Draft {
  return {
    name,
    birthYear: String(p.birthYear),
    retireAge: String(p.retireAge),
    endAge: String(p.endAge),
    accountIds: p.accountIds,
    other: moneyText(p.otherCents),
    contribution: moneyText(p.contributionCents),
    spending: moneyText(p.spendingCents),
    ret: rateText(p.returnBps),
    retiredRet: rateText(p.retiredReturnBps),
    swings: rateText(p.volatilityBps),
    retiredSwings: rateText(p.retiredVolatilityBps),
    inflation: rateText(p.inflationBps),
    incomes: p.incomes.map((i, n) => ({ key: `i${n}`, label: i.label, amount: moneyText(i.cents), fromAge: String(i.fromAge), inflates: i.inflates })),
    events: p.events.map((e, n) => ({
      key: `e${n}`,
      label: e.label,
      amount: moneyText(Math.abs(e.cents)),
      out: e.cents < 0,
      age: String(e.age),
      yearly: e.untilAge !== null,
      untilAge: e.untilAge !== null ? String(e.untilAge) : "",
    })),
  };
}

/** A typed amount: 0 when empty, null when it doesn't read as one. */
function amountOf(text: string): Cents | null {
  if (!text.trim()) return 0;
  const c = parseMoneyToCents(text);
  return c != null && c >= 0 && c <= AMOUNT_MAX ? c : null;
}
function ageOf(text: string): number | null {
  if (!/^\d{1,3}$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= AGE_MIN && n <= AGE_MAX ? n : null;
}
function rateOf(text: string, min: number, max: number): number | null {
  const bps = parseRateBps(text);
  return bps !== null && bps >= min && bps <= max ? bps : null;
}

/**
 * What the draft says, field by field: the plan when every field reads, and the fields that don't (by key:
 * `birthYear`, `income:<key>:amount`, …).
 */
export function readDraft(d: Draft, thisYear: number): { plan: RetirementPlan | null; bad: Set<string> } {
  const bad = new Set<string>();
  const need = <T,>(key: string, v: T | null): T => {
    if (v === null) bad.add(key);
    return v as T;
  };
  const birthYear = need("birthYear", /^\d{4}$/.test(d.birthYear.trim()) && Math.abs(thisYear - Number(d.birthYear)) <= AGE_MAX ? Number(d.birthYear) : null);
  const retireAge = need("retireAge", ageOf(d.retireAge));
  const endAge = need("endAge", ageOf(d.endAge));
  if (retireAge !== null && endAge !== null && endAge <= retireAge) bad.add("endAge");
  const plan: RetirementPlan = {
    birthYear,
    retireAge,
    endAge,
    accountIds: d.accountIds,
    otherCents: need("other", amountOf(d.other)),
    contributionCents: need("contribution", amountOf(d.contribution)),
    spendingCents: need("spending", amountOf(d.spending)),
    returnBps: need("ret", rateOf(d.ret, RETURN_MIN_BPS, RETURN_MAX_BPS)),
    retiredReturnBps: need("retiredRet", rateOf(d.retiredRet, RETURN_MIN_BPS, RETURN_MAX_BPS)),
    volatilityBps: need("swings", rateOf(d.swings, 0, VOLATILITY_MAX_BPS)),
    retiredVolatilityBps: need("retiredSwings", rateOf(d.retiredSwings, 0, VOLATILITY_MAX_BPS)),
    inflationBps: need("inflation", rateOf(d.inflation, 0, INFLATION_MAX_BPS)),
    incomes: d.incomes.map((i) => ({
      label: need(`income:${i.key}:label`, i.label.trim() && i.label.trim().length <= LABEL_MAX ? i.label.trim() : null),
      cents: need(`income:${i.key}:amount`, amountOf(i.amount) || null),
      fromAge: need(`income:${i.key}:fromAge`, ageOf(i.fromAge)),
      inflates: i.inflates,
    })),
    events: d.events.map((e) => {
      const at = need(`event:${e.key}:age`, ageOf(e.age));
      const until = e.yearly ? need(`event:${e.key}:untilAge`, ageOf(e.untilAge)) : null;
      if (at !== null && until !== null && until < at) bad.add(`event:${e.key}:untilAge`);
      const cents = need(`event:${e.key}:amount`, amountOf(e.amount) || null);
      return {
        label: need(`event:${e.key}:label`, e.label.trim() && e.label.trim().length <= LABEL_MAX ? e.label.trim() : null),
        cents: e.out ? -cents : cents,
        age: at,
        untilAge: until,
      };
    }),
  };
  return { plan: bad.size ? null : plan, bad };
}

/* ------------------------------------------------------------------------------------------------ */
/* The form                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

function Field({ id, label, children, className }: { id: string; label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("grid min-w-0 gap-1", className)}>
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  );
}

function TextInput({ id, value, onChange, bad, suffix, prefix, className, label, ...rest }: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  bad?: boolean;
  suffix?: string;
  prefix?: string;
  className?: string;
  label?: string;
  inputMode?: "decimal" | "numeric" | "text";
  placeholder?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      {prefix && <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">{prefix}</span>}
      <Input
        id={id}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={bad || undefined}
        className={cn("h-8", rest.inputMode !== "text" && "num text-right", prefix && (prefix.length > 1 ? "pl-11" : "pl-6"), suffix && "pr-7")}
        {...rest}
      />
      {suffix && <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">{suffix}</span>}
    </div>
  );
}

function Section({ title, children, hint }: { title: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <section className="grid gap-3 border-t border-hairline pt-4 first:border-t-0 first:pt-0">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function Suggestion({ children, onUse }: { children: React.ReactNode; onUse: () => void }) {
  return (
    <p className="text-xs text-muted-foreground">
      {children}{" "}
      <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={onUse}>
        Use it
      </button>
    </p>
  );
}

const ACCOUNT_KIND: Record<string, string> = { retirement: "Retirement", investment: "Investment", savings: "Savings", checking: "Checking", cash: "Cash" };

export function RetirementInputs({
  draft,
  set,
  bad,
  data,
  currency,
}: {
  draft: Draft;
  set: (d: Draft) => void;
  bad: Set<string>;
  data: RetirementPageData;
  currency: string;
}) {
  const patch = (p: Partial<Draft>) => set({ ...draft, ...p });
  const picked = new Set(draft.accountIds);
  const start = startOf({ accountIds: draft.accountIds, otherCents: amountOf(draft.other) ?? 0 }, data.accounts);
  const setIncome = (key: string, p: Partial<IncomeDraft>) => patch({ incomes: draft.incomes.map((i) => (i.key === key ? { ...i, ...p } : i)) });
  const setEvent = (key: string, p: Partial<EventDraft>) => patch({ events: draft.events.map((e) => (e.key === key ? { ...e, ...p } : e)) });
  const addIncome = (label: string, fromAge: string, inflates: boolean) =>
    patch({ incomes: [...draft.incomes, { key: freshKey("i", draft.incomes), label, amount: "", fromAge, inflates }] });
  const fromStubs = data.fromPaystubs;
  const money = (c: Cents) => formatCents(c, { currency, hideCents: true });

  return (
    <div className="grid gap-5">
      <Section title="You">
        <div className="grid grid-cols-3 gap-2">
          <Field id="ret-born" label="Born in">
            <TextInput id="ret-born" value={draft.birthYear} onChange={(v) => patch({ birthYear: v })} bad={bad.has("birthYear")} inputMode="numeric" placeholder="1985" />
          </Field>
          <Field id="ret-retire" label="Retire at">
            <TextInput id="ret-retire" value={draft.retireAge} onChange={(v) => patch({ retireAge: v })} bad={bad.has("retireAge")} inputMode="numeric" />
          </Field>
          <Field id="ret-end" label="Plan to age">
            <TextInput id="ret-end" value={draft.endAge} onChange={(v) => patch({ endAge: v })} bad={bad.has("endAge")} inputMode="numeric" />
          </Field>
        </div>
      </Section>

      <Section title="Savings today" hint="Balances as they stand now, in accounts you can see.">
        {data.accounts.length ? (
          // grid-cols-1 = minmax(0, 1fr): a long account name truncates instead of widening the whole card.
          <ul className="grid grid-cols-1 gap-1.5">
            {data.accounts.map((a) => (
              <li key={a.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  id={`ret-acct-${a.id}`}
                  checked={picked.has(a.id)}
                  onCheckedChange={(on) => patch({ accountIds: on ? [...draft.accountIds, a.id] : draft.accountIds.filter((id) => id !== a.id) })}
                />
                <Label htmlFor={`ret-acct-${a.id}`} className="min-w-0 flex-1 font-normal">
                  <span className="truncate">{a.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {ACCOUNT_KIND[a.accountClass] ?? a.accountClass}
                    {a.mask && ` ···· ${a.mask}`}
                  </span>
                </Label>
                <Money cents={a.balanceCents} currency={currency} hideCents className="text-xs text-muted-foreground" />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">No savings or investment accounts here yet.</p>
        )}
        <Field id="ret-other" label="Saved elsewhere">
          <TextInput id="ret-other" value={draft.other} onChange={(v) => patch({ other: v })} bad={bad.has("other")} inputMode="decimal" prefix={currency} placeholder="0" className="w-40" />
        </Field>
        <p className="flex justify-between text-sm">
          <span className="text-muted-foreground">Starting from</span>
          <Money cents={start} currency={currency} hideCents className="font-medium" />
        </p>
      </Section>

      <Section
        title="Until you retire"
        hint="Return: the average year. Ups and downs: how far a usual year strays from it (one standard deviation). Stocks alone have swung about 15–20% a year, a mix with bonds less; 0 is a steady return."
      >
        <div className="grid grid-cols-2 gap-2">
          <Field id="ret-contrib" label="Put in a year">
            <TextInput id="ret-contrib" value={draft.contribution} onChange={(v) => patch({ contribution: v })} bad={bad.has("contribution")} inputMode="decimal" prefix={currency} placeholder="0" />
          </Field>
          <Field id="ret-return" label="Return a year">
            <TextInput id="ret-return" value={draft.ret} onChange={(v) => patch({ ret: v })} bad={bad.has("ret")} inputMode="decimal" suffix="%" />
          </Field>
          <Field id="ret-swings" label="Ups and downs" className="col-start-2">
            <TextInput id="ret-swings" value={draft.swings} onChange={(v) => patch({ swings: v })} bad={bad.has("swings")} inputMode="decimal" prefix="±" suffix="%" />
          </Field>
        </div>
        {fromStubs && (
          <Suggestion onUse={() => patch({ contribution: moneyText(fromStubs.retirementCents + fromStubs.hsaCents) })}>
            Your {fromStubs.year} paystubs: {money(fromStubs.retirementCents)} into the 401(k)
            {fromStubs.hsaCents > 0 && ` and ${money(fromStubs.hsaCents)} into the HSA`}.
          </Suggestion>
        )}
      </Section>

      <Section title="In retirement" hint="Spending before taxes: put what taxes will take in it.">
        <div className="grid grid-cols-2 gap-2">
          <Field id="ret-spend" label="Spend a year">
            <TextInput id="ret-spend" value={draft.spending} onChange={(v) => patch({ spending: v })} bad={bad.has("spending")} inputMode="decimal" prefix={currency} placeholder="0" />
          </Field>
          <Field id="ret-retired-return" label="Return a year">
            <TextInput id="ret-retired-return" value={draft.retiredRet} onChange={(v) => patch({ retiredRet: v })} bad={bad.has("retiredRet")} inputMode="decimal" suffix="%" />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field id="ret-inflation" label="Inflation a year">
            <TextInput id="ret-inflation" value={draft.inflation} onChange={(v) => patch({ inflation: v })} bad={bad.has("inflation")} inputMode="decimal" suffix="%" />
          </Field>
          <Field id="ret-retired-swings" label="Ups and downs">
            <TextInput id="ret-retired-swings" value={draft.retiredSwings} onChange={(v) => patch({ retiredSwings: v })} bad={bad.has("retiredSwings")} inputMode="decimal" prefix="±" suffix="%" />
          </Field>
        </div>
        {data.spendingCents !== null && (
          <Suggestion onUse={() => patch({ spending: moneyText(Math.round(data.spendingCents! / 100) * 100) })}>
            Spending you see now: about {money(data.spendingCents)} a year.
          </Suggestion>
        )}
      </Section>

      <Section title="Income in retirement" hint="Social Security (your estimate is on your statement at ssa.gov), pensions, rent. A year, in today's money.">
        {draft.incomes.map((i) => (
          <div key={i.key} className="grid gap-2 rounded-lg border border-hairline p-2.5">
            <div className="flex items-center gap-2">
              <TextInput id={`ret-inc-${i.key}`} label="Name" value={i.label} onChange={(v) => setIncome(i.key, { label: v })} bad={bad.has(`income:${i.key}:label`)} inputMode="text" className="flex-1" />
              <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Remove ${i.label || "income"}`} onClick={() => patch({ incomes: draft.incomes.filter((x) => x.key !== i.key) })}>
                <X />
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field id={`ret-inc-${i.key}-amount`} label="A year">
                <TextInput id={`ret-inc-${i.key}-amount`} value={i.amount} onChange={(v) => setIncome(i.key, { amount: v })} bad={bad.has(`income:${i.key}:amount`)} inputMode="decimal" prefix={currency} placeholder="0" />
              </Field>
              <Field id={`ret-inc-${i.key}-age`} label="From your age">
                <TextInput id={`ret-inc-${i.key}-age`} value={i.fromAge} onChange={(v) => setIncome(i.key, { fromAge: v })} bad={bad.has(`income:${i.key}:fromAge`)} inputMode="numeric" />
              </Field>
            </div>
            <div className="flex items-center gap-2">
              <Switch id={`ret-inc-${i.key}-cola`} size="sm" checked={i.inflates} onCheckedChange={(on) => setIncome(i.key, { inflates: on })} />
              <Label htmlFor={`ret-inc-${i.key}-cola`} className="text-xs font-normal text-muted-foreground">
                Rises with inflation
              </Label>
            </div>
          </div>
        ))}
        {draft.incomes.length < INCOMES_MAX && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => addIncome("Social Security", "67", true)}>
              <Plus /> Social Security
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => addIncome("Pension", draft.retireAge, false)}>
              <Plus /> Pension
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => addIncome("", draft.retireAge, true)}>
              <Plus /> Other
            </Button>
          </div>
        )}
      </Section>

      <Section title="Life events" hint="Money in or out at an age, once or every year: a car, a wedding, college, an inheritance, a home sold. Today's money.">
        {draft.events.map((e) => (
          <div key={e.key} className="grid gap-2 rounded-lg border border-hairline p-2.5">
            <div className="flex items-center gap-2">
              <TextInput id={`ret-ev-${e.key}`} label="Name" value={e.label} onChange={(v) => setEvent(e.key, { label: v })} bad={bad.has(`event:${e.key}:label`)} inputMode="text" className="flex-1" />
              <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Remove ${e.label || "event"}`} onClick={() => patch({ events: draft.events.filter((x) => x.key !== e.key) })}>
                <X />
              </Button>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <ToggleGroup type="single" size="sm" variant="outline" value={e.out ? "out" : "in"} onValueChange={(v) => v && setEvent(e.key, { out: v === "out" })} aria-label="Money in or out">
                <ToggleGroupItem value="out" className="px-2.5 text-xs">
                  Out
                </ToggleGroupItem>
                <ToggleGroupItem value="in" className="px-2.5 text-xs">
                  In
                </ToggleGroupItem>
              </ToggleGroup>
              <TextInput id={`ret-ev-${e.key}-amount`} label="Amount" value={e.amount} onChange={(v) => setEvent(e.key, { amount: v })} bad={bad.has(`event:${e.key}:amount`)} inputMode="decimal" prefix={currency} placeholder="0" className="min-w-28 flex-1" />
              <Field id={`ret-ev-${e.key}-age`} label="At age" className="w-16">
                <TextInput id={`ret-ev-${e.key}-age`} value={e.age} onChange={(v) => setEvent(e.key, { age: v })} bad={bad.has(`event:${e.key}:age`)} inputMode="numeric" />
              </Field>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Switch id={`ret-ev-${e.key}-yearly`} size="sm" checked={e.yearly} onCheckedChange={(on) => setEvent(e.key, { yearly: on })} />
              <Label htmlFor={`ret-ev-${e.key}-yearly`} className="text-xs font-normal text-muted-foreground">
                Every year, through age
              </Label>
              {e.yearly && (
                <TextInput id={`ret-ev-${e.key}-until`} label="Through age" value={e.untilAge} onChange={(v) => setEvent(e.key, { untilAge: v })} bad={bad.has(`event:${e.key}:untilAge`)} inputMode="numeric" className="w-16" />
              )}
            </div>
          </div>
        ))}
        {draft.events.length < EVENTS_MAX && (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => patch({ events: [...draft.events, { key: freshKey("e", draft.events), label: "", amount: "", out: true, age: draft.retireAge, yearly: false, untilAge: "" }] })}
            >
              <Plus /> Life event
            </Button>
          </div>
        )}
      </Section>
    </div>
  );
}
