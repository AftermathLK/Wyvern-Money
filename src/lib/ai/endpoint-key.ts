/**
 * The household's saved AI key is sent to the endpoint address. It is kept for a different address only when it
 * is typed again (plain rule, tested beside it), so an admin can't point the key at a server of their own without
 * knowing it. Clearing the address keeps the key; the next address set then needs it again too.
 */
export function keyMustBeTypedAgain(s: { hasStoredKey: boolean; storedUrl: string | null; newUrl: string | null; keyTyped: boolean }): boolean {
  return s.hasStoredKey && !s.keyTyped && s.newUrl !== null && s.storedUrl !== s.newUrl;
}
