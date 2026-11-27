/**
 * Läser webbplatsen precis som chattservern gör och visar vad chatten får veta.
 * Inget publiceras och ingen AI anropas.
 *
 *   npm run kolla-sajt                 visar en sammanfattning
 *   npm run kolla-sajt -- kunskap.txt  sparar dessutom hela kunskapstexten i en fil
 */
import { writeFileSync } from "node:fs";
import { CONFIG } from "../src/config";
import { listFailures, loadKnowledge, loadSource, listSources, refreshOne, rotationIds, type KeyValue } from "../src/refresh";

const data = new Map<string, string>();
const kv: KeyValue = {
  get: async (key) => data.get(key) ?? null,
  put: async (key, value) => void data.set(key, value),
  delete: async (key) => void data.delete(key),
  list: async (prefix) => [...data.keys()].filter((k) => k.startsWith(prefix)),
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const fetchFn = async (url: string) => {
  await wait(700); // var snäll mot webbplatsen
  return fetch(url, { headers: { "User-Agent": `Mozilla/5.0 (compatible; ${CONFIG.id}-chatt/1.0; +${CONFIG.siteUrl})` } });
};

const deps = { kv, config: CONFIG, fetchFn };
await refreshOne("index", deps);
for (const id of (await rotationIds(kv, CONFIG)).filter((id) => id !== "index")) {
  const result = await refreshOne(id, deps);
  console.log(`${result.ok ? "ok " : "FEL"} ${id}${result.message ? "  (" + result.message + ")" : ""}`);
}

const knowledge = await loadKnowledge(kv);
if (!knowledge) throw new Error("Ingen kunskap kunde byggas.");

console.log("\nKällor:");
for (const def of await listSources(kv, CONFIG)) {
  const source = await loadSource(kv, def.id);
  console.log(`  ${String(source?.text.length ?? 0).padStart(6)} tecken  ${source?.title ?? def.title}`);
}
const failures = await listFailures(kv);
if (Object.keys(failures).length) console.log("\nFel:", failures);

console.log(`\nChatten är ${knowledge.chatOn ? "PÅ" : "AV"}.`);
console.log(`Kunskapen är ${knowledge.doc.length} tecken (ungefär ${Math.round(knowledge.doc.length / 3)} tokens).`);
console.log(`Fakta som svaren kontrolleras mot: ${knowledge.facts.numbers.length} tal, ${knowledge.facts.dates.length} datum, ${knowledge.facts.urls.length} länkar.`);

const out = process.argv[2];
if (out) {
  writeFileSync(out, knowledge.doc + "\n");
  console.log(`Sparade kunskapstexten i ${out}`);
}
