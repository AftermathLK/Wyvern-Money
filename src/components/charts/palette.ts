/**
 * Chart palette (plain module, usable from Server and Client Components). Categorical hues are
 * assigned in this fixed order and never cycled past the end: extra series fold into "Other".
 * Values live in globals.css (--cat-1..6, --cat-other) with separate light and dark steps.
 */
export const CATEGORICAL = ["var(--cat-1)", "var(--cat-2)", "var(--cat-3)", "var(--cat-4)", "var(--cat-5)", "var(--cat-6)"] as const;
export const CATEGORICAL_OTHER = "var(--cat-other)";
