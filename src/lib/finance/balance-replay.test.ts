import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { driftOf, replay as replayed, type BalanceEvent } from "./balance-replay";

/** With the current balance's cents alone. */
const replay = (events: BalanceEvent[]) => {
  const r = replayed(events);
  return { ...r, current: r.current.cents, all: r };
};
const d = (n: number) => `2026-03-${String(n).padStart(2, "0")}`;
/** Given one after another: the n-th came at n. */
const run = (...events: (BalanceEvent extends infer E ? (E extends BalanceEvent ? Omit<E, "at" | "by"> & { by?: string } : never) : never)[]) =>
  replay(events.map((e, at) => ({ by: null, ...e, at }) as BalanceEvent));
const count = (n: number, cents: number) => ({ kind: "count" as const, date: d(n), cents, source: "manual" });
const entry = (n: number, cents: number) => ({ kind: "entry" as const, id: `e${n}`, date: d(n), cents });
const night = (n: number) => ({ kind: "copy" as const, date: d(n), source: "cron" });
const stated = (n: number, cents: number, source = "statement") => ({ kind: "stated" as const, source, by: source === "statement" ? "s" : undefined, points: [{ date: d(n), cents }] });
const file = (n: number, cents: number) => ({ kind: "file" as const, source: "import", by: "f", points: [{ date: d(n), cents }] });
const cents = (r: ReturnType<typeof run>) => [...r.days].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v.cents);

describe("replay", () => {
  it("copies the balance every night, and an entry moves the copies from its day on", () => {
    const r = run(count(1, 100), night(2), night(3), entry(3, -30), night(4));
    assert.deepEqual([cents(r), r.current], [[100, 100, 70, 70], 70]);
  });
  it("lets a balance typed later that day count the day's entries, and one typed before move with them", () => {
    assert.equal(run(entry(1, -30), count(1, 100)).current, 100);
    const r = run(count(1, 100), entry(1, -30));
    assert.deepEqual([cents(r), r.current], [[70], 70]);
  });
  it("makes what was copied after a statement follow it, up to the next typed balance", () => {
    const r = run(count(1, 100), night(2), night(3), entry(3, -30), stated(2, 500));
    assert.deepEqual([cents(r), r.current], [[100, 500, 470], 470]);
    const typed = run(count(1, 100), night(2), night(3), count(4, 90), stated(2, 500));
    assert.deepEqual([cents(typed), typed.current], [[100, 500, 500, 90], 90]);
  });
  it("counts imported rows only in what a later statement states", () => {
    const row = { kind: "row" as const, id: "r", date: d(3), cents: -10 };
    assert.equal(run(count(1, 100), row).current, 100);
    assert.equal(run(count(1, 100), row, stated(2, 500)).current, 490);
    assert.equal(run(count(1, 100), stated(2, 500), row).current, 500);
  });
  it("lets a statement take an emailed balance's day, never one typed or another statement's", () => {
    assert.deepEqual(cents(run(stated(2, 400, "email"), stated(2, 500))), [500]);
    assert.deepEqual(cents(run(count(2, 400), stated(2, 500))), [400]);
    assert.deepEqual(cents(run(stated(2, 400), stated(2, 500))), [400]);
  });
  it("records a balance file's days, which nothing follows", () => {
    const r = run(count(1, 100), night(2), night(3), file(2, 700));
    assert.deepEqual([cents(r), r.current], [[100, 700, 100], 100]);
    const later = run(count(1, 100), file(3, 700), entry(2, -30));
    assert.deepEqual([cents(later), later.current], [[100, 700], 100], "an entry before a recorded day is in it already");
  });
  it("starts from what the balances really were", () => {
    const seen = run(night(1), night(2));
    const days = new Map([[d(1), { cents: 40, source: "cron" }], [d(2), { cents: 60, source: "cron" }]]);
    const drift = driftOf(seen.all, { current: 60, days }, 2, d(2));
    assert.deepEqual(drift, { at: 2, current: [60, 0], days: { [d(2)]: [60, 0] } });
    const r = run(night(1), night(2), { kind: "drift", current: [60, 0], days: { [d(2)]: [60, 0] } }, entry(2, -5), night(3));
    assert.deepEqual([cents(r), r.current], [[0, 55, 55], 55]);
    const since = run(night(1), night(2), stated(1, 500, "email"), { kind: "drift", current: [60, 0], days: { [d(2)]: [60, 0] } });
    assert.deepEqual([cents(since), since.current], [[500, 500], 500], "not of a balance that follows another one");
    assert.equal(driftOf(run(count(1, 100)).all, { current: 100, days: new Map() }, 1, d(1)), null);
  });
});
