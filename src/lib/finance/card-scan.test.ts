import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cardQueryProblem,
  certPageUrl,
  normalizeCert,
  numberSpellings,
  officialCount,
  parsePrintedNumber,
  pickCert,
  psaAnswerSchema,
  psaCertDetails,
  readAiCardAnswer,
  readCertBarcode,
  normalizeSetCode,
} from "./card-scan";
import { CollectionInputError } from "./collections";

describe("cert numbers", () => {
  it("keeps letters and digits in capitals, drops spaces and dashes", () => {
    assert.equal(normalizeCert(" 1234 5678 "), "12345678");
    assert.equal(normalizeCert("ab-12-cd"), "AB12CD");
    assert.equal(normalizeCert("   "), null);
  });
  it("refuses what can't be one", () => {
    assert.throws(() => normalizeCert("123"), CollectionInputError);
    assert.throws(() => normalizeCert("1".repeat(21)), CollectionInputError);
    assert.throws(() => normalizeCert("12345/678"), CollectionInputError);
  });
  it("links only graders whose page takes the number", () => {
    assert.equal(certPageUrl("psa", "12345678"), "https://www.psacard.com/cert/12345678");
    assert.equal(certPageUrl("cgc", "4000000001"), "https://www.cgccards.com/certlookup/4000000001/");
    assert.equal(certPageUrl("pcgs", "40000000"), "https://www.pcgs.com/cert/40000000");
    assert.equal(certPageUrl("bgs", "0012345678"), null);
    assert.equal(certPageUrl("other", "12345"), null);
  });
});

describe("a slab label's barcode", () => {
  it("reads a plain cert number", () => {
    assert.deepEqual(readCertBarcode("12345678"), { grader: null, cert: "12345678" });
    assert.deepEqual(readCertBarcode(" 0012345678\n"), { grader: null, cert: "0012345678" });
  });
  it("reads a grader's address: the grader from its host, the cert from its longest digit run", () => {
    assert.deepEqual(readCertBarcode("https://www.psacard.com/cert/87654321/psa"), { grader: "psa", cert: "87654321" });
    assert.deepEqual(readCertBarcode("https://www.cgccards.com/certlookup/4000000001/0_0/"), { grader: "cgc", cert: "4000000001" });
    assert.deepEqual(readCertBarcode("http://pcgs.com/cert/40000000?grade=65"), { grader: "pcgs", cert: "40000000" });
    assert.deepEqual(readCertBarcode("https://example.com/item/12345?x=1234567"), { grader: null, cert: "1234567" });
    // Two runs as long: the first.
    assert.deepEqual(readCertBarcode("https://www.psacard.com/cert/11111/22222"), { grader: "psa", cert: "11111" });
  });
  it("ignores what isn't one", () => {
    assert.equal(readCertBarcode(""), null);
    assert.equal(readCertBarcode("https://www.psacard.com/"), null);
    assert.equal(readCertBarcode("not a cert"), null);
    assert.equal(readCertBarcode("ABCDEFGH"), null);
    assert.equal(readCertBarcode("AB12"), null);
    assert.deepEqual(readCertBarcode("sgc-1234567"), { grader: null, cert: "SGC1234567" });
    assert.equal(readCertBarcode("x".repeat(301)), null);
    assert.equal(readCertBarcode("https://exa mple.com/123456"), null);
  });
  it("prefers a reading that names the grader", () => {
    assert.deepEqual(pickCert(["12345678", "https://www.psacard.com/cert/12345678"]), { grader: "psa", cert: "12345678" });
    assert.deepEqual(pickCert(["junk!", "87654321"]), { grader: null, cert: "87654321" });
    assert.equal(pickCert([]), null);
  });
});

describe("a card's printed number", () => {
  it("splits number and set count", () => {
    assert.deepEqual(parsePrintedNumber("123/182"), { number: "123", total: "182" });
    assert.deepEqual(parsePrintedNumber("004 / 102"), { number: "004", total: "102" });
    assert.deepEqual(parsePrintedNumber("PAR EN 123/182"), { number: "123", total: "182" });
    assert.deepEqual(parsePrintedNumber("tg05/tg30"), { number: "TG05", total: "TG30" });
    assert.deepEqual(parsePrintedNumber("200/182"), { number: "200", total: "182" });
  });
  it("takes a number alone", () => {
    assert.deepEqual(parsePrintedNumber("136"), { number: "136", total: null });
    assert.deepEqual(parsePrintedNumber("123a"), { number: "123A", total: null });
    assert.deepEqual(parsePrintedNumber("SWSH050"), { number: "SWSH050", total: null });
  });
  it("refuses the rest", () => {
    assert.equal(parsePrintedNumber(""), null);
    assert.equal(parsePrintedNumber("Charizard"), null);
    assert.equal(parsePrintedNumber("12345/1"), null);
    assert.equal(parsePrintedNumber("1/2/3/4/5/6/7/8/9/10/11/12/13/14/15/16/17"), null);
  });
  it("gives the set count only when it's digits", () => {
    assert.equal(officialCount("182"), 182);
    assert.equal(officialCount("TG30"), null);
    assert.equal(officialCount("0"), null);
    assert.equal(officialCount(null), null);
  });
  it("spells the number the ways a catalog may", () => {
    assert.deepEqual(numberSpellings({ number: "004", total: "102" }), ["004", "4"]);
    assert.deepEqual(numberSpellings({ number: "4", total: "102" }), ["4", "004"]);
    assert.deepEqual(numberSpellings({ number: "136", total: "189" }), ["136"]);
    assert.deepEqual(numberSpellings({ number: "TG05", total: "TG30" }), ["TG05", "TG5"]);
    assert.deepEqual(numberSpellings({ number: "123A", total: null }), ["123A"]);
    assert.deepEqual(numberSpellings({ number: "★12", total: null }), ["★12"]);
  });
  it("says when a search has too little to go on", () => {
    const q = (source: "tcgdex" | "scryfall", name: string, number: string, setCode = "") => cardQueryProblem({ source, name, number, setCode });
    assert.equal(q("tcgdex", "Fu", ""), null);
    assert.equal(q("tcgdex", "", "136/189"), null);
    assert.match(q("tcgdex", "", "136") ?? "", /count after the slash/);
    assert.match(q("tcgdex", "F", "TG05/TG30") ?? "", /count after the slash/);
    assert.equal(q("scryfall", "", "0123", "mom"), null);
    assert.match(q("scryfall", "", "0123") ?? "", /set code/);
    assert.equal(q("scryfall", "Render Inert", ""), null);
  });
  it("reads a Magic set code", () => {
    assert.equal(normalizeSetCode(" mom "), "MOM");
    assert.equal(normalizeSetCode("2X2"), "2X2");
    assert.equal(normalizeSetCode("123"), null);
    assert.equal(normalizeSetCode("TOOLONG1"), null);
  });
});

