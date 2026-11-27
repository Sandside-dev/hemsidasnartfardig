/**
 * Hämtar webbplatsens sidor, gör om dem till text och sparar dem.
 * En källa i taget uppdateras, så att varje körning blir liten och snabb.
 */
import { htmlToText, sitemapUrls } from "./core/extract";
import { answersText, buildKnowledge, normalizePath, parseChatInfo, titleFromText, type ChatInfo, type Knowledge, type SavedAnswer } from "./core/knowledge";
import type { TestState } from "./core/questiontest";
import type { CustomerConfig, SourceDef, SourceText } from "./core/types";

/** Enkel nyckel–värde-lagring. I drift är det Cloudflare KV, i tester en vanlig Map. */
export interface KeyValue {
  get(key: string): Promise<string | null>;
  /** `expirationTtl` raderar posten av sig själv efter så många sekunder. */
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export interface FetchResult {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}
export type FetchFn = (url: string) => Promise<FetchResult>;

export interface RefreshDeps {
  kv: KeyValue;
  config: CustomerConfig;
  fetchFn: FetchFn;
  now?: Date;
}

const KEYS = {
  pages: "pages",
  chatInfo: "chatinfo",
  panel: "panel",
  skipped: "skipped",
  knowledge: "knowledge",
  answers: "svar",
  test: "fragetest",
  source: (id: string) => `src:${id}`,
  failure: (id: string) => `fail:${id}`,
};

export const INDEX_ID = "index";
export const CHAT_INFO_ID = "chattinfo";

function pageId(url: string): string {
  return `sida:${normalizePath(url)}`;
}

async function getJson<T>(kv: KeyValue, key: string): Promise<T | null> {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function getPageUrls(kv: KeyValue): Promise<string[]> {
  return (await getJson<string[]>(kv, KEYS.pages)) ?? [];
}

/** Alla källor: sidorna från sitemapen följt av de fasta källorna. */
export async function listSources(kv: KeyValue, config: CustomerConfig): Promise<SourceDef[]> {
  const pages = await getPageUrls(kv);
  const pageSources: SourceDef[] = pages.map((url) => ({
    id: pageId(url),
    title: normalizePath(url),
    url,
    kind: "html",
    extract: config.pageExtract,
    dedupe: true,
  }));
  return [...pageSources, ...config.extraSources];
}

/** Ordningen som källorna uppdateras i. */
export async function rotationIds(kv: KeyValue, config: CustomerConfig): Promise<string[]> {
  const sources = await listSources(kv, config);
  return [INDEX_ID, ...(config.chatInfoUrl ? [CHAT_INFO_ID] : []), ...sources.map((s) => s.id)];
}

/** Det kunden själv har ställt in i adminpanelen: av/på, extra information och sidor som inte ska läsas. */
export async function loadPanel(kv: KeyValue): Promise<ChatInfo> {
  const saved = await getJson<Partial<ChatInfo>>(kv, KEYS.panel);
  return {
    on: saved?.on !== false,
    extra: typeof saved?.extra === "string" ? saved.extra : "",
    skipPaths: Array.isArray(saved?.skipPaths) ? saved.skipPaths.filter((p): p is string => typeof p === "string") : [],
  };
}

export async function savePanel(kv: KeyValue, panel: ChatInfo): Promise<void> {
  await kv.put(KEYS.panel, JSON.stringify(panel));
}

/** Svar som kunden har skrivit i frågetestets formulär. */
export async function loadAnswers(kv: KeyValue): Promise<SavedAnswer[]> {
  const saved = await getJson<unknown>(kv, KEYS.answers);
  if (!Array.isArray(saved)) return [];
  return saved.filter(
    (a): a is SavedAnswer => typeof a === "object" && a !== null && typeof a.id === "string" && typeof a.question === "string" && typeof a.answer === "string",
  );
}

export async function saveAnswers(kv: KeyValue, answers: SavedAnswer[]): Promise<void> {
  await putWithRetry(kv, KEYS.answers, JSON.stringify(answers));
}

/** Senaste frågetestet, eller null om inget test har körts. */
export async function loadTest(kv: KeyValue): Promise<TestState | null> {
  return getJson<TestState>(kv, KEYS.test);
}

export async function saveTest(kv: KeyValue, test: TestState): Promise<void> {
  await putWithRetry(kv, KEYS.test, JSON.stringify(test));
}

/** Källor som inte fick plats i kunskapen vid senaste bygget. */
export async function loadSkipped(kv: KeyValue): Promise<string[]> {
  return (await getJson<string[]>(kv, KEYS.skipped)) ?? [];
}

export async function loadKnowledge(kv: KeyValue): Promise<Knowledge | null> {
  return getJson<Knowledge>(kv, KEYS.knowledge);
}

export async function loadSource(kv: KeyValue, id: string): Promise<SourceText | null> {
  return getJson<SourceText>(kv, KEYS.source(id));
}

export async function listFailures(kv: KeyValue): Promise<Record<string, string>> {
  const keys = await kv.list("fail:");
  const result: Record<string, string> = {};
  for (const key of keys) {
    // Listan kan släpa efter en stund. Ett fel som redan är borttaget räknas inte.
    const value = await kv.get(key);
    if (value) result[key.slice("fail:".length)] = value;
  }
  return result;
}

/** Bygger om kunskapen av det som finns sparat. */
export async function rebuild(deps: Pick<RefreshDeps, "kv" | "config" | "now">): Promise<Knowledge> {
  const { kv, config } = deps;
  const now = deps.now ?? new Date();
  // Adminpanelen och den valfria WordPress-sidan räknas ihop: chatten är på bara om båda säger på.
  const fromSite = parseChatInfo((await kv.get(KEYS.chatInfo)) ?? "");
  const panel = await loadPanel(kv);
  const answers = answersText(await loadAnswers(kv));
  const chatInfo: ChatInfo = {
    on: fromSite.on && panel.on,
    extra: [panel.extra.trim(), answers, fromSite.extra.trim()].filter(Boolean).join("\n\n"),
    skipPaths: [...panel.skipPaths.map(normalizePath), ...fromSite.skipPaths],
  };
  const skip = new Set(chatInfo.skipPaths);

  const defs = (await listSources(kv, config)).filter((d) => !(d.dedupe && skip.has(normalizePath(d.url))));
  const loaded = await Promise.all(defs.map((d) => loadSource(kv, d.id)));

  // Kunskapen följer med i varje fråga till AI:n. Därför finns ett tak för hur stor den får bli.
  const sources: SourceText[] = [];
  const skipped: string[] = [];
  let size = 0;
  for (const source of loaded) {
    if (!source) continue;
    if (size + source.text.length > config.limits.maxKnowledgeChars && sources.length > 0) {
      skipped.push(source.id);
      continue;
    }
    size += source.text.length;
    sources.push(source);
  }
  const previousSkipped = (await kv.get(KEYS.skipped)) ?? "[]";
  if (previousSkipped !== JSON.stringify(skipped)) await kv.put(KEYS.skipped, JSON.stringify(skipped));

  const knowledge = buildKnowledge({
    sources,
    dedupeIds: new Set(defs.filter((d) => d.dedupe).map((d) => d.id)),
    chatInfo,
    staticNotes: config.staticNotes,
    now,
  });
  await putWithRetry(kv, KEYS.knowledge, JSON.stringify(knowledge));
  return knowledge;
}

export interface RefreshResult {
  id: string;
  ok: boolean;
  changed: boolean;
  message?: string;
}

/** Sparar resultatet och svarar om källan hade ett sparat fel sedan tidigare. */
async function markResult(kv: KeyValue, id: string, error: string | null, now: Date): Promise<boolean> {
  const key = KEYS.failure(id);
  const existing = await kv.get(key);
  if (error) {
    if (!existing) await kv.put(key, `${now.toISOString()} ${error}`);
  } else if (existing) {
    await kv.delete(key);
  }
  return Boolean(existing);
}

/**
 * Lagringen tillåter bara en skrivning per sekund till samma nyckel och svarar annars 429.
 * Kunskapen skrivs om efter varje ändrad källa, så den skrivningen försöks igen efter en paus.
 */
async function putWithRetry(kv: KeyValue, key: string, value: string, pauseMs = 1200): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await kv.put(key, value);
      return;
    } catch (error) {
      if (attempt >= 2 || !/429/.test(String(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
}

async function fetchText(fetchFn: FetchFn, url: string): Promise<string> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

/** Sidor som nästan aldrig innehåller fakta som besökare frågar chatten om: kassa, inloggning, juridiska texter och filer. */
const JUNK_PATH = /\/(wp-admin|wp-login|wp-json|wp-content|feed|cart|varukorg|checkout|kassa|kassan|my-account|mitt-konto|login|logga-in|sok|search|tag|author|category|kategori|integritetspolicy|personuppgiftspolicy|privacy-policy|cookie-?policy[^/]*|cookies)(\/|$)|\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|mp4|ics|xml|css|js)$/i;

/** Undersitemappar med blogginlägg, produkter och liknande läses sist, eftersom de kan vara mycket stora. */
function sitemapRank(url: string): number {
  if (/page|sida|sidor/i.test(url)) return 0;
  if (/post|inlagg|product|produkt|categor|tag|author|attachment|media|image|video|news|nyhet/i.test(url)) return 2;
  return 1;
}

/** Hittar webbplatsens sidor: från sitemapen om den finns, annars från länkarna på startsidan. */
async function discoverPages(deps: RefreshDeps): Promise<string[]> {
  const { config, fetchFn } = deps;
  const site = config.siteUrl.replace(/\/+$/, "");
  const max = config.limits.maxPages;
  const candidates = config.sitemapUrl ? [config.sitemapUrl] : [`${site}/sitemap.xml`, `${site}/sitemap_index.xml`, `${site}/wp-sitemap.xml`];

  for (const candidate of candidates) {
    let xml: string;
    try {
      xml = await fetchText(fetchFn, candidate);
    } catch (error) {
      // En sitemap som kunden själv har pekat ut ska finnas. De gissade adresserna får saknas.
      if (config.sitemapUrl) throw error;
      continue;
    }
    if (!/<sitemapindex[\s>]/i.test(xml)) return sitemapUrls(xml);

    // En sitemap som pekar vidare på flera andra. Läs högst fyra av dem.
    const children = sitemapUrls(xml).sort((a, b) => sitemapRank(a) - sitemapRank(b)).slice(0, 4);
    const urls: string[] = [];
    for (const child of children) {
      if (urls.length >= max) break;
      try {
        urls.push(...sitemapUrls(await fetchText(fetchFn, child)));
      } catch {
        /* en trasig undersitemap hoppas över */
      }
    }
    return urls;
  }

  // Ingen sitemap: startsidan och sidorna som den länkar till.
  const html = await fetchText(fetchFn, `${site}/`);
  const links = [...html.matchAll(/<a\s[^>]*?href\s*=\s*["']([^"']+)["']/gi)].flatMap((m) => {
    try {
      const url = new URL(m[1]!, `${site}/`);
      url.hash = "";
      url.search = "";
      return /^https?:$/.test(url.protocol) ? [url.toString()] : [];
    } catch {
      return [];
    }
  });
  return [`${site}/`, ...links];
}

async function refreshIndex(deps: RefreshDeps): Promise<boolean> {
  const { kv, config } = deps;
  const siteHost = new URL(config.siteUrl).host.replace(/^www\./, "");
  const excluded = new Set(config.excludePaths.map(normalizePath));
  const seen = new Set<string>();
  const urls = (await discoverPages(deps))
    .filter((url) => {
      try {
        const u = new URL(url);
        const path = normalizePath(u.pathname);
        if (u.host.replace(/^www\./, "") !== siteHost || excluded.has(path) || JUNK_PATH.test(u.pathname) || seen.has(path)) return false;
        seen.add(path);
        return true;
      } catch {
        return false;
      }
    })
    .slice(0, config.limits.maxPages);
  // En tom lista beror nästan säkert på ett tillfälligt fel. Då behåller vi den gamla.
  if (!urls.length) throw new Error("Hittade inga sidor på webbplatsen");

  const previous = await getPageUrls(kv);
  if (JSON.stringify(previous) === JSON.stringify(urls)) return false;

  await kv.put(KEYS.pages, JSON.stringify(urls));
  const current = new Set(urls.map(pageId));
  for (const old of previous) {
    if (!current.has(pageId(old))) await kv.delete(KEYS.source(pageId(old)));
  }
  return true;
}

async function refreshChatInfo(deps: RefreshDeps): Promise<boolean> {
  const { kv, config, fetchFn } = deps;
  const raw = await fetchText(fetchFn, config.chatInfoUrl);
  const pages = JSON.parse(raw) as { content?: { rendered?: string } }[];
  // Finns ingen Chattinfo-sida är chatten på och har ingen extra information.
  const html = Array.isArray(pages) && pages[0]?.content?.rendered ? pages[0].content.rendered : "";
  const text = html ? htmlToText(html, { baseUrl: config.siteUrl, region: "all" }) : "";
  const previous = (await kv.get(KEYS.chatInfo)) ?? "";
  if (previous === text) return false;
  await kv.put(KEYS.chatInfo, text);
  return true;
}

async function refreshSource(def: SourceDef, deps: RefreshDeps, now: Date): Promise<boolean> {
  const { kv, fetchFn } = deps;
  const html = await fetchText(fetchFn, def.url);
  const text = htmlToText(html, { baseUrl: def.url, ...def.extract });
  // En sida som plötsligt saknar text beror troligen på ett fel. Då behåller vi den gamla.
  if (!text.trim()) {
    if (def.optional && !(await loadSource(kv, def.id))) return false;
    throw new Error("Sidan gav ingen text");
  }

  const previous = await loadSource(kv, def.id);
  const title = def.dedupe ? titleFromText(text, def.title) : def.title;
  if (previous && previous.text === text && previous.title === title) return false;

  const stored: SourceText = { id: def.id, title, url: def.publicUrl ?? def.url, text, changedAt: now.toISOString() };
  await kv.put(KEYS.source(def.id), JSON.stringify(stored));
  return true;
}

/** Uppdaterar en källa. Om innehållet har ändrats byggs kunskapen om. */
export async function refreshOne(id: string, deps: RefreshDeps): Promise<RefreshResult> {
  const now = deps.now ?? new Date();
  try {
    let changed: boolean;
    if (id === INDEX_ID) changed = await refreshIndex(deps);
    else if (id === CHAT_INFO_ID) changed = await refreshChatInfo(deps);
    else {
      const def = (await listSources(deps.kv, deps.config)).find((s) => s.id === id);
      if (!def) return { id, ok: false, changed: false, message: "Okänd källa" };
      changed = await refreshSource(def, deps, now);
    }
    // Ett tidigare fel kan betyda att källan sparades men att kunskapen aldrig byggdes om.
    const hadFailure = await markResult(deps.kv, id, null, now);
    if (changed || hadFailure || !(await deps.kv.get(KEYS.knowledge))) await rebuild({ ...deps, now });
    return { id, ok: true, changed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await markResult(deps.kv, id, message, now);
    return { id, ok: false, changed: false, message };
  }
}

/** Väljer nästa källa utifrån klockan, så att alla uppdateras i tur och ordning. */
export function pickByTime(ids: string[], now: Date, intervalMinutes: number): string {
  const slot = Math.floor(now.getTime() / (intervalMinutes * 60_000));
  return ids[slot % ids.length]!;
}
