/**
 * A bank's wording as an AI may see it (plain): runs of four digits or more, with or without dashes, are taken out. They are account,
 * card, phone and reference numbers, which say nothing about the category. Names the bank wrote stay: they are often the merchant.
 */
export function forAi(description: string, max: number): string {
  return description
    .replace(/\d[\d-]{2,}\d/g, (run) => (run.replace(/-/g, "").length >= 4 ? "#" : run))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}
