/**
 * Collections: read one card photo with the household's own AI endpoint (opt-in: the AI is on and "Identify cards from
 * photos" is set). Only the photo (re-encoded on the device, metadata stripped again here) and a fixed question are sent:
 * nothing about the person, the household or the collection. The answer only fills in the card search; the person
 * picks the card. Errors are kinds, never the endpoint's own text.
 */
import { CARD_PHOTO_PROMPT, readAiCardAnswer, type AiCardGuess } from "@/lib/finance/card-scan";
import { chat, loadAiConfig, type AiConfig } from "./categorizer";

export type CardPhotoErrorKind = "off" | "model" | "answer";
export const CARD_PHOTO_ERROR_TEXT: Record<CardPhotoErrorKind, string> = {
  off: "Reading card photos is off. An owner or admin can turn it on under Rules & Learning → AI.",
  model:
    "The AI couldn't read the photo. It needs a model that reads images (for example gpt-4o-mini, or llama3.2-vision with Ollama), and the endpoint has to be reachable.",
  answer: "The AI couldn't make out the card. Try a sharper photo of the whole card, or type its number.",
};
export class CardPhotoError extends Error {
  constructor(readonly kind: CardPhotoErrorKind) {
    super(CARD_PHOTO_ERROR_TEXT[kind]);
  }
}

/** The household's AI settings when reading card photos is allowed, else null. */
export async function cardPhotoConfig(householdId: string): Promise<AiConfig | null> {
  const cfg = await loadAiConfig(householdId);
  return cfg?.enabled && cfg.identifyCards ? cfg : null;
}

/** Ask the endpoint what the card in a JPEG is. */
export async function identifyCardPhoto(cfg: AiConfig, jpeg: Uint8Array, chatImpl: typeof chat = chat): Promise<AiCardGuess> {
  const url = `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`;
  let reply: string;
  try {
    reply = await chatImpl(
      { ...cfg, temperature: 0 },
      [
        {
          role: "user",
          content: [
            { type: "text", text: CARD_PHOTO_PROMPT },
            { type: "image_url", image_url: { url } },
          ],
        },
      ],
      true,
    );
  } catch {
    throw new CardPhotoError("model");
  }
  const guess = readAiCardAnswer(reply);
  if (!guess) throw new CardPhotoError("answer");
  return guess;
}
