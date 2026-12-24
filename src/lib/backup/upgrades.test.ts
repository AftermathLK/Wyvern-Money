import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { ROW_UPGRADES } from "./upgrades";

const folder = new URL("../../../drizzle/", import.meta.url);

/** The statements of a migration that change rows as it runs (not those inside a trigger function). */
function rowChanges(text: string): number {
  const plain = text.replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, "''").replace(/--.*$/gm, "");
  return plain.split(";").filter((s) => /^\s*(update|insert|delete|with|do)\b/i.test(s)).length;
}

test("every migration that changes stored rows is also done to a restored older backup", () => {
  const files = readdirSync(folder).filter((f) => f.endsWith(".sql"));
  const changing = files.filter((f) => rowChanges(readFileSync(new URL(f, folder), "utf8")) > 0).map((f) => f.slice(0, -4));
  assert.deepEqual(ROW_UPGRADES.map((u) => u.tag), changing.sort(), "a new data change needs its entry in ROW_UPGRADES (backup/upgrades.ts)");
});

test("migrations are numbered by how many came before them, as the restore counts them", () => {
  const { entries } = JSON.parse(readFileSync(new URL("meta/_journal.json", folder), "utf8")) as { entries: { idx: number; tag: string }[] };
  entries.forEach((e, i) => assert.deepEqual([e.idx, Number(e.tag.slice(0, 4))], [i, i]));
});
