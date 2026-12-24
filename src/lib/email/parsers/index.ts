import { domainMatches } from "../sender";
import { synchronyParser } from "./synchrony";
import type { BankParser } from "./types";

/**
 * Banks whose alert emails are read (plain module). A new bank is one file beside `synchrony.ts`
 * with synthetic test emails, added here; mail from any other sender is left alone.
 */
export const BANK_PARSERS: readonly BankParser[] = [synchronyParser];

export function parserForDomain(domain: string): BankParser | null {
  return BANK_PARSERS.find((p) => domainMatches(domain, p.domains)) ?? null;
}

export function bankLabel(bank: string): string {
  return BANK_PARSERS.find((p) => p.bank === bank)?.label ?? bank;
}

export * from "./types";
