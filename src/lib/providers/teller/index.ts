import { z } from "zod";
import { ProviderError, type ProviderAdapter } from "../types";

/**
 * Teller shut down its bank-data API in July 2026: api.teller.io and the Teller Connect script no
 * longer answer, so Wyvern Money no longer offers it. The provider id stays (it is a database enum
 * value), and this stub keeps a Teller connection restored from an old backup harmless: its syncs
 * fail with a message that says what to do instead.
 */
export const TELLER_RETIRED_MESSAGE =
  "Teller shut down its bank-data API in July 2026. Remove this connection and link these banks with SimpleFIN or Plaid.";

export const tellerAdapter: ProviderAdapter<null, Record<string, unknown>> = {
  providerId: "teller",
  configSchema: null,
  credentialsSchema: z.object({}).passthrough(),
  async validateConfig() {
    return { ok: false, error: TELLER_RETIRED_MESSAGE };
  },
  async syncConnection() {
    throw new ProviderError(TELLER_RETIRED_MESSAGE, "config");
  },
};
