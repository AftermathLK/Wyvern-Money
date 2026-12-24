import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cardImagePath, cardImageSrc, cardImageUrl, sniffCardImage } from "./card-images";
import { cardNumberKey } from "./card-scan";
import { EMPTY_READING, nameSimilarity, printedPairIn, promoNumberIn, rankCardHits, readCardLines, type OcrLine } from "./card-text";

/**
 * A line of OCR words at height `y`, each `h` tall, laid out left to right. A word may carry its confidence:
 * ["Furret", 40]. Synthetic: what OCR returns for a card photo, typed by hand.
 */
function line(y: number, h: number, ...words: (string | [string, number])[]): OcrLine {
  let x = 10;
  return {
    words: words.map((w) => {
      const [text, confidence] = typeof w === "string" ? [w, 90] : w;
      const word = { text, confidence, x0: x, y0: y, x1: x + text.length * h * 0.6, y1: y + h };
      x = word.x1 + h * 0.4;
      return word;
    }),
  };
}

describe("reading a Pokémon card", () => {
  test("a newer card: the name beside its hit points, the number after the set code", () => {
    const r = readCardLines([
      line(20, 10, "BASIC"),
      line(34, 28, "Furret", "HP110"),
      line(300, 18, "Tail", "Smash", "90"),
      line(520, 9, "Weakness", "Resistance", "Retreat"),
      line(560, 8, "Illus.", "Someone"),
      line(575, 9, "SVI", "EN", "136/198", "G"),
    ]);
    assert.deepEqual(r, { source: "tcgdex", name: "Furret", words: ["Furret"], number: "136/198", setCode: "" });
  });

  test("a stage 1 card: the evolves-from name is smaller and left out", () => {
    const r = readCardLines([line(18, 9, "STAGE1"), line(30, 9, "Evolves", "from", "Sentret"), line(44, 30, "Furret", "90", "HP"), line(580, 9, "136/189")]);
    assert.equal(r.name, "Furret");
    assert.equal(r.number, "136/189");
    assert.ok(!r.words.includes("Sentret"));
  });

  test("a name ending in V or ex keeps its ending; a stray letter before the name doesn't count", () => {
    assert.equal(readCardLines([line(30, 30, "V", "Pikachu", "V", "HP190")]).name, "Pikachu V");
    assert.equal(readCardLines([line(30, 30, "Charizard", "ex", "330", "HP")]).name, "Charizard ex");
    assert.equal(readCardLines([line(30, 30, "Mr.", "Mime")]).name, "Mr. Mime");
  });

  test("a trainer: the card kind is left out and an apostrophe stays", () => {
    const r = readCardLines([line(20, 12, "TRAINER", "Supporter"), line(40, 30, "Professor’s", "Research"), line(570, 9, "147/202", "★")]);
    assert.equal(r.name, "Professor's Research");
    assert.equal(r.number, "147/202");
  });

  test("what OCR makes of the slash and of zeros is put right", () => {
    assert.equal(printedPairIn("136|189"), "136/189");
    assert.equal(printedPairIn("136 I 189"), "136/189");
    assert.equal(printedPairIn("1O5/189"), "105/189");
    assert.equal(printedPairIn("TG05/TG30"), "TG05/TG30");
    assert.equal(printedPairIn("201/189"), "201/189");
  });

  test("a creature's power and toughness, or a fraction in the text, isn't a card number", () => {
    assert.equal(printedPairIn("3/3"), null);
    assert.equal(printedPairIn("12/12"), null);
    assert.equal(printedPairIn("Draw 2 cards"), null);
    assert.equal(printedPairIn("999/102"), null);
  });

  test("a promo's number, with or without the space", () => {
    assert.equal(promoNumberIn("SWSH 050"), "SWSH050");
    assert.equal(promoNumberIn("SM60"), "SM60");
    assert.equal(promoNumberIn("Swirl 50"), null);
    assert.equal(readCardLines([line(30, 30, "Pikachu"), line(580, 9, "SWSH", "050")]).number, "SWSH050");
  });

  test("an old stage 2's small print above the name is left out", () => {
    const r = readCardLines([
      line(14, 12, "Put", "Charizard", "on", "the", "Stage", "1", "card"),
      line(30, 12, "Charizard", "120", "HP"),
      line(580, 8, "4/102"),
    ]);
    assert.deepEqual([r.name, r.number], ["Charizard", "4/102"]);
  });

  test("a 1999 card says Wizards beside Nintendo: still Pokémon", () => {
    const r = readCardLines([
      line(30, 24, "Charizard", "120", "HP"),
      line(580, 8, "Illus.", "Someone", "©", "1995,96,98,99", "Nintendo,", "Creatures,", "GAMEFREAK.", "©", "1999", "Wizards.", "4/102", "*"),
    ]);
    assert.deepEqual([r.source, r.name, r.number], ["tcgdex", "Charizard", "4/102"]);
  });

  test("unsure words and shapes in the artwork read as letters are left out", () => {
    const r = readCardLines([line(30, 30, ["Furret", 92], ["Xqzt", 30]), line(200, 140, "WWW"), line(580, 9, "136/189")]);
    assert.equal(r.name, "Furret");
  });

  test("a name missed at the top isn't replaced by a word from the card's text", () => {
    const r = readCardLines([
      line(30, 20, "HP110"),
      line(330, 10, "NO.", "162", "Long", "Body", "Pokémon"),
      line(420, 18, "Tail", "Smash", "90"),
      line(560, 9, "Flip", "a", "coin.", "If", "tails,", "this", "attack", "does", "nothing."),
      line(580, 9, "136/189"),
    ]);
    assert.deepEqual([r.name, r.number], ["", "136/189"]);
  });

  test("nothing read is an empty reading", () => {
    assert.deepEqual(readCardLines([]), EMPTY_READING);
    assert.deepEqual(readCardLines([line(30, 20, ["blur", 10])]), EMPTY_READING);
  });
});

