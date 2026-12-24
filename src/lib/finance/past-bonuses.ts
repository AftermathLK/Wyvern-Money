/**
 * What past bonuses came to, off one person's own paystubs (pure): the months they were paid in, and
 * about how much of each reached the bank. A starting point for planning the next one.
 */
import { addMonths, diffDays, type ISODate, type ISOMonth } from "@/lib/dates";
import { applyBps, percentBps, sumCents, type Cents } from "@/lib/money";
import { distinctStubs, payKind, type PayStub } from "./pay-history";
import { payOf } from "./paychecks";
import { byEmployer } from "./paystubs";

export interface PastBonus {
  date: ISODate;
  /** As the stub names them. */
  labels: string[];
  /** Before anything comes out. */
  cents: Cents;
  /** About what reached the bank; null when the stubs can't tell. */
  takeHome: Cents | null;
}

/** A usual check to compare with is at most this far from the bonus's. */
const NEAR_DAYS = 75;
const NEAREST = 4;
/** A kept share outside these says the checks weren't comparable. */
const MIN_KEPT_BPS = 2_500;
const MAX_KEPT_BPS = 10_000;

const bonusLines = (s: PayStub) => s.earnings.filter((e) => payKind(e) === "bonus" && (e.cents ?? 0) > 0);
const yearOf = (d: ISODate) => d.slice(0, 4);

/**
 * The share of a bonus that reached the bank: what its check paid beyond a usual one around it (the
 * middle of the nearest few), so the taxes and 401(k) taken from it are already out. A check that
 * is only a bonus has its own answer.
 */
function keptBps(stub: PayStub, bonus: Cents, usual: readonly PayStub[]): number | null {
  const own = payOf(stub);
  let bps: number | null = null;
  if (own.gross - bonus < bonus / 10) bps = own.gross > 0 ? percentBps(own.net, own.gross) : null;
  else {
    const around = usual.filter((s) => Math.abs(diffDays(s.payDate, stub.payDate)) <= NEAR_DAYS);
    // The same year's first: withholding and the 401(k) start over in January.
    const same = around.filter((s) => yearOf(s.payDate) === yearOf(stub.payDate));
    const nearest = (same.length ? same : around)
      .sort((a, b) => Math.abs(diffDays(a.payDate, stub.payDate)) - Math.abs(diffDays(b.payDate, stub.payDate)))
      .slice(0, NEAREST)
      .map(payOf)
      .sort((a, b) => a.net - b.net);
    if (!nearest.length) return null;
    const like = nearest[Math.floor((nearest.length - 1) / 2)];
    // Only where the bonus is what makes the difference.
    if ((own.gross - like.gross) * 2 < bonus) return null;
    bps = percentBps(own.net - like.net, own.gross - like.gross);
  }
  return bps !== null && bps >= MIN_KEPT_BPS && bps <= MAX_KEPT_BPS ? bps : null;
}

/** Every check that paid a bonus, oldest first. */
export function pastBonuses(stubs: readonly PayStub[]): PastBonus[] {
  return byEmployer(distinctStubs(stubs))
    .flatMap(({ stubs: list }) => {
      const usual = list.filter((s) => s.earnings.length > 0 && !bonusLines(s).length && payOf(s).gross > 0 && payOf(s).net > 0);
      return list.flatMap((s): PastBonus[] => {
        const lines = bonusLines(s);
        if (!lines.length) return [];
        const cents = sumCents(lines.map((e) => e.cents!));
        const bps = keptBps(s, cents, usual);
        return [{ date: s.payDate, labels: [...new Set(lines.map((e) => e.label))], cents, takeHome: bps === null ? null : applyBps(cents, bps) }];
      });
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

export interface BonusMonthYear {
  year: number;
  dates: ISODate[];
  labels: string[];
  cents: Cents;
  takeHome: Cents | null;
}

/** A month of the year bonuses have been paid in. */
export interface BonusMonth {
  /** 1–12. */
  month: number;
  /** The next time that month comes around; this month while it hasn't been paid yet. */
  next: ISOMonth;
  /** Newest first. */
  years: BonusMonthYear[];
}

/** A month counts while one of its bonuses was paid this recently. */
const RECENT_MONTHS = 24;
const YEARS_SHOWN = 5;

/** The months bonuses come in, the next one first. */
export function bonusMonths(past: readonly PastBonus[], thisMonth: ISOMonth): BonusMonth[] {
  const months = new Map<string, Map<string, PastBonus[]>>();
  for (const b of past) {
    const [y, m] = b.date.split("-");
    const years = months.get(m) ?? new Map<string, PastBonus[]>();
    years.set(y, [...(years.get(y) ?? []), b]);
    months.set(m, years);
  }
  const since = addMonths(thisMonth, -RECENT_MONTHS);
  const thisYear = thisMonth.slice(0, 4);
  return [...months]
    .flatMap(([m, byYear]): BonusMonth[] => {
      const years = [...byYear].sort(([a], [b]) => b.localeCompare(a));
      if (`${years[0][0]}-${m}` < since) return [];
      const upcoming = `${thisYear}-${m}`;
      return [
        {
          month: Number(m),
          next: upcoming < thisMonth || byYear.has(thisYear) ? addMonths(upcoming, 12) : upcoming,
          years: years.slice(0, YEARS_SHOWN).map(([y, list]) => yearOfMonth(Number(y), list)),
        },
      ];
    })
    .sort((a, b) => a.next.localeCompare(b.next));
}

function yearOfMonth(year: number, list: readonly PastBonus[]): BonusMonthYear {
  const cents = sumCents(list.map((b) => b.cents));
  const known = list.filter((b) => b.takeHome !== null);
  const kept = sumCents(known.map((b) => b.takeHome!));
  // A small one whose own share can't be told kept about what the others did.
  const bps = known.length ? percentBps(kept, sumCents(known.map((b) => b.cents))) : null;
  const rest = sumCents(list.filter((b) => b.takeHome === null).map((b) => b.cents));
  return {
    year,
    dates: list.map((b) => b.date),
    labels: [...new Set(list.flatMap((b) => b.labels))],
    cents,
    takeHome: bps === null ? null : kept + applyBps(rest, bps),
  };
}
