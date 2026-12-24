import type { z } from "zod";

/** The library's own wording ("Too big: expected string to have <=200 characters"), as opposed to one written here. */
const LIBRARY = /^(Invalid (input|option|key|element|string|email|url|uuid|number)|Too (big|small):|Unrecognized)/i;

/** "categoryId" → "Category", "expectedBy" → "Expected by". */
function label(path: readonly PropertyKey[]): string {
  const name = path.filter((p) => typeof p === "string").at(-1);
  if (!name) return "";
  const words = String(name)
    .replace(/(Cents|Ids?|Bps|Milli)$/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function plain(i: z.core.$ZodIssue): string {
  if (i.code === "too_big") return i.origin === "string" ? `at most ${i.maximum} characters.` : i.origin === "array" ? `at most ${i.maximum}.` : `${i.maximum} at most.`;
  if (i.code === "too_small") {
    if (i.origin === "string") return Number(i.minimum) <= 1 ? "fill this in." : `at least ${i.minimum} characters.`;
    return i.origin === "array" ? `at least ${i.minimum}.` : `${i.minimum} at least.`;
  }
  if (i.code === "invalid_type" && /received (undefined|null)$/.test(i.message)) return "this is missing.";
  if (i.code === "invalid_format" && i.format === "email") return "that isn't an email address.";
  if (i.code === "invalid_format" && i.format === "url") return "that isn't a web address.";
  return "that can't be used here.";
}

/** What was wrong with something sent to the server, for a person (plain module, browser + server). */
export function plainIssue(i: z.core.$ZodIssue): string {
  const field = label(i.path);
  if (LIBRARY.test(i.message)) return field ? `${field}: ${plain(i)}` : "Something in that couldn't be read. Reload the page and try again.";
  // Words written here mostly say it all; "Invalid date" needs to say which.
  return field && i.message.split(" ").length < 3 ? `${field}: ${i.message}` : i.message;
}
