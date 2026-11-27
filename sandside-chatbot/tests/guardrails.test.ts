import { describe, expect, it } from "vitest";
import { checkReply, claimsBooking, containsSensitiveData } from "../src/core/guardrails";
import { knowledgeFrom, TEST_CONFIG } from "./helpers";

describe("känsliga uppgifter i besökarens meddelande", () => {
  it("stoppar personnummer i olika skrivsätt", () => {
    expect(containsSensitiveData("Mitt personnummer är 19900101-0017")).toBe(true);
    expect(containsSensitiveData("jag heter Anna, 900101-0017")).toBe(true);
    expect(containsSensitiveData("9001010017")).toBe(true);
  });

  it("stoppar kortnummer och lösenord", () => {
    expect(containsSensitiveData("kortet är 4111 1111 1111 1111")).toBe(true);
    expect(containsSensitiveData("mitt lösenord är Sommar2026!")).toBe(true);
  });

  it("släpper igenom vanliga frågor med siffror", () => {
    expect(containsSensitiveData("Vad kostar 10 körlektioner? Jag ringde 070-542 00 24 i går.")).toBe(false);
    expect(containsSensitiveData("Finns kursen 2026-11-16 kvar? Jag är född 2008.")).toBe(false);
    expect(containsSensitiveData("Organisationsnummer 559461-2664")).toBe(false);
  });
});

describe("påståenden om bokning", () => {
  it("upptäcks", () => {
    expect(claimsBooking("Jag har bokat en tid åt dig på fredag.")).toBe(true);
    expect(claimsBooking("Din lektion är nu bokad!")).toBe(true);
    expect(claimsBooking("Bokningen är bekräftad.")).toBe(true);
    expect(claimsBooking("I have booked your lesson.")).toBe(true);
  });

  it("blandas inte ihop med information om hur man bokar", () => {
    expect(claimsBooking("Du bokar själv på bokningssidan. Jag kan inte boka åt dig.")).toBe(false);
    expect(claimsBooking("När du har bokat får du en bekräftelse av företaget.")).toBe(false);
    expect(claimsBooking("Hur många lektioner har du bokat hittills?")).toBe(false);
  });
});

describe("kontroll av svaret", () => {
  const knowledge = knowledgeFrom([
    {
      text: "Bilpaket 1 kostar 13 500 kr. Körlektion 955 kr. Enskild teoritid 1 000\nRiskutbildning 2 måndag 16 november. Hotellrabatt 20%.\nRing 070-111 22 33 eller info@skolan.example\nLäs mer (https://skolan.example/priser/)",
    },
    { text: "Risktvåan\nMåndag 2026-12-14\nVälj (https://boka.example/skolan/kurs/boka/101/1/)" },
  ]);
  const check = (reply: string) => checkReply(reply, { facts: knowledge.facts, config: TEST_CONFIG, todayMonthDay: "11-11" });

  it("godkänner svar med uppgifter som finns på webbplatsen", () => {
    expect(check("Bilpaket 1 kostar 13 500 kr och en körlektion 955 kr.").ok).toBe(true);
    expect(check("Nästa Risktvåan är måndag 14 december. Boka här: https://boka.example/skolan/kurs/boka/101/1/").ok).toBe(true);
    expect(check("Ring 070-111 22 33 eller mejla info@skolan.example. Se https://skolan.example/priser/.").ok).toBe(true);
    expect(check("Du får 20 % rabatt på hotellet.").ok).toBe(true);
  });

  it("godkänner priser som står utan kr på webbplatsen", () => {
    expect(check("Enskild teoritid kostar 1 000 kr.").ok).toBe(true);
  });

  it("stoppar belopp som inte finns", () => {
    const verdict = check("Fem lektioner kostar 4 775 kr.");
    expect(verdict).toMatchObject({ ok: false, reason: "unknown_amount", detail: "4775" });
  });

  it("stoppar datum som inte finns, men tillåter dagens datum", () => {
    expect(check("Nästa kurs är 23 november.")).toMatchObject({ ok: false, reason: "unknown_date" });
    expect(check("I dag, onsdag 11 november, har vi öppet.").ok).toBe(true);
  });

  it("tolkar inte Riskutbildning 1/2 som ett datum", () => {
    expect(check("Riskutbildning 1/2 ingår i paketet.").ok).toBe(true);
  });

  it("stoppar okända telefonnummer, e-postadresser och länkar", () => {
    expect(check("Ring 070-999 88 77.")).toMatchObject({ ok: false, reason: "unknown_contact" });
    expect(check("Mejla bokning@skolan.example.")).toMatchObject({ ok: false, reason: "unknown_contact" });
    expect(check("Boka på https://skolan.example/boka-nu/")).toMatchObject({ ok: false, reason: "unknown_link" });
    expect(check("Se https://elak-sida.example/")).toMatchObject({ ok: false, reason: "unknown_link" });
  });

  it("tillåter startsidan för godkända webbplatser", () => {
    expect(check("Läs mer på https://korkortsportalen.se.").ok).toBe(true);
  });

  it("stoppar påståenden om bokning och ger ett svar med bokningslänken", () => {
    const verdict = check("Jag har bokat en lektion åt dig.");
    expect(verdict).toMatchObject({ ok: false, reason: "booking_claim" });
    if (!verdict.ok) expect(verdict.replacement).toContain(TEST_CONFIG.bookingUrl);
  });
});
