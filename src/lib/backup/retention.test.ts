import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { backupFileName, backupsToPrune, householdTag, localDay, parseBackupFileName, weekOf } from "@/lib/backup/retention";

const hid = "1a2b3c4d-5e6f-4a1b-9c2d-0e1f2a3b4c5d";
const other = "ffffffff-5e6f-4a1b-9c2d-0e1f2a3b4c5d";

describe("backup file names", () => {
  const name = backupFileName(hid, new Date("2026-12-05T08:41:07.123Z"));

  test("name and round trip", () => {
    assert.equal(name, "wyvern-money-backup-2026-12-05T084107Z-1a2b3c4d.wmbackup");
    assert.equal(householdTag(hid), "1a2b3c4d");
    assert.equal(parseBackupFileName(name, hid)?.toISOString(), "2026-12-05T08:41:07.000Z");
  });

  test("files from before the app's new name are still ours, and pruned with the rest", () => {
    const old = "dragon-money-backup-2026-12-04T084107Z-1a2b3c4d.dmbackup";
    assert.equal(parseBackupFileName(old, hid)?.toISOString(), "2026-12-04T08:41:07.000Z");
    assert.equal(parseBackupFileName(old, other), null);
    const files = [old, name].map((n) => ({ name: n, at: parseBackupFileName(n, hid)! }));
    assert.deepEqual(backupsToPrune(files, { daily: 1, weekly: 1 }, "UTC"), [old]);
  });

  test("only this household's finished files are ours", () => {
    for (const bad of [
      "wyvern-money-backup-2026-02-30T000000Z-1a2b3c4d.wmbackup",
      "../" + name,
      "wyvern-money-backup-2026-12-05.wmbackup",
      `${name}.partial`,
      `.${name}.partial`,
      "notes.txt",
    ])
      assert.equal(parseBackupFileName(bad, hid), null, bad);
    assert.equal(parseBackupFileName(name, other), null, "another household's file");
  });
});

describe("days and weeks", () => {
  test("local day follows the time zone, with a UTC fallback", () => {
    assert.equal(localDay(new Date("2026-12-05T04:30:00Z"), "America/New_York"), "2026-12-04");
    assert.equal(localDay(new Date("2026-12-05T05:30:00Z"), "America/New_York"), "2026-12-05");
    assert.equal(localDay(new Date("2026-12-05T05:30:00Z"), "Not/AZone"), "2026-12-05");
  });

  test("weeks start on Monday", () => {
    assert.equal(weekOf("2026-12-07"), "2026-12-07");
    assert.equal(weekOf("2026-12-13"), "2026-12-07");
    assert.equal(weekOf("2027-01-01"), "2026-12-28");
  });
});

describe("retention", () => {
  const tz = "America/New_York";
  // 120 nightly backups at 03:41 New York, plus two manual ones on the last day and one on an older day.
  const files: { name: string; at: Date }[] = [];
  const start = Date.parse("2026-08-08T07:41:00Z");
  for (let d = 0; d < 120; d++) {
    const at = new Date(start + d * 86_400_000);
    files.push({ name: backupFileName(hid, at), at });
  }
  const last = files[files.length - 1].at;
  for (const at of [new Date(last.getTime() + 8 * 3_600_000), new Date(last.getTime() + 10 * 3_600_000), new Date(start + 50 * 86_400_000 + 5 * 3_600_000)]) {
    files.push({ name: backupFileName(hid, at), at });
  }
  const byNewest = [...files].sort((a, b) => b.at.getTime() - a.at.getTime());
  const del = new Set(backupsToPrune([...files].reverse(), { daily: 14, weekly: 8 }, tz));
  const kept = byNewest.filter((f) => !del.has(f.name));

  test("keeps the newest per day for 14 days and per week for 8 weeks", () => {
    assert.equal(kept[0].name, byNewest[0].name, "newest kept");
    const keptDays = new Set(kept.map((f) => localDay(f.at, tz)));
    assert.equal(kept.length, keptDays.size, "one per day at most");
    const recentDays = [...new Set(files.map((f) => localDay(f.at, tz)))].sort().reverse().slice(0, 14);
    assert.ok(recentDays.every((d) => keptDays.has(d)), "each of the last 14 days");
    const recentWeeks = [...new Set(files.map((f) => weekOf(localDay(f.at, tz))))].sort().reverse().slice(0, 8);
    const keptWeeks = new Set(kept.map((f) => weekOf(localDay(f.at, tz))));
    assert.ok(recentWeeks.every((w) => keptWeeks.has(w)), "each of the last 8 weeks");
    assert.ok(kept.every((f) => recentWeeks.includes(weekOf(localDay(f.at, tz)))), "nothing older");
    assert.ok(kept.length <= 14 + 8);
    assert.ok(del.has(backupFileName(hid, last)), "the nightly on a day with a later manual backup goes");
  });

  test("idempotent, small sets untouched, the newest always survives", () => {
    assert.deepEqual(backupsToPrune(kept, { daily: 14, weekly: 8 }, tz), []);
    assert.deepEqual(backupsToPrune(files.slice(0, 3), { daily: 14, weekly: 8 }, tz), []);
    const future = [{ name: "a", at: new Date("2099-01-01T00:00:00Z") }, { name: "b", at: new Date("2026-01-01T00:00:00Z") }];
    assert.ok(!backupsToPrune(future, { daily: 1, weekly: 1 }, tz).includes("a"));
    assert.deepEqual(backupsToPrune([], { daily: 14, weekly: 8 }, tz), []);
  });
});
