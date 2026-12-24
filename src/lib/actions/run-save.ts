import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession } from "@/lib/auth/dal";
import { sha256Hex } from "@/lib/crypto";
import { SaveOnce } from "@/lib/save-once";
import { runAction, UserFacingError, type ActionResult } from "./result";

declare global {
  var __dmSaves: SaveOnce | undefined;
}
const saves = (globalThis.__dmSaves ??= new SaveOnce());

/**
 * `runAction` for an action that adds something: `saveId` is the form's (`useSaveOnce`), so the same save sent again after
 * a lost answer isn't added twice. Without one (an edit) it is plain `runAction`.
 */
export function runSave<T>(saveId: string | undefined, input: unknown, save: () => Promise<T>): Promise<ActionResult<T>> {
  return runAction(async () => {
    if (saveId === undefined) return save();
    const { user } = await requireSession();
    const res = await saves.run(`${user.id}:${z.uuid().parse(saveId)}`, sha256Hex(JSON.stringify(input)), save);
    if (res.kind === "new") return res.value;
    // The browser never got the first answer, so its page doesn't show what was saved yet.
    revalidatePath("/", "layout");
    if (res.kind === "changed") {
      throw new UserFacingError("Your first try was saved after all, as it was then. Check it before going on: pressing the button again adds another one.");
    }
    return res.value;
  });
}
