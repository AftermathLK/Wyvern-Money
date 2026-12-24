import { createHash } from "node:crypto";
import { z } from "zod";
import type { NormalizedTransaction, ProviderAdapter, SyncResult } from "../types";

/**
 * Demo provider: powers the seeded Demo Mode household. A sync produces a deterministic handful of
 * fresh transactions for "today" so the whole pipeline (upsert -> categorize -> transfers ->
 * snapshots -> sync logs) can be exercised without real credentials. Idempotent per day.
 */
export const demoCredentialsSchema = z.object({ seed: z.string().default("demo") }).passthrough();

const MERCHANTS = [
  { description: "SQ *BLUE BOTTLE COFFEE 4421 OAKLAND CA", min: 450, max: 1400 },
  { description: "TRADER JOE'S #552 BERKELEY CA", min: 3200, max: 14500 },
  { description: "SHELL OIL 57444012 EMERYVILLE CA", min: 3800, max: 7200 },
  { description: "AMAZON.COM*2K4LP0QX3 AMZN.COM/BILL WA", min: 1299, max: 8999 },
  { description: "CHIPOTLE 1932 ALBANY CA", min: 1150, max: 3600 },
  { description: "TARGET T-2766 RICHMOND CA", min: 1800, max: 12000 },
];

function rand(seed: string) {
  let counter = 0;
  return () => {
    const h = createHash("sha256").update(`${seed}:${counter++}`).digest();
    return h.readUInt32BE(0) / 0xffffffff;
  };
}

export const demoAdapter: ProviderAdapter<null, z.infer<typeof demoCredentialsSchema>> = {
  providerId: "demo",
  configSchema: null,
  credentialsSchema: demoCredentialsSchema,
  async validateConfig() {
    return { ok: true };
  },
  async syncConnection(ctx, options): Promise<SyncResult> {
    const spendable = ctx.knownAccounts.filter((a) => a.accountClass === "checking" || a.accountClass === "credit_card");
    const transactions: NormalizedTransaction[] = [];
    for (const account of spendable) {
      const r = rand(`${ctx.connectionId}:${account.externalId}:${options.today}`);
      const count = Math.floor(r() * 3); // 0-2 per account per day
      for (let i = 0; i < count; i++) {
        const m = MERCHANTS[Math.floor(r() * MERCHANTS.length)];
        const amount = m.min + Math.floor(r() * (m.max - m.min));
        transactions.push({
          externalId: `demo:${options.today}:${account.externalId}:${i}`,
          accountExternalId: account.externalId,
          date: options.today,
          amountCents: -amount,
          currency: "USD",
          description: m.description,
          pending: true,
          raw: { demo: true, generatedFor: options.today },
        });
      }
    }
    return {
      accounts: [],
      transactions,
      holdings: [],
      // "Nothing new" is a normal outcome, not a warning (warnings mark the run as partial).
      warnings: [],
    };
  },
};
