import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, generateCode, hashCode, readSession, signSession } from "../src/auth";
import { buildSystemPrompt } from "../src/core/prompt";
import { replies } from "../src/core/guardrails";
import { loadKnowledge, loadSkipped, refreshOne, rotationIds, savePanel, rebuild } from "../src/refresh";
import { defaultConfig, scopedKv, validateFullConfig } from "../src/tenants";
import { fakeWeb, memoryKv, simplePage } from "./helpers";

const NEW = { id: "salong", name: "Salong Anna", siteUrl: "https://salong.example", phone: "010-123 45", email: "hej@salong.example" };

describe("skydd av koder och nycklar", () => {
  it("krypterar så att bara rätt hemlighet låser upp", async () => {
    const stored = await encryptSecret("sk-ant-hemlig", "hemlighet-1");
    expect(stored).not.toContain("hemlig");
    expect(await decryptSecret(stored, "hemlighet-1")).toBe("sk-ant-hemlig");
    expect(await decryptSecret(stored, "hemlighet-2")).toBeNull();
    expect(await decryptSecret("skräp", "hemlighet-1")).toBeNull();
    // Samma nyckel ger olika text varje gång, så att det inte syns om två kunder har samma.
    expect(await encryptSecret("sk-ant-hemlig", "hemlighet-1")).not.toBe(stored);
  });

  it("skapar olika koder varje gång och känner igen dem oavsett skrivsätt", async () => {
    const codes = new Set(Array.from({ length: 50 }, generateCode));
    expect(codes.size).toBe(50);
    for (const code of codes) expect(code).toMatch(/^([a-hjkmnp-z2-9]{4}-){4}[a-hjkmnp-z2-9]{4}$/);
    expect(await hashCode("ABCD-efgh")).toBe(await hashCode("abcdefgh"));
    expect(await hashCode("abcd-efgh")).not.toBe(await hashCode("abcd-efgj"));
  });

  it("godkänner bara en inloggning som är signerad med rätt hemlighet och inte har gått ut", async () => {
    const session = { role: "customer" as const, tenant: "sandside", mark: "abc", expires: 2_000 };
    const token = await signSession(session, "hemlighet");
    expect(await readSession(token, "hemlighet", 1_000)).toEqual(session);
    expect(await readSession(token, "hemlighet", 3_000)).toBeNull();
    expect(await readSession(token, "annan", 1_000)).toBeNull();
    // Den som ändrar innehållet (till exempel till ägare) får inte en giltig signatur.
    const forged = btoa(JSON.stringify({ ...session, role: "owner" })).replace(/=+$/, "") + "." + token.split(".")[1];
    expect(await readSession(forged, "hemlighet", 1_000)).toBeNull();
  });
});

describe("kundernas lagring", () => {
  it("håller kunderna åtskilda", async () => {
    const kv = memoryKv();
    const a = scopedKv(kv, "a");
    const b = scopedKv(kv, "b");
    await a.put("knowledge", "A");
    await a.put("fail:x", "fel");
    await b.put("knowledge", "B");
    expect(await a.get("knowledge")).toBe("A");
    expect(await b.get("knowledge")).toBe("B");
    expect(await a.list("fail:")).toEqual(["fail:x"]);
    expect(await b.list("fail:")).toEqual([]);
  });
});

