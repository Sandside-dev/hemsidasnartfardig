import { describe, expect, it } from "vitest";
import { listFailures, loadKnowledge, loadSource, pickByTime, refreshOne, rotationIds } from "../src/refresh";
import { COURSES_PAGE, fakeWeb, memoryKv, PRICE_PAGE, simplePage, TEST_CONFIG } from "./helpers";

const SITEMAP = `<urlset>
<url><loc>https://skolan.example/</loc></url>
<url><loc>https://skolan.example/priser/</loc></url>
<url><loc>https://skolan.example/om/</loc></url>
<url><loc>https://skolan.example/integritet/</loc></url>
<url><loc>https://annan-sajt.example/sida/</loc></url>
</urlset>`;

function web(overrides: Record<string, string | number> = {}) {
  return fakeWeb({
    "https://skolan.example/page-sitemap.xml": SITEMAP,
    "https://skolan.example/": simplePage("Välkommen", "Vi finns i Teststad."),
    "https://skolan.example/priser/": PRICE_PAGE,
    "https://skolan.example/om/": simplePage("Om oss", "Vi är två lärare."),
    "https://boka.example/skolan/kurser": COURSES_PAGE,
    [TEST_CONFIG.chatInfoUrl]: "[]",
    ...overrides,
  });
}

async function refreshAll(deps: Parameters<typeof refreshOne>[1]) {
  await refreshOne("index", deps);
  for (const id of await rotationIds(deps.kv, deps.config)) await refreshOne(id, deps);
}

describe("inläsning av webbplatsen", () => {
  it("läser sidorna i sitemapen, utom undantagna sidor och andra webbplatser", async () => {
    const kv = memoryKv();
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn: web() });

    expect(await rotationIds(kv, TEST_CONFIG)).toEqual(["index", "chattinfo", "sida:/", "sida:/priser/", "sida:/om/", "kurser"]);
    const knowledge = (await loadKnowledge(kv))!;
    expect(knowledge.sourceCount).toBe(4);
    expect(knowledge.chatOn).toBe(true);
    expect(knowledge.doc).toContain('titel="Priser" adress="https://skolan.example/priser/"');
    expect(knowledge.doc).toContain("## Pris: 13 500 kr");
    expect(knowledge.doc).toContain("1 ledig plats kvar");
    expect(knowledge.doc).not.toContain("integritet");
    // Avsnittet som står på alla tre sidorna finns bara en gång.
    expect(knowledge.doc.split("## Kommande kurser")).toHaveLength(2);
  });

  it("skriver ingenting när sidorna är oförändrade", async () => {
    const kv = memoryKv();
    const deps = { kv, config: TEST_CONFIG, fetchFn: web() };
    await refreshAll(deps);
    kv.writes.length = 0;
    await refreshAll(deps);
    expect(kv.writes).toEqual([]);
  });

  it("uppdaterar kunskapen när en sida ändras", async () => {
    const kv = memoryKv();
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn: web() });
    const changed = web({ "https://skolan.example/om/": simplePage("Om oss", "Vi är tre lärare.") });
    const result = await refreshOne("sida:/om/", { kv, config: TEST_CONFIG, fetchFn: changed });
    expect(result).toMatchObject({ ok: true, changed: true });
    const doc = (await loadKnowledge(kv))!.doc;
    expect(doc).toContain("Vi är tre lärare.");
    expect(doc).not.toContain("Vi är två lärare.");
  });

  it("behåller det gamla innehållet och noterar felet när en sida inte går att hämta", async () => {
    const kv = memoryKv();
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn: web() });
    const broken = web({ "https://skolan.example/priser/": 503 });
    const result = await refreshOne("sida:/priser/", { kv, config: TEST_CONFIG, fetchFn: broken });
    expect(result).toMatchObject({ ok: false, message: "HTTP 503" });
    expect((await loadSource(kv, "sida:/priser/"))!.text).toContain("13 500 kr");
    expect(Object.keys(await listFailures(kv))).toEqual(["sida:/priser/"]);

    // När sidan fungerar igen försvinner felet.
    await refreshOne("sida:/priser/", { kv, config: TEST_CONFIG, fetchFn: web() });
    expect(await listFailures(kv)).toEqual({});
  });

  it("försöker igen när lagringen säger att det skrivs för tätt", async () => {
    const kv = memoryKv();
    const realPut = kv.put;
    let refused = 0;
    kv.put = async (key, value) => {
      if (key === "knowledge" && refused < 1) {
        refused++;
        throw new Error("KV PUT failed: 429 Too Many Requests");
      }
      return realPut(key, value);
    };
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn: web() });
    expect(refused).toBe(1);
    expect((await loadKnowledge(kv))!.sourceCount).toBe(4);
    expect(await listFailures(kv)).toEqual({});
  });

  it("bygger om kunskapen när en källa som tidigare gav fel fungerar igen", async () => {
    const kv = memoryKv();
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn: web() });
    // Som om källan sparades men kunskapen inte hann byggas om.
    kv.data.set("fail:sida:/om/", "2026-11-16T00:00:00.000Z KV PUT failed: 429");
    const knowledge = JSON.parse(kv.data.get("knowledge")!);
    knowledge.doc = "gammal";
    kv.data.set("knowledge", JSON.stringify(knowledge));

    const result = await refreshOne("sida:/om/", { kv, config: TEST_CONFIG, fetchFn: web() });
    expect(result).toMatchObject({ ok: true, changed: false });
    expect((await loadKnowledge(kv))!.doc).toContain("Vi är två lärare.");
    expect(await listFailures(kv)).toEqual({});
  });

  it("behåller sidlistan om sitemapen är tom eller trasig", async () => {
    const kv = memoryKv();
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn: web() });
    const result = await refreshOne("index", { kv, config: TEST_CONFIG, fetchFn: web({ "https://skolan.example/page-sitemap.xml": "<urlset></urlset>" }) });
    expect(result.ok).toBe(false);
    expect(await rotationIds(kv, TEST_CONFIG)).toContain("sida:/priser/");
  });

  it("tar bort en sida som har försvunnit ur sitemapen", async () => {
    const kv = memoryKv();
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn: web() });
    const smaller = SITEMAP.replace("<url><loc>https://skolan.example/om/</loc></url>", "");
    await refreshOne("index", { kv, config: TEST_CONFIG, fetchFn: web({ "https://skolan.example/page-sitemap.xml": smaller }) });
    expect(await loadSource(kv, "sida:/om/")).toBeNull();
    expect((await loadKnowledge(kv))!.doc).not.toContain("Vi är två lärare.");
  });
});

