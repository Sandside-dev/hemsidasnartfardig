import { describe, expect, it } from "vitest";
import { amountsIn, buildKnowledge, datesIn, dedupeSections, emailsIn, normalizePath, normalizeUrl, numbersIn, parseChatInfo, phonesIn, urlsIn } from "../src/core/knowledge";
import type { SourceText } from "../src/core/types";

describe("Chattinfo-sidan", () => {
  it("är på och tom om sidan saknas", () => {
    expect(parseChatInfo("")).toEqual({ on: true, extra: "", skipPaths: [] });
  });

  it("förstår av och på i olika skrivsätt", () => {
    expect(parseChatInfo("Chatten: AV").on).toBe(false);
    expect(parseChatInfo("chatten: av\nVi har sommarstängt v. 29.").on).toBe(false);
    expect(parseChatInfo("# Chatten: PÅ").on).toBe(true);
    expect(parseChatInfo("Chatt = off").on).toBe(false);
  });

  it("behåller övrig text som extra information", () => {
    const info = parseChatInfo("Chatten: PÅ\nVi tar emot presentkort.\nLäs inte: https://skolan.example/gammal-sida/\n- Vi har stängt på julafton.");
    expect(info.extra).toBe("Vi tar emot presentkort.\n- Vi har stängt på julafton.");
    expect(info.skipPaths).toEqual(["/gammal-sida/"]);
  });
});

describe("sökvägar och adresser", () => {
  it("gör om adresser till samma form", () => {
    expect(normalizePath("https://skolan.example/Priser")).toBe("/priser/");
    expect(normalizePath("priser/")).toBe("/priser/");
    expect(normalizeUrl("https://www.Skolan.example/priser/).")).toBe("https://skolan.example/priser");
  });
});

describe("fakta ur text", () => {
  it("hittar tal med och utan tusentalsavgränsare", () => {
    expect(numbersIn("13 500 kr, 955 kr, 1000kr och 20.900")).toEqual(["13500", "955", "1000", "20900"]);
  });

  it("hittar belopp och procentsatser", () => {
    expect(amountsIn("Det kostar 13 500 kr eller 955 kronor, 20 % rabatt, 1 050:-")).toEqual(["13500", "955", "20", "1050"]);
    expect(amountsIn("Lektionen är 55 minuter och 20 lektioner ingår")).toEqual([]);
  });

  it("hittar datum i ord och som ÅÅÅÅ-MM-DD", () => {
    expect(datesIn("måndag 16 november, 2026-12-14 och December 24th")).toEqual(["11-16", "12-24", "12-14"]);
  });

  it("tolkar inte 1/2 som datum om det inte är begärt", () => {
    expect(datesIn("Riskutbildning 1/2")).toEqual([]);
    expect(datesIn("Kursen går 16/11", { slash: true })).toEqual(["11-16"]);
  });

  it("hittar telefonnummer, e-post och länkar", () => {
    expect(phonesIn("Ring 070-542 00 24 eller +46 70 542 00 24. Swish: 123 451 62 58")).toEqual(["0705420024", "0705420024"]);
    expect(emailsIn("Mejla Info@Skolan.example!")).toEqual(["info@skolan.example"]);
    expect(urlsIn("Se https://skolan.example/priser/. Tack")).toEqual(["https://skolan.example/priser"]);
  });
});

function source(id: string, text: string): SourceText {
  return { id, title: id, url: `https://skolan.example/${id}/`, text, changedAt: "2026-11-11T10:00:00Z" };
}

describe("avsnitt som upprepas på flera sidor", () => {
  const shared = "## Kommande kurser\nRiskutbildning 2\nmåndag 16 november";
  const sources = [
    source("priser", `# Priser\n## Övriga priser\nRiskutbildning 2\n2 800 kr/deltagare\n${shared}`),
    source("om", `# Om oss\nVi är två lärare.\n${shared}`),
    source("bil", `# Bilen\nFord Kuga.\n${shared}`),
  ];
  const result = dedupeSections(sources, new Set(["priser", "om", "bil"]));

  it("tas bort från sidorna och sparas en gång", () => {
    expect(result.shared).toBe(shared);
    for (const s of result.sources) expect(s.text).not.toContain("Kommande kurser");
  });

  it("rör inte samma rad när den står i ett annat sammanhang", () => {
    expect(result.sources[0]!.text).toContain("Riskutbildning 2\n2 800 kr/deltagare");
  });

  it("lämnar avsnitt som bara finns på två sidor", () => {
    const two = dedupeSections(sources.slice(0, 2), new Set(["priser", "om"]));
    expect(two.shared).toBe("");
    expect(two.sources[1]!.text).toContain("Kommande kurser");
  });
});

describe("kunskapstexten", () => {
  const knowledge = buildKnowledge({
    sources: [source("priser", "# Priser\nKörlektion 955 kr"), source("tom", "  ")],
    dedupeIds: new Set(),
    chatInfo: { on: false, extra: "Vi tar emot presentkort.", skipPaths: [] },
    staticNotes: "Boka kurs: https://boka.example/skolan/kurser",
    now: new Date("2026-11-11T10:00:00Z"),
  });

  it("innehåller källor, fasta uppgifter och extra information", () => {
    expect(knowledge.doc).toContain('<kalla titel="priser" adress="https://skolan.example/priser/">');
    expect(knowledge.doc).toContain("https://boka.example/skolan/kurser");
    expect(knowledge.doc).toContain("<extra_information_fran_foretaget>\nVi tar emot presentkort.");
  });

  it("räknar bara källor som har text och minns om chatten är avstängd", () => {
    expect(knowledge.sourceCount).toBe(1);
    expect(knowledge.chatOn).toBe(false);
  });

  it("samlar fakta som svaren kontrolleras mot", () => {
    expect(knowledge.facts.numbers).toContain("955");
    expect(knowledge.facts.urls).toContain("https://boka.example/skolan/kurser");
  });
});
