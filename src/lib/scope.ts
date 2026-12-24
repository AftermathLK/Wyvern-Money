/** Global Scope Switcher values (pure helpers, safe for client + server). */
export const SCOPES = ["all", "family", "personal"] as const;
export type Scope = (typeof SCOPES)[number];

export const SCOPE_LABELS: Record<Scope, string> = {
  all: "All Accessible",
  family: "Family / Shared",
  personal: "Personal Only",
};

export const SCOPE_SHORT_LABELS: Record<Scope, string> = {
  all: "All",
  family: "Family",
  personal: "Personal",
};

export function parseScope(value: string | null | undefined): Scope {
  return (SCOPES as readonly string[]).includes(value ?? "") ? (value as Scope) : "all";
}
