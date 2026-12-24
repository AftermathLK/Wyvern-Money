import { RE2JS, RE2JSSyntaxException } from "re2js";

/**
 * User-supplied rule patterns (plain module: shared by the rule builder and the categorizer). They run on the app's only thread, for
 * every synced row, so they go to an engine that never backtracks (RE2): the time a match takes grows with the text, whatever the
 * pattern. The browser's own engine can take hours on `((\w+ ?))+!`, and no list of forbidden shapes names them all.
 */

export const MAX_REGEX_LENGTH = 200;
/** How much of a description a pattern sees. */
const MAX_TEXT = 1000;

const compile = (pattern: string, caseSensitive: boolean) => RE2JS.compile(RE2JS.translateRegExp(pattern), caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE);

/** Why a pattern can't be used, in plain words, or null. */
export function regexProblem(pattern: string): string | null {
  if (pattern.length > MAX_REGEX_LENGTH) return `Keep patterns under ${MAX_REGEX_LENGTH} characters.`;
  if (/\\[1-9]|\\k</.test(pattern)) return "Backreferences like \\1 can't be used in a pattern.";
  if (/\(\?(?:=|!|<=|<!)/.test(pattern)) return "Lookaheads and lookbehinds like (?!…) can't be used in a pattern.";
  try {
    compile(pattern, false);
  } catch (err) {
    if (!(err instanceof RE2JSSyntaxException)) throw err;
    return "That pattern isn't complete or has a mistake in it, such as a bracket that isn't closed.";
  }
  return null;
}

/** The pattern as a test of a description, or null when it can't be used (a rule saved when more was allowed). */
export function regexTest(pattern: string, caseSensitive: boolean): ((text: string) => boolean) | null {
  if (regexProblem(pattern)) return null;
  const re = compile(pattern, caseSensitive);
  return (text) => re.test(text.slice(0, MAX_TEXT));
}
