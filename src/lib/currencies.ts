/** Currencies a household's totals can be in (plain; setup and Settings). */
export const HOUSEHOLD_CURRENCIES = ["USD", "CAD", "EUR", "GBP", "AUD"] as const;
export type HouseholdCurrency = (typeof HOUSEHOLD_CURRENCIES)[number];
