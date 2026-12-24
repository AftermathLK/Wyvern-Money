import { cn } from "@/lib/utils";
import { AVATAR_CLASSES, initials } from "./nav";

export function UserAvatar({
  name,
  color,
  className,
}: {
  name: string;
  color: string | null | undefined;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold ring-1",
        AVATAR_CLASSES[color ?? ""] ?? AVATAR_CLASSES.violet,
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}