describe("en ny kund utan särskilda inställningar", () => {
  const config = defaultConfig(NEW);

  it("får regler och standardsvar som passar vilket företag som helst", () => {
    const prompt = buildSystemPrompt(config);
    expect(prompt).toContain("Salong Annas webbplats (https://salong.example). Salong Anna är ett företag.");
    expect(prompt).not.toMatch(/sandside/i);
    expect(prompt).not.toContain("Särskilt för");
    expect(replies(config).bookingClaim).toBe("Jag kan inte boka, avboka eller omboka något åt dig. Kontakta företaget på 010-123 45 eller hej@salong.example.");
    expect(config.allowedOrigins).toEqual(["https://salong.example", "https://www.salong.example"]);
  });

  it("hittar sidorna via en sitemap som pekar vidare, och hoppar över skräpsidor", async () => {
    const kv = memoryKv();
    const fetchFn = fakeWeb({
      "https://salong.example/sitemap.xml": "<sitemapindex><sitemap><loc>https://salong.example/post-sitemap.xml</loc></sitemap><sitemap><loc>https://salong.example/page-sitemap.xml</loc></sitemap></sitemapindex>",
      "https://salong.example/page-sitemap.xml":
        "<urlset><url><loc>https://salong.example/</loc></url><url><loc>https://salong.example/priser/</loc></url><url><loc>https://salong.example/kassan/</loc></url><url><loc>https://salong.example/integritetspolicy/</loc></url><url><loc>https://salong.example/cookie-policy-eu/</loc></url><url><loc>https://salong.example/meny.pdf</loc></url><url><loc>https://annan.example/x/</loc></url></urlset>",
      "https://salong.example/post-sitemap.xml": "<urlset><url><loc>https://salong.example/blogg/hej/</loc></url></urlset>",
    });
    await refreshOne("index", { kv, config, fetchFn });
    // Sidorna före blogginläggen. Ingen WordPress-sida för extra information behövs.
    expect(await rotationIds(kv, config)).toEqual(["index", "sida:/", "sida:/priser/", "sida:/blogg/hej/", "sidfot"]);
    expect(fetchFn.calls.slice(0, 2)).toEqual(["https://salong.example/sitemap.xml", "https://salong.example/page-sitemap.xml"]);
  });

  it("läser länkarna på startsidan när det inte finns någon sitemap, och stannar vid taket", async () => {
    const kv = memoryKv();
    const limited = { ...config, limits: { ...config.limits, maxPages: 3 } };
    const home = `<html><body><main><a href="/priser/">Priser</a> <a href="om-oss#team">Om</a> <a href="/priser/?x=1">Igen</a> <a href="https://facebook.com/x">FB</a> <a href="mailto:a@b.se">Mejl</a> <a href="/kontakt/">Kontakt</a></main></body></html>`;
    await refreshOne("index", { kv, config: limited, fetchFn: fakeWeb({ "https://salong.example/": home }) });
    expect(await rotationIds(kv, limited)).toEqual(["index", "sida:/", "sida:/priser/", "sida:/om-oss/", "sidfot"]);
  });

  it("klarar en webbplats utan sidfot, och lägger undan sidor som inte får plats", async () => {
    const kv = memoryKv();
    const small = { ...config, limits: { ...config.limits, maxKnowledgeChars: 150 } };
    const noFooter = (title: string, text: string) => `<html><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
    const fetchFn = fakeWeb({
      "https://salong.example/sitemap.xml": "<urlset><url><loc>https://salong.example/</loc></url><url><loc>https://salong.example/priser/</loc></url></urlset>",
      "https://salong.example/": noFooter("Start", "Välkommen till salongen. ".repeat(5)),
      "https://salong.example/priser/": noFooter("Priser", "Klippning 450 kr. ".repeat(5)),
    });
    for (const id of ["index", "sida:/", "sida:/priser/", "sidfot"]) expect(await refreshOne(id, { kv, config: small, fetchFn })).toMatchObject({ ok: true });
    expect(await kv.list("fail:")).toEqual([]);
    expect(await loadSkipped(kv)).toEqual(["sida:/priser/"]);
    expect((await loadKnowledge(kv))!.doc).not.toContain("450 kr");
  });

  it("låter adminpanelen stänga av chatten, lägga till information och välja bort sidor", async () => {
    const kv = memoryKv();
    const fetchFn = fakeWeb({
      "https://salong.example/sitemap.xml": "<urlset><url><loc>https://salong.example/</loc></url><url><loc>https://salong.example/hemligt/</loc></url></urlset>",
      "https://salong.example/": simplePage("Start", "Vi klipper hår."),
      "https://salong.example/hemligt/": simplePage("Internt", "Bara för personalen."),
    });
    for (const id of ["index", "sida:/", "sida:/hemligt/"]) await refreshOne(id, { kv, config, fetchFn });
    expect((await loadKnowledge(kv))!.doc).toContain("Bara för personalen.");

    await savePanel(kv, { on: false, extra: "Vi har semesterstängt i juli.", skipPaths: ["/hemligt/"] });
    const knowledge = await rebuild({ kv, config });
    expect(knowledge.chatOn).toBe(false);
    expect(knowledge.doc).toContain("<extra_information_fran_foretaget>\nVi har semesterstängt i juli.");
    expect(knowledge.doc).not.toContain("Bara för personalen.");
  });
});

describe("hela inställningsfilen", () => {
  it("fyller i det som saknas och låser kundens id", () => {
    const result = validateFullConfig({ name: "Salong Anna", siteUrl: "https://salong.example/", label: "salongen", limits: { dailyMessages: 50 } }, "salong");
    expect(result).toMatchObject({ id: "salong", label: "salongen", kind: "ett företag", siteUrl: "https://salong.example", limits: { dailyMessages: 50, maxPages: 40 } });
  });

  it("säger ifrån med ett begripligt fel", () => {
    expect(validateFullConfig(null, "x1")).toContain("JSON");
    expect(validateFullConfig({ name: "X", siteUrl: "ftp://x" }, "x1")).toContain("siteUrl");
    expect(validateFullConfig({ name: "X", siteUrl: "https://x.example", extraSources: [{ id: "sida:/a/", title: "A", url: "https://x.example/a", kind: "html" }] }, "x1")).toContain("upptaget");
    expect(validateFullConfig({ name: "X", siteUrl: "https://x.example", widget: { colors: { primary: "blå" } } }, "x1")).toContain("Färger");
  });
});
