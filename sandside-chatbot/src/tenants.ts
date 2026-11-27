/**
 * Kundregistret. Varje kund (ett företag med en egen chatt) har:
 *
 *   kund:<id>        kundens inställningar, inloggningskodens fingeravtryck och den krypterade API-nyckeln
 *   k:<id>:...       kundens inlästa sidor, kunskap och statistik
 *   kunder           listan över alla kunders id
 */
import { CONFIG as SANDSIDE_CONFIG } from "./config";
import { genitive } from "./core/prompt";
import type { CustomerConfig } from "./core/types";
import type { KeyValue } from "./refresh";

export interface StoredApiKey {
  /** Nyckeln, krypterad. */
  enc: string;
  /** De sista fyra tecknen, så att kunden känner igen vilken nyckel som ligger inne. */
  hint: string;
  savedAt: string;
}

export interface Tenant {
  id: string;
  config: CustomerConfig;
  createdAt: string;
  /** Fingeravtryck av kundens inloggningskod. */
  codeHash: string;
  apiKey?: StoredApiKey;
  /** Om serverägarens gemensamma API-nyckel får användas när kunden inte har lagt in en egen. */
  useSharedKey: boolean;
}

const INDEX_KEY = "kunder";
const tenantKey = (id: string) => `kund:${id}`;
/** Register från kodens fingeravtryck till kunden, så att det räcker med koden för att logga in. */
const codeKey = (codeHash: string) => `kod:${codeHash}`;
/** Sätts när alla kunder som fanns innan registret har förts in i det. */
const CODE_INDEX_READY = "kodindex-klart";
const RESERVED_IDS = new Set(["admin", "agare", "api", "demo", "widget", "kund", "kunder"]);

/** Färdiga mallar som går att välja när en kund skapas. */
export const TEMPLATES: Record<string, { title: string; config: CustomerConfig }> = {
  sandside: { title: "Sandside", config: SANDSIDE_CONFIG },
};

export function isValidId(id: unknown): id is string {
  return typeof id === "string" && /^[a-z0-9][a-z0-9-]{1,30}$/.test(id) && !RESERVED_IDS.has(id);
}

/** Kundens egen del av lagringen. Nycklarna får kundens id framför sig. */
export function scopedKv(kv: KeyValue, tenantId: string): KeyValue {
  const prefix = `k:${tenantId}:`;
  return {
    get: (key) => kv.get(prefix + key),
    put: (key, value, options) => kv.put(prefix + key, value, options),
    delete: (key) => kv.delete(prefix + key),
    list: async (inner) => (await kv.list(prefix + inner)).map((key) => key.slice(prefix.length)),
  };
}

export async function listTenantIds(kv: KeyValue): Promise<string[]> {
  try {
    const ids = JSON.parse((await kv.get(INDEX_KEY)) ?? "[]") as unknown;
    return Array.isArray(ids) ? ids.filter(isValidId) : [];
  } catch {
    return [];
  }
}

export async function loadTenant(kv: KeyValue, id: string): Promise<Tenant | null> {
  if (!isValidId(id)) return null;
  const raw = await kv.get(tenantKey(id));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Tenant;
  } catch {
    return null;
  }
}

export async function saveTenant(kv: KeyValue, tenant: Tenant): Promise<void> {
  await kv.put(tenantKey(tenant.id), JSON.stringify(tenant));
  const ids = await listTenantIds(kv);
  if (!ids.includes(tenant.id)) await kv.put(INDEX_KEY, JSON.stringify([...ids, tenant.id]));
  // Läses först, så att registret bara skrivs när koden är ny.
  if ((await kv.get(codeKey(tenant.codeHash))) !== tenant.id) await kv.put(codeKey(tenant.codeHash), tenant.id);
}

/** Tar bort en kod ur registret, till exempel när kunden får en ny kod. */
export async function forgetCode(kv: KeyValue, codeHash: string): Promise<void> {
  await kv.delete(codeKey(codeHash));
}

/**
 * Hittar kunden som koden hör till. Kunder som skapades innan registret fanns hittas genom
 * att alla kunder gås igenom en enda gång. Då förs de samtidigt in i registret.
 */
