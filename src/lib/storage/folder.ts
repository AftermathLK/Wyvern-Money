/**
 * Folders the app writes to (nightly backups, receipts): does it exist, can we write, is it mapped
 * from the host or does it live inside the container (and vanish when the container is recreated).
 * Cron-safe: no `server-only`.
 */
import { constants as fsConstants } from "node:fs";
import { access, readFile, stat, statfs } from "node:fs/promises";
import path from "node:path";

export interface FolderStatus {
  path: string;
  exists: boolean;
  /** Something other than a folder is at the path (mkdir can never succeed). */
  notAFolder: boolean;
  writable: boolean;
  /** false: the folder is inside the container and vanishes when it is recreated; null: unknown. */
  mounted: boolean | null;
  freeBytes: number | null;
}

/** Docker leaves /.dockerenv, Podman /run/.containerenv. Outside a container every folder is the host's own. */
async function inContainer(): Promise<boolean> {
  for (const marker of ["/.dockerenv", "/run/.containerenv"]) {
    // Not a project file: without the comment the build would trace the whole project into its output.
    if (await stat(/*turbopackIgnore: true*/ marker).then(() => true).catch(() => false)) return true;
  }
  return false;
}

/** Mount points from /proc/self/mountinfo (Linux); null elsewhere. */
async function mountPoints(): Promise<string[] | null> {
  try {
    const text = await readFile("/proc/self/mountinfo", "utf8");
    // Field 5 is the mount point; spaces and the like are octal escapes (\040).
    return text
      .split("\n")
      .map((l) => l.split(" ")[4])
      .filter((m): m is string => !!m)
      .map((m) => m.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8))));
  } catch {
    return null;
  }
}

export async function folderStatus(folder: string): Promise<FolderStatus> {
  const dir = path.resolve(folder);
  const s = await stat(dir).catch(() => null);
  const exists = !!s?.isDirectory();
  const writable = exists && (await access(dir, fsConstants.W_OK).then(() => true).catch(() => false));
  let mounted: boolean | null = null;
  const points = (await inContainer()) ? await mountPoints() : null;
  if (points) {
    const covering = points.filter((m) => dir === m || dir.startsWith(m.endsWith("/") ? m : `${m}/`));
    const deepest = covering.sort((a, b) => b.length - a.length)[0];
    mounted = !!deepest && deepest !== "/";
  }
  let freeBytes: number | null = null;
  if (exists) {
    const fs = await statfs(dir).catch(() => null);
    if (fs) freeBytes = Number(fs.bavail) * Number(fs.bsize);
  }
  return { path: dir, exists, notAFolder: !!s && !exists, writable, mounted, freeBytes };
}
