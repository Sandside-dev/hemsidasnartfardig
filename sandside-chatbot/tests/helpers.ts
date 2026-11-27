import { buildKnowledge, DEFAULT_CHAT_INFO, type Knowledge } from "../src/core/knowledge";
import type { ChatMessage, CustomerConfig, ModelClient, ModelRequest, ModelResponse, SourceText } from "../src/core/types";
import type { FetchFn, KeyValue } from "../src/refresh";

export const TEST_CONFIG: CustomerConfig = {
  id: "test",
  name: "Testskolan",
  city: "Teststad",
  kind: "ett företag",
  label: "företaget",
  topics: "utbildningar, priser och kursdatum",
  extraRules: "",
  siteUrl: "https://skolan.example",
  phone: "070-111 22 33",
  email: "info@skolan.example",
  bookingUrl: "https://boka.example/skolan/ehandel",
  contactUrl: "https://skolan.example/kontakt/",
  privacyUrl: "https://skolan.example/integritet/",
  allowedOrigins: ["https://skolan.example"],
  allowedLinkHosts: ["skolan.example", "boka.example", "korkortsportalen.se"],
  sitemapUrl: "https://skolan.example/page-sitemap.xml",
  excludePaths: ["/integritet/"],
  pageExtract: { region: "page", skipClassOrId: ["omdomen"], skipTags: ["form"] },
  extraSources: [
    { id: "kurser", title: "Kurser", url: "https://boka.example/skolan/kurser", kind: "html", extract: { region: "all", startAfterLine: "Sidan skapad", endBeforeLine: "Genvägar" } },
  ],
  chatInfoUrl: "https://skolan.example/wp-json/wp/v2/pages?slug=chattinfo",
  staticNotes: "Boka kurs: https://boka.example/skolan/kurser",
  widget: {
    greeting: "Hej!",
    suggestions: ["Vad kostar det?"],
    disclaimer: "Svaren kommer från en AI.",
    colors: { primary: "#000", primaryText: "#fff", accent: "#080", accentText: "#fff" },
  },
  limits: { dailyMessages: 5, maxMessageChars: 200, maxHistory: 6, minSources: 1, maxPages: 40, maxKnowledgeChars: 90_000 },
};

export function page(body: string): string {
  return `<!doctype html><html><head><title>t</title><style>.x{color:red}</style></head><body>
<header><nav><a href="/">Start</a><a href="/priser/">Priser</a></nav></header>
${body}
<footer><h2>KONTAKT</h2><ul><li>info@skolan.example</li><li><a href="tel:0701112233">070-111 22 33</a></li></ul><p>Mån-tors: 10.00 - 17.00</p></footer>
</body></html>`;
}

export const PRICE_PAGE = page(`
<div data-elementor-type="wp-page">
  <h1>Priser</h1>
  <h2>Bilpaket 1</h2>
  <ul><li><span>10 Körlektioner á 55 minuter</span></li><li><span>Riskutbildning 1 och 2</span></li></ul>
  <h2>Pris: 13 500 kr</h2>
  <a href="https://boka.example/skolan/ehandel/9863/">Läs mer och boka</a>
  <h2>Övriga priser</h2>
  <div><div>Riskutbildning 2</div><div>2&nbsp;800 kr/deltagare</div></div>
  <div><div>Körlektion á 55 minuter</div><div>955 kr</div></div>
  <div class="omdomen"><p>Publicerat på Google<p>Anna: Bästa skolan!</div>
  <form><label>Namn</label><input name="namn"><label>Personnummer</label><input name="pnr"></form>
  <div><h2>Kommande kurser</h2><div>Riskutbildning 2</div><div>måndag 16 november</div><a href="https://boka.example/skolan/kurser">Boka</a></div>
</div>`);

export function simplePage(title: string, text: string): string {
  return page(`<h1>${title}</h1><p>${text}</p>
  <div><h2>Kommande kurser</h2><div>Riskutbildning 2</div><div>måndag 16 november</div><a href="https://boka.example/skolan/kurser">Boka</a></div>`);
}

export const COURSES_PAGE = `<html><body><form>
<div class="modal" aria-hidden="true"><h3>&sect;4 Bokningsregler</h3><p>Avbokning senast klockan 12 vardagen innan.</p><h3>&sect;8 Annat</h3></div>
<button>Ladda om lista</button><p>Sidan skapad: 2026-11-11 12:00:00</p>
<div class="course-item"><h5>Risktvåan</h5><p>Måndag 2026-11-16</p><p>Kl: 09:45-15:45</p><span>Pris</span> <span>2 800 kr</span><p>1 ledig plats kvar</p>
<select><option>1 deltagare</option></select><a href="/skolan/kurs/boka/101/1/">Välj</a></div>
<h6>Genvägar</h6><a href="/skolan/">Start</a>
</form></body></html>`;

export function memoryKv(): KeyValue & { data: Map<string, string>; writes: string[] } {
  const data = new Map<string, string>();
  const writes: string[] = [];
  return {
    data,
    writes,
    get: async (key) => data.get(key) ?? null,
    put: async (key, value) => {
      writes.push(key);
      data.set(key, value);
    },
    delete: async (key) => {
      writes.push(`delete:${key}`);
      data.delete(key);
    },
    list: async (prefix) => [...data.keys()].filter((k) => k.startsWith(prefix)),
  };
}

/** En låtsaswebb: adress → innehåll eller statuskod. */
export function fakeWeb(pages: Record<string, string | number>): FetchFn & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (url: string) => {
    calls.push(url);
    const value = pages[url];
    if (typeof value === "number") return { ok: false, status: value, text: async () => "" };
    if (value === undefined) return { ok: false, status: 404, text: async () => "" };
    return { ok: true, status: 200, text: async () => value };
  }) as FetchFn & { calls: string[] };
  fn.calls = calls;
  return fn;
}

export function knowledgeFrom(sources: Partial<SourceText>[], extra = ""): Knowledge {
  return buildKnowledge({
    sources: sources.map((s, i) => ({ id: `s${i}`, title: `Källa ${i}`, url: `https://skolan.example/s${i}/`, text: "", changedAt: "2026-11-11T10:00:00Z", ...s })),
    dedupeIds: new Set(),
    chatInfo: { ...DEFAULT_CHAT_INFO, extra },
    staticNotes: TEST_CONFIG.staticNotes,
    now: new Date("2026-11-11T10:00:00Z"),
  });
}

/** Låtsasmodell som svarar med en förbestämd text och minns vad den fick. */
export function fakeModel(reply: ModelResponse | ((request: ModelRequest) => ModelResponse)): ModelClient & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    requests,
    async generate(request) {
      requests.push(request);
      return typeof reply === "function" ? reply(request) : reply;
    },
  };
}

export function user(content: string): ChatMessage {
  return { role: "user", content };
}
