import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { epochSecondsToISO, isoDateOf } from "@/lib/dates";

describe("the day a moment falls on", () => {
  test("in the household's zone, not UTC", () => {
    const evening = new Date("2026-03-11T02:30:00Z"); // 10:30 pm on the 10th in New York
    assert.equal(isoDateOf(evening, "America/New_York"), "2026-03-10");
    assert.equal(isoDateOf(evening, "UTC"), "2026-03-11");
    assert.equal(isoDateOf(evening), "2026-03-11");
    assert.equal(isoDateOf(new Date("2026-03-10T15:00:00Z"), "Pacific/Auckland"), "2026-03-11");
  });
});

describe("a provider's timestamp as a day", () => {
  test("in the household's zone, else UTC", () => {
    // 2026-03-10 03:00 UTC is still the 9th in Chicago.
    const t = Date.UTC(2026, 2, 10, 3) / 1000;
    assert.equal(epochSecondsToISO(t), "2026-03-10");
    assert.equal(epochSecondsToISO(t, "America/Chicago"), "2026-03-09");
  });

  test("a zone the runtime doesn't know gives the UTC day, not an error", () => {
    assert.equal(epochSecondsToISO(Date.UTC(2026, 2, 10, 3) / 1000, "Not/AZone"), "2026-03-10");
  });

  test("something that isn't a timestamp is refused plainly", () => {
    assert.throws(() => epochSecondsToISO(Number.NaN), RangeError);
    assert.throws(() => epochSecondsToISO(Number.POSITIVE_INFINITY, "UTC"), RangeError);
  });
});
