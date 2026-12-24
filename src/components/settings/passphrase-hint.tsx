import { BACKUP_PASSPHRASE_MIN } from "@/lib/backup/constants";
import { cn } from "@/lib/utils";

/** A typed backup passphrase that is still too short (an empty one isn't: nothing was typed yet). */
export const passphraseTooShort = (pass: string) => pass.length > 0 && pass.length < BACKUP_PASSPHRASE_MIN;

/**
 * Under a backup passphrase box: the rule, and while a typed passphrase is too short, how many characters it
 * still needs, so a greyed-out button explains itself.
 */
export function PassphraseHint({ id, pass }: { id: string; pass: string }) {
  const missing = BACKUP_PASSPHRASE_MIN - pass.length;
  const short = passphraseTooShort(pass);
  return (
    <p id={id} aria-live="polite" className={cn("text-[11px]", short ? "text-outflow" : "text-muted-foreground")}>
      {short
        ? `Too short: ${missing} more character${missing === 1 ? "" : "s"} needed (${BACKUP_PASSPHRASE_MIN} or more).`
        : `${BACKUP_PASSPHRASE_MIN}+ characters. A few random words work well.`}
    </p>
  );
}
