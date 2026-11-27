import { describe, expect, it } from "vitest";
import { matchSuggestion, OTHER_TOPIC, TOPICS, topicLabel, topicsOf } from "../src/core/topics";

describe("ämnen i en fråga", () => {
  it("känner igen vanliga ämnen, även med å, ä och ö", () => {
    expect(topicsOf("Vad kostar ett paket med tjänster?")).toEqual(expect.arrayContaining(["priser", "utbud"]));
    expect(topicsOf("Hur bokar jag en tid?")).toContain("bokning");
    expect(topicsOf("När har ni öppet?")).toEqual(expect.arrayContaining(["tider"]));
    expect(topicsOf("Vilka öppettider har ni på lördagar?")).toContain("tider");
    expect(topicsOf("Kan jag betala med Swish?")).toContain("priser");
    expect(topicsOf("Vad är er e-post?")).toContain("kontakt");
    expect(topicsOf("How much does it cost?")).toContain("priser");
  });

  it("räknar varje ämne en gång per fråga", () => {
    expect(topicsOf("Pris? Vad kostar det? Priser!").filter((t) => t === "priser")).toHaveLength(1);
  });

  it("lägger frågor utan känt ämne under övrigt", () => {
    expect(topicsOf("Hej!")).toEqual([OTHER_TOPIC]);
    // "kr" ska bara räknas som ett helt ord, inte som början på "kring".
    expect(topicsOf("Runt omkring")).toEqual([OTHER_TOPIC]);
  });

  it("har ett namn för varje ämne", () => {
    for (const topic of TOPICS) expect(topicLabel(topic.id)).toBe(topic.label);
    expect(topicLabel(OTHER_TOPIC)).toBe("Övrigt");
    expect(topicLabel("finns-inte")).toBe("Övrigt");
  });
});

describe("förslagsknapparna", () => {
  const suggestions = ["Vad kostar det?", "När har ni öppet?"];

  it("känner igen en fråga som kommer från en förslagsknapp", () => {
    expect(matchSuggestion("Vad kostar det?", suggestions)).toBe("Vad kostar det?");
    expect(matchSuggestion("  när har  ni öppet? ", suggestions)).toBe("När har ni öppet?");
  });

  it("räknar inte egna frågor som förslag", () => {
    expect(matchSuggestion("Vad kostar det på lördagar?", suggestions)).toBeNull();
  });
});
