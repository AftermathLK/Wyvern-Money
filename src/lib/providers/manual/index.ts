import { z } from "zod";
import { emptySyncResult, type ProviderAdapter } from "../types";

/**
 * Manual provider: real estate, vehicles, cash, custom assets/liabilities and manual holdings.
 * All data is entered in the UI (see src/lib/actions/accounts.ts) and lives directly in the
 * normalized tables, so a "sync" only refreshes today's snapshots (done by the sync engine).
 */
export const manualCredentialsSchema = z.object({}).passthrough();

export const manualAdapter: ProviderAdapter<null, Record<string, unknown>> = {
  providerId: "manual",
  configSchema: null,
  credentialsSchema: manualCredentialsSchema,
  async validateConfig() {
    return { ok: true };
  },
  async syncConnection() {
    return emptySyncResult();
  },
};

export { MANUAL_ACCOUNT_CLASSES } from "./classes";