describe("reading a Magic card", () => {
  test("a newer card: the collector number above the set code, the year after the © left alone", () => {
    const r = readCardLines([
      line(20, 22, "Lightning", "Bolt", "R"),
      line(330, 20, "Instant"),
      line(400, 12, "Lightning", "Bolt", "deals", "3", "damage", "to", "any", "target."),
      line(560, 8, "0123", "R"),
      line(572, 8, "MOM", "•", "EN", "Some", "Artist", "™", "&", "©", "2023", "Wizards", "of", "the", "Coast"),
    ]);
    assert.equal(r.source, "scryfall");
    assert.equal(r.name, "Lightning Bolt");
    assert.equal(r.setCode, "MOM");
    assert.equal(r.number, "0123");
  });

  test("an older card: number over count above the set code; power and toughness aren't it", () => {
    const r = readCardLines([line(20, 22, "Some", "Creature"), line(550, 8, "123/274", "R"), line(562, 8, "KLD", "*", "EN", "Artist"), line(556, 16, "3/3")]);
    assert.equal(r.setCode, "KLD");
    assert.equal(r.number, "123");
    assert.equal(r.source, "scryfall");
  });

  test("the dot read as «, the copyright on the line between", () => {
    const r = readCardLines([
      line(20, 22, ["ightning", 80], "Bolt"),
      line(556, 8, "U", "0163"),
      line(564, 8, "™", "&", "©", "2026", "Wizards", "of", "the", "Coast"),
      line(572, 8, "FDC", "«", "EN", "»", "SOME", "ARTIST"),
    ]);
    assert.deepEqual([r.source, r.setCode, r.number], ["scryfall", "FDC", "0163"]);
  });

  test("the dot may be lost: a set code and EN with no slash number is still Magic", () => {
    const r = readCardLines([line(20, 22, "Some", "Card"), line(560, 8, "0042", "U"), line(572, 8, "LTR", "EN", "Artist")]);
    assert.equal(r.setCode, "LTR");
    assert.equal(r.number, "0042");
  });
});

