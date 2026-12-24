import { getAuth } from "@/lib/auth/dal";
import { cardImageUrl, isCardImageSize } from "@/lib/finance/card-images";
import { CARD_SOURCES, type CardSource } from "@/lib/finance/collectible-prices";
import { fetchCardImage } from "@/lib/market/card-prices";

export const dynamic = "force-dynamic";

/** Pictures per person: 240 in 10 minutes (a search shows up to 20; this stops a stuck page from hammering the catalogs). */
const PICTURES = { max: 240, windowMs: 10 * 60 * 1000 };
const recent = new Map<string, number[]>();
function allowed(userId: string): boolean {
  const now = Date.now();
  const times = (recent.get(userId) ?? []).filter((t) => now - t < PICTURES.windowMs);
  if (times.length >= PICTURES.max) return false;
  times.push(now);
  recent.set(userId, times);
  if (recent.size > 1000) for (const [k, v] of recent) if (!v.some((t) => now - t < PICTURES.windowMs)) recent.delete(k);
  return true;
}

const isCardSource = (v: unknown): v is CardSource => (CARD_SOURCES as readonly unknown[]).includes(v);
const notFound = () => Response.json({ error: "No such picture." }, { status: 404 });

/**
 * A catalog card's picture (TCGdex or Scryfall), passed through for anyone signed in, so the browser never contacts the
 * catalog itself. Only paths that `cardImageUrl` accepts are fetched; nothing about the person or the household is sent.
 * `?s=tcgdex|scryfall&p=<path>&v=low|high`.
 */
export async function GET(req: Request) {
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  const q = new URL(req.url).searchParams;
  const source = q.get("s");
  const path = q.get("p") ?? "";
  const size = q.get("v") ?? "low";
  if (!isCardSource(source) || !isCardImageSize(size) || !cardImageUrl(source, path, size)) return notFound();
  if (!allowed(auth.user.id)) return Response.json({ error: "That's a lot of card pictures. Try again in a few minutes." }, { status: 429 });
  let picture: Awaited<ReturnType<typeof fetchCardImage>>;
  try {
    picture = await fetchCardImage(source, path, size);
  } catch {
    return Response.json({ error: "The card catalog couldn't be reached." }, { status: 502 });
  }
  if (!picture) return notFound();
  return new Response(new Uint8Array(picture.bytes), {
    headers: {
      "Content-Type": picture.type,
      "Content-Length": String(picture.bytes.length),
      "Cache-Control": "private, max-age=604800",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "sandbox; default-src 'none'",
    },
  });
}