export async function findTenantByCode(kv: KeyValue, codeHash: string): Promise<Tenant | null> {
  const id = await kv.get(codeKey(codeHash));
  if (id) {
    const tenant = await loadTenant(kv, id);
    if (tenant && tenant.codeHash === codeHash) return tenant;
  }
  if (await kv.get(CODE_INDEX_READY)) return null;

  let found: Tenant | null = null;
  for (const tenantId of await listTenantIds(kv)) {
    const tenant = await loadTenant(kv, tenantId);
    if (!tenant) continue;
    if ((await kv.get(codeKey(tenant.codeHash))) !== tenant.id) await kv.put(codeKey(tenant.codeHash), tenant.id);
    if (tenant.codeHash === codeHash) found = tenant;
  }
  await kv.put(CODE_INDEX_READY, new Date().toISOString());
  return found;
}

export async function deleteTenant(kv: KeyValue, id: string): Promise<void> {
  const tenant = await loadTenant(kv, id);
  const ids = await listTenantIds(kv);
  await kv.put(INDEX_KEY, JSON.stringify(ids.filter((x) => x !== id)));
  if (tenant) await forgetCode(kv, tenant.codeHash);
  await kv.delete(tenantKey(id));
  for (const key of await kv.list(`k:${id}:`)) await kv.delete(key);
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Ser till att det som går att räkna ut av webbadressen stämmer:
 * vilka webbplatser som får visa chatten och vilka chatten får länka till.
 */
export function finalizeConfig(config: CustomerConfig): CustomerConfig {
  const site = new URL(config.siteUrl);
  const bare = site.host.replace(/^www\./, "");
  const origins = new Set([...config.allowedOrigins, `${site.protocol}//${bare}`, `${site.protocol}//www.${bare}`]);
  const hosts = new Set(config.allowedLinkHosts);
  for (const url of [config.siteUrl, config.bookingUrl, config.contactUrl, config.privacyUrl]) {
    const host = url ? hostOf(url) : null;
    if (host) hosts.add(host);
  }
  return { ...config, siteUrl: config.siteUrl.replace(/\/+$/, ""), allowedOrigins: [...origins], allowedLinkHosts: [...hosts] };
}

export interface NewCustomerInput {
  id: string;
  name: string;
  siteUrl: string;
  phone: string;
  email: string;
}

/** Inställningar för en ny kund där bara namn, webbadress och kontaktuppgifter är kända. */
export function defaultConfig(input: NewCustomerInput): CustomerConfig {
  const site = input.siteUrl.replace(/\/+$/, "");
  return finalizeConfig({
    id: input.id,
    name: input.name,
    city: "",
    kind: "ett företag",
    label: "företaget",
    topics: "tjänster, priser, öppettider och villkor",
    extraRules: "",
    siteUrl: site,
    phone: input.phone,
    email: input.email,
    bookingUrl: "",
    contactUrl: "",
    privacyUrl: "",
    allowedOrigins: [],
    allowedLinkHosts: [],
    sitemapUrl: "",
    excludePaths: [],
    pageExtract: { region: "page", skipTags: ["form"], skipClassOrId: ["cookie", "cmplz"] },
    extraSources: [
      {
        id: "sidfot",
        title: "Kontaktuppgifter och öppettider (webbplatsens sidfot)",
        url: `${site}/`,
        kind: "html",
        extract: { region: "footer", dropLines: ["^©"] },
        optional: true,
      },
    ],
    chatInfoUrl: "",
    staticNotes: "",
    widget: {
      greeting: `Hej! Jag är ${genitive(input.name)} AI-assistent. Vad kan jag hjälpa dig med?`,
      suggestions: ["Vilka öppettider har ni?", "Vad kostar det?", "Hur kontaktar jag er?"],
      disclaimer: "Svaren kommer från en AI och kan innehålla fel. Skriv inga personuppgifter.",
      colors: { primary: "#1F2937", primaryText: "#FFFFFF", accent: "#2563EB", accentText: "#FFFFFF" },
    },
    limits: { dailyMessages: 300, visitorDailyMessages: DEFAULT_VISITOR_DAILY, maxMessageChars: 600, maxHistory: 16, minSources: 1, maxPages: 40, maxKnowledgeChars: 90_000 },
  });
}

/** Kontrollerar uppgifterna för en ny kund. Returnerar ett felmeddelande om något är fel. */
export function validateNewCustomer(input: unknown): NewCustomerInput | string {
  const { id, name, siteUrl, phone, email } = (input ?? {}) as Record<string, unknown>;
  if (!isValidId(id)) return "Kund-id ska vara 2–31 tecken: små bokstäver (a–z), siffror och bindestreck.";
  if (typeof name !== "string" || !name.trim() || name.length > 80) return "Skriv företagets namn.";
  const site = httpUrl(siteUrl);
  if (!site) return "Skriv hemsidans adress, till exempel https://exempel.se";
  if (typeof phone !== "string" || phone.length > 40) return "Telefonnumret är för långt.";
  if (typeof email !== "string" || email.length > 120) return "E-postadressen är för lång.";
  return { id, name: name.trim(), siteUrl: new URL(site).origin, phone: phone.trim(), email: email.trim() };
}

/** Det kunden själv får ändra i adminpanelen. */
/** Gräns per besökare och dag när kunden inte har valt någon. */
export const DEFAULT_VISITOR_DAILY = 20;
/** Den högsta gräns som går att välja. */
const MAX_VISITOR_DAILY = 1000;

const validVisitorLimit = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_VISITOR_DAILY;

/** Hur många frågor en besökare får ställa per dag. 0 betyder ingen gräns. */
export function visitorDailyLimit(config: CustomerConfig): number {
  const value = config.limits.visitorDailyMessages;
  return validVisitorLimit(value) ? value : DEFAULT_VISITOR_DAILY;
}

export interface EditableSettings {
  name: string;
  city: string;
  phone: string;
  email: string;
  bookingUrl: string;
  contactUrl: string;
  privacyUrl: string;
  greeting: string;
  suggestions: string[];
  disclaimer: string;
  colors: CustomerConfig["widget"]["colors"];
  visitorDailyMessages: number;
}

export function editableSettings(config: CustomerConfig): EditableSettings {
  return {
    name: config.name,
    city: config.city,
    phone: config.phone,
    email: config.email,
    bookingUrl: config.bookingUrl,
    contactUrl: config.contactUrl,
    privacyUrl: config.privacyUrl,
    greeting: config.widget.greeting,
    suggestions: config.widget.suggestions,
    disclaimer: config.widget.disclaimer,
    colors: config.widget.colors,
    visitorDailyMessages: visitorDailyLimit(config),
  };
}

const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Lägger kundens ändringar ovanpå inställningarna. Returnerar ett felmeddelande om något är fel. */
export function applySettings(config: CustomerConfig, input: unknown): CustomerConfig | string {
  const data = (input ?? {}) as Record<string, unknown>;
  const next: CustomerConfig = { ...config, widget: { ...config.widget, colors: { ...config.widget.colors } }, limits: { ...config.limits } };

  const text = (key: "name" | "city" | "phone" | "email", max: number, required: boolean): string | null => {
    if (data[key] === undefined) return null;
    const value = data[key];
    if (typeof value !== "string" || value.length > max) return `Fältet är för långt (högst ${max} tecken).`;
    if (required && !value.trim()) return "Namnet får inte vara tomt.";
    next[key] = value.trim();
    return null;
  };
  const error = text("name", 80, true) ?? text("city", 60, false) ?? text("phone", 40, false) ?? text("email", 120, false);
  if (error) return error;

  for (const key of ["bookingUrl", "contactUrl", "privacyUrl"] as const) {
    if (data[key] === undefined) continue;
    if (data[key] === "") {
      next[key] = "";
      continue;
    }
    const url = httpUrl(data[key]);
    if (!url || url.length > 300) return "Länkar ska börja med https:// och vara hela adresser.";
    next[key] = url;
  }

  if (data.greeting !== undefined) {
    if (typeof data.greeting !== "string" || !data.greeting.trim() || data.greeting.length > 300) return "Hälsningen ska vara 1–300 tecken.";
    next.widget.greeting = data.greeting.trim();
  }
  if (data.disclaimer !== undefined) {
    if (typeof data.disclaimer !== "string" || data.disclaimer.length > 200) return "Texten under skrivfältet får vara högst 200 tecken.";
    next.widget.disclaimer = data.disclaimer.trim();
  }
  if (data.suggestions !== undefined) {
    if (!Array.isArray(data.suggestions) || data.suggestions.some((s) => typeof s !== "string" || s.length > 80)) return "Förslagen ska vara korta texter (högst 80 tecken).";
    next.widget.suggestions = (data.suggestions as string[]).map((s) => s.trim()).filter(Boolean).slice(0, 4);
  }
  if (data.colors !== undefined) {
    const colors = (data.colors ?? {}) as Record<string, unknown>;
    for (const key of ["primary", "primaryText", "accent", "accentText"] as const) {
      if (colors[key] === undefined) continue;
      if (typeof colors[key] !== "string" || !COLOR.test(colors[key] as string)) return "Färger skrivs som #RRGGBB, till exempel #242C3F.";
      next.widget.colors[key] = colors[key] as string;
    }
  }
  if (data.visitorDailyMessages !== undefined) {
    if (!validVisitorLimit(data.visitorDailyMessages)) return `Frågor per besökare och dag ska vara ett heltal från 0 till ${MAX_VISITOR_DAILY}. 0 betyder ingen gräns.`;
    next.limits.visitorDailyMessages = data.visitorDailyMessages;
  }
  return finalizeConfig(next);
}

/**
 * Kontrollerar hela inställningsfilen, som bara serverägaren får ändra.
 * Fält som saknas fylls i från standardinställningarna.
 */
export function validateFullConfig(input: unknown, id: string): CustomerConfig | string {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return "Inställningarna ska vara ett JSON-objekt.";
  const data = input as Partial<CustomerConfig>;
  const site = httpUrl(data.siteUrl);
  if (!site) return "siteUrl saknas eller är ingen webbadress.";
  if (typeof data.name !== "string" || !data.name.trim()) return "name saknas.";

  const base = defaultConfig({ id, name: data.name, siteUrl: site, phone: "", email: "" });
  const merged: CustomerConfig = {
    ...base,
    ...data,
    id,
    siteUrl: site,
    widget: { ...base.widget, ...data.widget, colors: { ...base.widget.colors, ...data.widget?.colors } },
    limits: { ...base.limits, ...data.limits },
    pageExtract: data.pageExtract ?? base.pageExtract,
    extraSources: data.extraSources ?? base.extraSources,
  };

  const strings: (keyof CustomerConfig)[] = ["city", "kind", "label", "topics", "extraRules", "phone", "email", "bookingUrl", "contactUrl", "privacyUrl", "sitemapUrl", "chatInfoUrl", "staticNotes"];
  for (const key of strings) if (typeof merged[key] !== "string") return `${key} ska vara text.`;
  for (const key of ["allowedOrigins", "allowedLinkHosts", "excludePaths"] as const) {
    if (!Array.isArray(merged[key]) || merged[key].some((v) => typeof v !== "string")) return `${key} ska vara en lista med text.`;
  }
  if (!Array.isArray(merged.extraSources)) return "extraSources ska vara en lista.";
  const ids = new Set<string>();
  for (const source of merged.extraSources) {
    if (!source || typeof source.id !== "string" || typeof source.title !== "string" || !httpUrl(source.url)) return "Varje källa i extraSources behöver id, title och url.";
    if (source.kind !== "html") return `Källan ${source.id} ska ha kind "html".`;
    if (ids.has(source.id) || source.id === "index" || source.id === "chattinfo" || source.id.startsWith("sida:")) return `Källans id ${source.id} är upptaget.`;
    ids.add(source.id);
  }
  for (const [key, value] of Object.entries(merged.limits)) {
    if (key === "visitorDailyMessages") {
      if (!validVisitorLimit(value)) return `limits.visitorDailyMessages ska vara ett heltal från 0 till ${MAX_VISITOR_DAILY}.`;
      continue;
    }
    if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return `limits.${key} ska vara ett tal större än noll.`;
  }
  if (merged.limits.maxPages > 200) return "limits.maxPages får vara högst 200.";
  if (merged.limits.maxKnowledgeChars > 400_000) return "limits.maxKnowledgeChars får vara högst 400000.";
  for (const value of Object.values(merged.widget.colors)) if (!COLOR.test(value)) return "Färger skrivs som #RRGGBB.";
  if (!Array.isArray(merged.widget.suggestions)) return "widget.suggestions ska vara en lista.";
  return finalizeConfig(merged);
}