describe("Chattinfo-sidan i WordPress", () => {
  const chatInfo = (html: string) => JSON.stringify([{ content: { rendered: html } }]);

  it("stänger av chatten och lägger till extra information", async () => {
    const kv = memoryKv();
    const fetchFn = web({ [TEST_CONFIG.chatInfoUrl]: chatInfo("<p>Chatten: AV</p><p>Vi har stängt vecka 29.</p>") });
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn });
    const knowledge = (await loadKnowledge(kv))!;
    expect(knowledge.chatOn).toBe(false);
    expect(knowledge.doc).toContain("<extra_information_fran_foretaget>\nVi har stängt vecka 29.");
  });

  it("slår på chatten igen när raden ändras", async () => {
    const kv = memoryKv();
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn: web({ [TEST_CONFIG.chatInfoUrl]: chatInfo("<p>Chatten: AV</p>") }) });
    await refreshOne("chattinfo", { kv, config: TEST_CONFIG, fetchFn: web({ [TEST_CONFIG.chatInfoUrl]: chatInfo("<p>Chatten: PÅ</p>") }) });
    const knowledge = (await loadKnowledge(kv))!;
    expect(knowledge.chatOn).toBe(true);
    expect(knowledge.doc).not.toContain("Chatten:");
  });

  it("låter företaget undanta en sida med Läs inte", async () => {
    const kv = memoryKv();
    const fetchFn = web({ [TEST_CONFIG.chatInfoUrl]: chatInfo("<p>Chatten: PÅ</p><p>Läs inte: /om/</p>") });
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn });
    expect((await loadKnowledge(kv))!.doc).not.toContain("Vi är två lärare.");
  });

  it("behåller läget om WordPress inte svarar", async () => {
    const kv = memoryKv();
    await refreshAll({ kv, config: TEST_CONFIG, fetchFn: web({ [TEST_CONFIG.chatInfoUrl]: chatInfo("<p>Chatten: AV</p>") }) });
    await refreshOne("chattinfo", { kv, config: TEST_CONFIG, fetchFn: web({ [TEST_CONFIG.chatInfoUrl]: 500 }) });
    expect((await loadKnowledge(kv))!.chatOn).toBe(false);
  });
});

describe("turordning", () => {
  it("går igenom alla källor i tur och ordning", () => {
    const ids = ["a", "b", "c"];
    const start = new Date("2026-11-11T10:00:00Z").getTime();
    const picked = [0, 3, 6, 9].map((minutes) => pickByTime(ids, new Date(start + minutes * 60_000), 3));
    expect(new Set(picked.slice(0, 3)).size).toBe(3);
    expect(picked[3]).toBe(picked[0]);
  });
});