describe("ordering the matches", () => {
  const hits = [
    { name: "Sentret", number: "135" },
    { name: "Furret", number: "94" },
    { name: "Furret", number: "136" },
  ];

  test("the name and the number both fit: first, and a confident match", () => {
    const r = rankCardHits(hits, { name: "Furret", words: [], number: "136/189" });
    assert.deepEqual(r.hits[0], { name: "Furret", number: "136" });
    assert.equal(r.best, true);
  });

  test("a misread name still finds its card, but isn't called a match", () => {
    const r = rankCardHits(hits, { name: "Furet", words: [], number: "" });
    assert.equal(r.hits[0].name, "Furret");
    assert.equal(r.best, false);
  });

  test("the same name and number in two sets: the one the set's count found wins; a tie isn't a match", () => {
    const twins = [
      { name: "Charizard", number: "4" },
      { name: "Charizard", number: "4", exact: true },
    ];
    const r = rankCardHits(twins, { name: "Charizard", words: [], number: "4/102" });
    assert.equal(r.hits[0].exact, true);
    assert.equal(r.best, true);
    const tie = rankCardHits([twins[0], { ...twins[0] }], { name: "Charizard", words: [], number: "4/102" });
    assert.equal(tie.best, false);
  });

  test("nothing read keeps the catalog's order", () => {
    assert.deepEqual(rankCardHits(hits, { name: "", words: [], number: "" }), { hits, best: false });
  });

  test("names compare without accents, case or Pokémon endings", () => {
    assert.equal(nameSimilarity("Flabébé", "FLABEBE"), 1);
    assert.equal(nameSimilarity("Charizard ex", "Charizard"), 1);
    assert.ok(nameSimilarity("Furret", "Sentret") < 0.6);
  });

  test("printed numbers compare without leading zeros, also after a letter prefix", () => {
    assert.equal(cardNumberKey("004/102"), "4");
    assert.equal(cardNumberKey("TG05"), cardNumberKey("tg5"));
    assert.equal(cardNumberKey("SWSH050"), "swsh50");
    assert.equal(cardNumberKey("0"), "0");
  });
});

describe("card pictures", () => {
  test("a TCGdex picture is a three-part path on its own image server", () => {
    assert.equal(cardImagePath("tcgdex", "https://assets.tcgdex.net/en/swsh/swsh3/136"), "swsh/swsh3/136");
    assert.equal(cardImagePath("tcgdex", "https://assets.tcgdex.net/en/sv/sv03.5/TG05/"), "sv/sv03.5/TG05");
    assert.equal(cardImagePath("tcgdex", "https://example.com/en/swsh/swsh3/136"), null);
    assert.equal(cardImagePath("tcgdex", "https://assets.tcgdex.net/en/../secret/x"), null);
    assert.equal(cardImagePath("tcgdex", "https://assets.tcgdex.net/en/swsh/swsh3/136?x=1"), null);
    assert.equal(cardImagePath("tcgdex", null), null);
  });

  test("a Scryfall picture is the front image's path, its version mark dropped", () => {
    const id = "6da045f8-6278-4c84-9d39-025adf0789c1";
    assert.equal(cardImagePath("scryfall", `https://cards.scryfall.io/small/front/6/d/${id}.jpg?1562404626`), `front/6/d/${id}`);
    assert.equal(cardImagePath("scryfall", `https://cards.scryfall.io.evil.test/small/front/6/d/${id}.jpg`), null);
    assert.equal(cardImagePath("scryfall", `https://cards.scryfall.io/small/back/6/d/${id}.jpg`), null);
  });

  test("the address fetched for each size, and only for a valid path", () => {
    assert.equal(cardImageUrl("tcgdex", "swsh/swsh3/136", "low"), "https://assets.tcgdex.net/en/swsh/swsh3/136/low.webp");
    assert.equal(cardImageUrl("tcgdex", "swsh/swsh3/136", "high"), "https://assets.tcgdex.net/en/swsh/swsh3/136/high.webp");
    assert.equal(cardImageUrl("tcgdex", "swsh/../136", "low"), null);
    assert.equal(cardImageUrl("tcgdex", "a/b", "low"), null);
    const id = "6da045f8-6278-4c84-9d39-025adf0789c1";
    assert.equal(cardImageUrl("scryfall", `front/6/d/${id}`, "low"), `https://cards.scryfall.io/small/front/6/d/${id}.jpg`);
    assert.equal(cardImageUrl("scryfall", `front/6/d/${id}`, "high"), `https://cards.scryfall.io/normal/front/6/d/${id}.jpg`);
    assert.equal(cardImageUrl("scryfall", "front/x/y/z", "low"), null);
    assert.equal(cardImageSrc("tcgdex", "sv/sv03.5/TG05"), "/api/card-images?s=tcgdex&p=sv%2Fsv03.5%2FTG05&v=low");
  });

  test("only WebP, JPEG and PNG bytes are passed on", () => {
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 0]);
    assert.equal(sniffCardImage(webp), "image/webp");
    assert.equal(sniffCardImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
    assert.equal(sniffCardImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
    assert.equal(sniffCardImage(new TextEncoder().encode("<svg onload=alert(1)>")), null);
    assert.equal(sniffCardImage(new Uint8Array([0x52, 0x49, 0x46, 0x46])), null);
  });
});
