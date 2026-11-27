import { describe, expect, it } from "vitest";
import { decodeEntities, htmlToLines, htmlToText, sitemapUrls } from "../src/core/extract";
import { COURSES_PAGE, PRICE_PAGE, TEST_CONFIG } from "./helpers";

const pageOptions = { baseUrl: "https://skolan.example/priser/", ...TEST_CONFIG.pageExtract };

describe("läsning av en vanlig sida", () => {
  const lines = htmlToLines(PRICE_PAGE, pageOptions);

  it("tar med rubriker, punktlistor och priser", () => {
    expect(lines).toContain("# Priser");
    expect(lines).toContain("## Bilpaket 1");
    expect(lines).toContain("- 10 Körlektioner á 55 minuter");
    expect(lines).toContain("## Pris: 13 500 kr");
    expect(lines).toContain("2 800 kr/deltagare");
  });

  it("skriver ut länkens adress efter länktexten", () => {
    expect(lines).toContain("Läs mer och boka (https://boka.example/skolan/ehandel/9863/)");
  });

  it("hoppar över sidhuvud och sidfot", () => {
    const text = lines.join("\n");
    expect(text).not.toContain("Start");
    expect(text).not.toContain("KONTAKT");
  });

  it("hoppar över omdömen även när taggarna inte stängs ordentligt", () => {
    const text = lines.join("\n");
    expect(text).not.toContain("Bästa skolan");
    // Det som kommer efter omdömena ska fortfarande finnas med.
    expect(text).toContain("## Kommande kurser");
  });

  it("hoppar över formulär, skript och stilmallar", () => {
    const text = lines.join("\n");
    expect(text).not.toContain("Personnummer");
    expect(text).not.toContain("color:red");
  });
});

describe("läsning av sidfoten", () => {
  it("ger bara sidfotens text, utan telefonlänkens adress", () => {
    const text = htmlToText(PRICE_PAGE, { baseUrl: "https://skolan.example/", region: "footer" });
    expect(text).toBe("## KONTAKT\n- info@skolan.example\n- 070-111 22 33\nMån-tors: 10.00 - 17.00");
  });
});

describe("läsning av bokningssidan", () => {
  const base = { baseUrl: "https://boka.example/skolan/kurser", region: "all" as const };

  it("tar ut kurslistan mellan två markeringar och gör länkar fullständiga", () => {
    const lines = htmlToLines(COURSES_PAGE, { ...base, startAfterLine: "Sidan skapad", endBeforeLine: "Genvägar" });
    expect(lines).toEqual([
      "##### Risktvåan",
      "Måndag 2026-11-16",
      "Kl: 09:45-15:45",
      "Pris 2 800 kr",
      "1 ledig plats kvar",
      "Välj (https://boka.example/skolan/kurs/boka/101/1/)",
    ]);
  });

  it("läser dolda villkor bara när det är begärt", () => {
    const options = { ...base, startAtLine: "§4", endBeforeLine: "§8" };
    expect(htmlToLines(COURSES_PAGE, options)).toEqual([]);
    expect(htmlToLines(COURSES_PAGE, { ...options, includeHidden: true })).toEqual([
      "### §4 Bokningsregler",
      "Avbokning senast klockan 12 vardagen innan.",
    ]);
  });
});

describe("hjälpfunktioner", () => {
  it("avkodar tecken", () => {
    expect(decodeEntities("F&ouml;retag &amp; sl&auml;p &#8211; &sect;4 &#x41;")).toBe("Företag & släp – §4 A");
  });

  it("behandlar skadlig HTML som text och kör den aldrig", () => {
    const text = htmlToText("<body><p>Hej <script>alert(1)</script><b>där</b> &lt;img onerror=x&gt;</p></body>", { baseUrl: "https://x.example/", region: "all" });
    expect(text).toBe("Hej där <img onerror=x>");
  });

  it("läser adresserna i en sitemap", () => {
    const xml = "<urlset><url><loc>https://skolan.example/</loc></url><url><loc> https://skolan.example/priser/ </loc></url></urlset>";
    expect(sitemapUrls(xml)).toEqual(["https://skolan.example/", "https://skolan.example/priser/"]);
  });
});