describe("PSA's answer", () => {
  const answer = (cert: Record<string, unknown> | null) => psaAnswerSchema.parse({ PSACert: cert, IsValidRequest: true, ServerMessage: "Request successful" });
  it("becomes the item's fields, as PSA prints them", () => {
    const a = answer({
      CertNumber: "12345678",
      SpecID: 1,
      Year: "1999",
      Brand: "POKEMON GAME",
      Category: "TCG CARDS",
      CardNumber: "4",
      Subject: "CHARIZARD-HOLO",
      Variety: "1ST EDITION",
      CardGrade: "GEM MT 10",
      GradeDescription: "GEM MINT 10",
      TotalPopulation: 100,
    });
    assert.deepEqual(psaCertDetails(a, "12345678"), {
      grader: "psa",
      cert: "12345678",
      kind: "card",
      name: "CHARIZARD-HOLO",
      setName: "1999 POKEMON GAME 1ST EDITION",
      number: "4",
      grade: "PSA GEM MT 10",
    });
  });
  it("takes numbers as text and fills what's missing", () => {
    const a = answer({ CertNumber: 87654321, Year: 2021, Subject: "  PIKACHU\u0007  ", GradeDescription: "MINT 9", Category: "" });
    assert.deepEqual(psaCertDetails(a, "87654321"), { grader: "psa", cert: "87654321", kind: "card", name: "PIKACHU", setName: "2021", number: "", grade: "PSA MINT 9" });
  });
  it("tells coins and packs apart, and keeps the typed cert when PSA's is odd", () => {
    assert.equal(psaCertDetails(answer({ Subject: "1921 MORGAN", Category: "COINS" }), "11111")?.kind, "coin");
    assert.equal(psaCertDetails(answer({ Subject: "BOOSTER PACK", Category: "PACKS" }), "11111")?.kind, "sealed");
    assert.equal(psaCertDetails(answer({ Subject: "TICKET", Category: "TICKETS", CertNumber: "??" }), "22222")?.cert, "22222");
  });
  it("gives nothing without a cert or a subject", () => {
    assert.equal(psaCertDetails(answer(null), "1"), null);
    assert.equal(psaCertDetails(answer({ CertNumber: "12345678", Subject: " " }), "12345678"), null);
  });
  it("cuts long fields to the item's limits", () => {
    const d = psaCertDetails(answer({ Subject: "X".repeat(500), Brand: "Y".repeat(500), CardGrade: "Z".repeat(80) }), "12345");
    assert.equal(d?.name.length, 120);
    assert.equal(d?.setName.length, 120);
    assert.equal(d?.grade.length, 40);
  });
});

describe("an AI's reading of a card photo", () => {
  it("takes the first JSON object and the search's fields", () => {
    const g = readAiCardAnswer('Sure! {"game": "Pokémon", "name": "Furret", "set": "Darkness Ablaze", "setCode": "daa", "number": "136/189"} Hope that helps.');
    assert.deepEqual(g, { game: "pokemon", name: "Furret", setName: "Darkness Ablaze", setCode: "DAA", number: "136/189" });
  });
  it("reads Magic and tidies the number", () => {
    const g = readAiCardAnswer('{"game":"Magic: The Gathering","name":"Render Inert","setCode":"MOM","number":"0123 R"}');
    assert.deepEqual(g, { game: "magic", name: "Render Inert", setName: "", setCode: "MOM", number: "" });
    assert.equal(readAiCardAnswer('{"game":"mtg","name":"X","number":"123"}')?.number, "123");
  });
  it("drops what doesn't fit", () => {
    assert.equal(readAiCardAnswer("no json here"), null);
    assert.equal(readAiCardAnswer("{not json}"), null);
    assert.equal(readAiCardAnswer('{"name": 5}'), null);
    assert.equal(readAiCardAnswer('{"game":"other","name":"","number":""}'), null);
    assert.equal(readAiCardAnswer('{"game":"chess","name":"Knight","setCode":"<script>"}')?.setCode, "");
    assert.equal(readAiCardAnswer(`{"name":"${"N".repeat(300)}"}`)?.name.length, 120);
  });
});
