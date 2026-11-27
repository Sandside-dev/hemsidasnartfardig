/**
 * Ber chattservern läsa om alla sidor direkt, i stället för att vänta på den schemalagda uppdateringen.
 *
 *   npm run uppdatera                                     kunden sandside på den lokala servern (http://localhost:8787)
 *   npm run uppdatera -- https://chatt.sandside.workers.dev         kunden sandside på den publicerade servern
 *   npm run uppdatera -- https://chatt.sandside.workers.dev salong  en annan kund
 *
 * Lösenordet läses från miljövariabeln ADMIN_TOKEN eller från filen .dev.vars.
 */
import { existsSync, readFileSync } from "node:fs";

const base = (process.argv[2] ?? "http://localhost:8787").replace(/\/+$/, "");
const kund = process.argv[3] ?? "sandside";

function tokenFromDevVars() {
  if (!existsSync(".dev.vars")) return undefined;
  const line = readFileSync(".dev.vars", "utf8").split("\n").find((l) => l.startsWith("ADMIN_TOKEN="));
  return line?.slice("ADMIN_TOKEN=".length).trim() || undefined;
}

const token = process.env.ADMIN_TOKEN ?? tokenFromDevVars();
if (!token) {
  console.error("ADMIN_TOKEN saknas. Lägg in det i .dev.vars eller som miljövariabel.");
  process.exit(1);
}
const headers = { Authorization: `Bearer ${token}` };

async function call(method, path) {
  const response = await fetch(base + path + (path.includes("?") ? "&" : "?") + "kund=" + encodeURIComponent(kund), { method, headers });
  if (response.status === 404) throw new Error(`Kunden "${kund}" finns inte på servern. Skapa den först i adminpanelen: ${base}/admin`);
  if (!response.ok) throw new Error(`${method} ${path} gav HTTP ${response.status}: ${await response.text()}`);
  return response.json();
}

// En källa i taget, så att varje anrop blir litet. Sidlistan först.
const first = await call("POST", "/api/admin/refresh?source=index");
const ids = first.rotation.filter((id) => id !== "index");
for (const id of ids) {
  const { results } = await call("POST", `/api/admin/refresh?source=${encodeURIComponent(id)}`);
  const r = results[0];
  console.log(`${r.ok ? (r.changed ? "ändrad " : "samma  ") : "FEL    "} ${id}${r.message ? "  (" + r.message + ")" : ""}`);
}

const after = await call("GET", "/api/admin/status");
console.log(`\nChatten är ${after.chatOn ? "PÅ" : "AV"} och ${after.ready ? "redo" : "INTE redo"}.`);
console.log(`Kunskapen: ${after.knowledge?.characters ?? 0} tecken från ${after.knowledge?.sourceCount ?? 0} källor.`);
console.log(`API-nyckel på servern: ${after.hasApiKey ? "finns" : "SAKNAS"}. Modell: ${after.model}.`);
if (Object.keys(after.failures).length) console.log("Fel:", after.failures);
