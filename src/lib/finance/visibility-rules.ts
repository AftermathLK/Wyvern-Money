/**
 * Who may see or attach what, as plain rules (no DB), so the actions and reads that apply them are tested here.
 */

export type ItemScope = "family" | "personal";

/**
 * Whether a viewer reads a category's own name: a family one always; a personal one only its owner, and not even
 * they through a shared-only AI token (it reads no personal data). Everyone else sees "<Name>'s personal".
 */
export function categoryNameVisible(cat: { scope: ItemScope; ownerUserId: string | null }, viewer: { userId: string; sharedOnly?: boolean }): boolean {
  return cat.scope === "family" || (!viewer.sharedOnly && cat.ownerUserId === viewer.userId);
}

/**
 * A recurring item's scope once its account is known. An update keeps the scope it was made with (`fixedScope`);
 * a family item, which everyone sees, can't be paid from a personal account; a new one paid from a personal account
 * is personal (no one else can see that account anyway).
 */
export function recurringScope(
  requested: ItemScope,
  fixedScope: ItemScope | undefined,
  accountVisibility: "personal" | "shared" | null,
): { scope: ItemScope } | { error: string } {
  const scope = fixedScope ?? requested;
  if (accountVisibility !== "personal") return { scope };
  if (fixedScope === "family") return { error: "A family item can't be paid from a personal account." };
  return { scope: "personal" };
}

/** Why a category can't go on a recurring item of `scope` for `viewerId` (null = it can). */
export function recurringCategoryProblem(scope: ItemScope, cat: { scope: ItemScope; ownerUserId: string | null }, viewerId: string): string | null {
  if (cat.scope === "personal" && cat.ownerUserId !== viewerId) return "Unknown category.";
  if (scope === "family" && cat.scope === "personal") return "A family item needs a family category.";
  return null;
}
