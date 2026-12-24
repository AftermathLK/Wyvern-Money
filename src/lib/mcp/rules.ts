// Plain (browser + server): the AI access tokens' limits and names. No crypto here (see `token.ts`).

/** Every token starts with this, so it's recognizable (and findable by secret scanners). */
export const TOKEN_PREFIX = "dm_";
export const AI_TOKENS_MAX = 5;
export const AI_TOKEN_NAME_MAX = 60;
/** How long a new token lasts; there's no "never". */
export const AI_TOKEN_DAYS = [30, 90, 365] as const;
export type AiTokenDays = (typeof AI_TOKEN_DAYS)[number];
export const AI_TOKEN_DEFAULT_DAYS: AiTokenDays = 90;

export function cleanTokenName(raw: string): string | null {
  const name = raw.replace(/\s+/g, " ").trim();
  return name && name.length <= AI_TOKEN_NAME_MAX ? name : null;
}
