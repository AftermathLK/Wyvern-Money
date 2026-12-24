"use server";

import { getScope, requireSession } from "@/lib/auth/dal";
import { getPaletteData } from "@/lib/data/palette";
import { runAction } from "./result";

/** The Ctrl/Cmd+K palette's lists, loaded when it first opens (current scope, the caller's view only). */
export async function loadPaletteAction() {
  return runAction(async () => {
    const auth = await requireSession();
    return getPaletteData(auth, await getScope());
  });
}
