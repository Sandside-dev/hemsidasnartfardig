/**
 * Chattservern (Cloudflare Worker). En server kan ha flera kunder, var och en med sin egen chatt.
 *
 * Öppet för chattfönstret:
 *   GET  /api/k/<kund>/status   inställningar till chattfönstret
 *   POST /api/k/<kund>/chat     en fråga från en besökare
 *
 * Adminpanelen (/admin) använder adresserna under /api/admin/. De kräver inloggning:
 * kunden loggar in med sin inloggningskod, serverägaren med ADMIN_TOKEN.
 *
 * Schemalagt varannan minut: läs om nästa källa hos nästa kund, i tur och ordning.
 * Övriga adresser (chattfönstrets fil, demosidan och adminpanelen) kommer från mappen public/.
 */
import {
  COOKIE_NAME,
  SESSION_HOURS,
  decryptSecret,
  encryptSecret,
  generateCode,
  hashCode,
  readCookie,
  readSession,
  safeEqual,
  sessionCookie,
  sha256Hex,
  signSession,
  type Session,
} from "./auth";
import { answer, validateMessages, type ChatResult } from "./core/chat";
import { matchSuggestion, topicLabel, topicsOf } from "./core/topics";
import { replies, withAiNotice } from "./core/guardrails";
import { normalizePath, type ChatInfo, type Knowledge } from "./core/knowledge";
import { createClaudeClient, DEFAULT_MODEL } from "./core/model";
import { buildKnowledgeBlock, stockholmDate } from "./core/prompt";
import { MAX_FORM_QUESTIONS, TEST_SIZE, newTest, runStep, type TestState } from "./core/questiontest";
import type { CustomerConfig, Usage } from "./core/types";
import {
  getPageUrls,
  listFailures,
  listSources,
  loadAnswers,
  loadKnowledge,
  loadPanel,
  loadSkipped,
  loadSource,
  loadTest,
  pickByTime,
  rebuild,
  refreshOne,
  rotationIds,
  saveAnswers,
  savePanel,
  saveTest,
  type FetchFn,
  type KeyValue,
} from "./refresh";
import {
  TEMPLATES,
  applySettings,
  defaultConfig,
  deleteTenant,
  editableSettings,
  finalizeConfig,
  findTenantByCode,
  forgetCode,
  isValidId,
  listTenantIds,
  loadTenant,
  saveTenant,
  scopedKv,
  visitorDailyLimit,
  validateFullConfig,
  validateNewCustomer,
  type Tenant,
} from "./tenants";

export interface Env {
  KV: KVNamespace;
  ASSETS: Fetcher;
  /** Cloudflares inbyggda anropsbegränsning per IP-adress. */
  LIMITER?: RateLimit;
  /** Serverägarens gemensamma API-nyckel. Används för kunder som inte har lagt in en egen, om ägaren tillåter det. */
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_MODEL?: string;
  /** Serverägarens lösenord till adminpanelen. Används också för att skydda kundernas API-nycklar. */
  ADMIN_TOKEN?: string;
  /** Extra tillåtna webbplatser, kommaseparerade. Används vid lokal utveckling. */
  EXTRA_ORIGINS?: string;
}

const REFRESH_INTERVAL_MINUTES = 2;
const CACHE_MS = 60_000;

function kvStore(kv: KVNamespace): KeyValue {
  return {
    get: (key) => kv.get(key),
    put: (key, value, options) => kv.put(key, value, options),
    delete: (key) => kv.delete(key),
    async list(prefix) {
      const result = await kv.list({ prefix });
      return result.keys.map((k) => k.name);
    },
  };
}

const fetchPage: FetchFn = (url) =>
  fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; chattassistent/1.0)",
      Accept: "text/html,application/xhtml+xml,application/xml,application/json",
      "Cache-Control": "no-cache",
    },
    signal: AbortSignal.timeout(15_000),
  });

/** En kund tillsammans med dess del av lagringen. */
interface Customer {
  tenant: Tenant;
  config: CustomerConfig;
  kv: KeyValue;
}

// Kund och kunskap hålls i minnet en minut, så att inte varje fråga behöver läsa från lagringen.
const cache = new Map<string, { tenant: Tenant | null; knowledge: Knowledge | null; at: number }>();

/** Tömmer minnet, så att nästa fråga läser kund och kunskap på nytt. */
export function clearKnowledgeCache(): void {
  cache.clear();
}

async function getCustomer(env: Env, id: string, fresh = false): Promise<(Customer & { knowledge: Knowledge | null }) | null> {
  if (!isValidId(id)) return null;
  const root = kvStore(env.KV);
  const kv = scopedKv(root, id);
  let entry = cache.get(id);
  if (fresh || !entry || Date.now() - entry.at > CACHE_MS) {
    const tenant = await loadTenant(root, id);
    entry = { tenant, knowledge: tenant ? await loadKnowledge(kv) : null, at: Date.now() };
    cache.set(id, entry);
  }
  if (!entry.tenant) return null;
  return { tenant: entry.tenant, config: entry.tenant.config, kv, knowledge: entry.knowledge };
}

function isReady(knowledge: Knowledge | null, config: CustomerConfig): knowledge is Knowledge {
  return knowledge !== null && knowledge.sourceCount >= config.limits.minSources;
}

function allowedOrigins(request: Request, env: Env, config: CustomerConfig): Set<string> {
  const extra = (env.EXTRA_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  // Serverns egen adress är alltid tillåten, för demosidan och adminpanelens provchatt.
  return new Set([...config.allowedOrigins, new URL(request.url).origin, ...extra]);
}

function corsHeaders(request: Request, env: Env, config: CustomerConfig): Record<string, string> {
  const origin = request.headers.get("Origin");
  if (!origin || !allowedOrigins(request, env, config).has(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", ...init.headers },
  });
}

async function readJson(request: Request, maxChars: number): Promise<unknown | undefined> {
  try {
    const raw = await request.text();
    if (raw.length > maxChars) return undefined;
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

interface DayStats {
  messages: number;
  answered: number;
  replaced: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Antal frågor per ämne, till exempel {"priser": 4}. Själva frågorna sparas aldrig. */
  topics: Record<string, number>;
  /** Hur många gånger varje förslagsknapp har använts, med kundens egen text som namn. */
  suggested: Record<string, number>;
}

function emptyStats(): DayStats {
  return { messages: 0, answered: 0, replaced: 0, errors: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, topics: {}, suggested: {} };
}

const isCountMap = (value: unknown): value is Record<string, number> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((n) => typeof n === "number");

async function readStats(kv: KeyValue, day: string): Promise<DayStats> {
  const raw = await kv.get(`stats:${day}`);
  if (!raw) return emptyStats();
  try {
    const saved = JSON.parse(raw) as Partial<DayStats>;
    const stats = { ...emptyStats(), ...saved };
    // Dagar från innan ämnena räknades saknar dem.
    if (!isCountMap(stats.topics)) stats.topics = {};
    if (!isCountMap(stats.suggested)) stats.suggested = {};
    return stats;
  } catch {
    return emptyStats();
  }
}

/** Det som räknas om en fråga: dess ämnen och, om den kom från en förslagsknapp, knappens text. */
interface QuestionFacts {
  topics: string[];
  suggestion: string | null;
}

async function addStats(kv: KeyValue, day: string, outcome: "answered" | "replaced" | "errors", usage?: Usage, question?: QuestionFacts): Promise<void> {
  const stats = await readStats(kv, day);
  stats.messages += 1;
  stats[outcome] += 1;
  if (usage) {
    stats.inputTokens += usage.inputTokens;
    stats.outputTokens += usage.outputTokens;
    stats.cacheReadTokens += usage.cacheReadTokens;
    stats.cacheWriteTokens += usage.cacheWriteTokens;
  }
  if (question) {
    for (const topic of question.topics) stats.topics[topic] = (stats.topics[topic] ?? 0) + 1;
    if (question.suggestion) stats.suggested[question.suggestion] = (stats.suggested[question.suggestion] ?? 0) + 1;
  }
  await kv.put(`stats:${day}`, JSON.stringify(stats));
}

/** Summerar flera dagars antal och sorterar störst först. */
function topCounts(maps: Record<string, number>[]): [string, number][] {
  const total = new Map<string, number>();
  for (const map of maps) for (const [key, n] of Object.entries(map)) total.set(key, (total.get(key) ?? 0) + n);
  return [...total.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "sv"));
}

const VISITOR_TTL_SECONDS = 2 * 86_400;

/**
 * Nyckeln till en besökares räknare för dagen. IP-adressen sparas aldrig, bara ett fingeravtryck
 * av den tillsammans med ett slumpat salt som byts varje dag. Då går fingeravtrycket inte att räkna
 * tillbaka till IP-adressen, och samma besökare kan inte kännas igen från en dag till nästa.
 */
async function visitorKey(kv: KeyValue, day: string, ip: string): Promise<string> {
  const saltKey = `besok-salt:${day}`;
  let salt = await kv.get(saltKey);
  if (!salt) {
    salt = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await kv.put(saltKey, salt, { expirationTtl: VISITOR_TTL_SECONDS });
  }
  return `besok:${day}:${(await sha256Hex(`${salt}|${ip}`)).slice(0, 32)}`;
}

/** Vilken API-nyckel som används för kunden: den egna i första hand, annars den gemensamma om ägaren tillåter det. */
async function resolveApiKey(tenant: Tenant, env: Env): Promise<{ key: string; source: "own" | "shared" } | null> {
  if (tenant.apiKey && env.ADMIN_TOKEN) {
    const key = await decryptSecret(tenant.apiKey.enc, env.ADMIN_TOKEN);
    if (key) return { key, source: "own" };
  }
  if (tenant.useSharedKey && env.ANTHROPIC_API_KEY) return { key: env.ANTHROPIC_API_KEY, source: "shared" };
  return null;
}

// ---------------------------------------------------------------------------
// Chattfönstret
// ---------------------------------------------------------------------------

function handleStatus(request: Request, env: Env, customer: Customer & { knowledge: Knowledge | null }): Response {
  const { config, knowledge } = customer;
  return json(
    {
      on: knowledge ? knowledge.chatOn : true,
      ready: isReady(knowledge, config),
      name: config.name,
      greeting: withAiNotice(config.widget.greeting),
      suggestions: config.widget.suggestions,
      disclaimer: config.widget.disclaimer,
      privacyUrl: config.privacyUrl,
      colors: config.widget.colors,
      maxMessageChars: config.limits.maxMessageChars,
      maxHistory: config.limits.maxHistory,
    },
    { headers: { ...corsHeaders(request, env, config), "Cache-Control": "public, max-age=60" } },
  );
}

async function handleChat(request: Request, env: Env, ctx: ExecutionContext, customer: Customer & { knowledge: Knowledge | null }): Promise<Response> {
  const { tenant, config, kv, knowledge } = customer;
  const cors = corsHeaders(request, env, config);
  const r = replies(config);
  const notice = (reply: string, status = 200) => json({ reply, kind: "notice" }, { status, headers: cors });

  // Webbläsare skickar alltid Origin vid POST. Andra webbplatser får inte använda chatten.
  const origin = request.headers.get("Origin");
  if (origin && !allowedOrigins(request, env, config).has(origin)) return json({ error: "Otillåten webbplats." }, { status: 403 });

  const ip = request.headers.get("CF-Connecting-IP") ?? "okänd";
  if (env.LIMITER) {
    const { success } = await env.LIMITER.limit({ key: `${tenant.id}:${ip}` });
    if (!success) return notice(r.busy, 429);
  }

  const body = await readJson(request, 60_000);
  if (body === undefined) return json({ error: "Ogiltig förfrågan." }, { status: 400, headers: cors });
  const messages = validateMessages((body as { messages?: unknown } | null)?.messages, config);
  if (typeof messages === "string") return json({ error: messages }, { status: 400, headers: cors });

  if (knowledge && !knowledge.chatOn) return notice(r.off);
  if (!isReady(knowledge, config)) return notice(r.notReady);
  const apiKey = await resolveApiKey(tenant, env);
  if (!apiKey) {
    console.error(JSON.stringify({ event: "chat_error", kund: tenant.id, message: "API-nyckel saknas" }));
    return notice(r.error, 503);
  }

  const now = new Date();
  const day = stockholmDate(now).iso;
  const stats = await readStats(kv, day);
  if (stats.messages >= config.limits.dailyMessages) return notice(r.dailyLimit, 429);

  // Gräns per besökare och dag. Räknaren raderas av sig själv efter två dygn.
  const visitorLimit = visitorDailyLimit(config);
  let visitorCounter: { key: string; count: number } | null = null;
  if (visitorLimit > 0) {
    const key = await visitorKey(kv, day, ip);
    const count = Number(await kv.get(key)) || 0;
    if (count >= visitorLimit) return notice(r.visitorLimit, 429);
    visitorCounter = { key, count };
  }

  // Bara ämnet räknas. Frågans text följer inte med till statistiken.
  const lastQuestion = messages.at(-1)!.content;
  const question: QuestionFacts = { topics: topicsOf(lastQuestion), suggestion: matchSuggestion(lastQuestion, config.widget.suggestions) };

  if (visitorCounter) ctx.waitUntil(kv.put(visitorCounter.key, String(visitorCounter.count + 1), { expirationTtl: VISITOR_TTL_SECONDS }));

  const started = Date.now();
  let result: ChatResult;
  try {
    const model = createClaudeClient(apiKey.key, env.ANTHROPIC_MODEL || DEFAULT_MODEL);
    result = await answer(messages, { model, knowledge, config, now });
  } catch (error) {
    // Besökarens text loggas aldrig, bara vad som gick fel.
    console.error(JSON.stringify({ event: "chat_error", kund: tenant.id, message: error instanceof Error ? error.message : String(error) }));
    ctx.waitUntil(addStats(kv, day, "errors", undefined, question));
    return notice(r.error, 502);
  }

  // Bara vilken sorts uppgift faktakontrollen stoppade loggas, aldrig själva numret eller adressen.
  // Det kan vara besökarens egen, och biträdesavtalet lovar att samtalens innehåll inte loggas.
  console.log(
    JSON.stringify({ event: "chat", kund: tenant.id, key: apiKey.source, guard: result.guard ?? null, ms: Date.now() - started, usage: result.usage ?? null }),
  );
  ctx.waitUntil(addStats(kv, day, result.guard ? "replaced" : "answered", result.usage, question));
  return json({ reply: result.reply, kind: result.guard ? "notice" : "answer" }, { headers: cors });
}

// ---------------------------------------------------------------------------
// Adminpanelen
// ---------------------------------------------------------------------------

const mark = (codeHash: string) => codeHash.slice(0, 12);

async function authenticate(request: Request, env: Env): Promise<Session | null> {
  const secret = env.ADMIN_TOKEN;
  if (!secret) return null; // utan ADMIN_TOKEN är adminpanelen helt avstängd

  // Skript (till exempel npm run uppdatera) skickar lösenordet direkt.
  const bearer = request.headers.get("Authorization");
  if (bearer?.startsWith("Bearer ")) {
    return safeEqual(await sha256Hex(bearer.slice(7)), await sha256Hex(secret)) ? { role: "owner", tenant: "", mark: "", expires: Infinity } : null;
  }

  const token = readCookie(request.headers.get("Cookie"), COOKIE_NAME);
  if (!token) return null;
  const session = await readSession(token, secret, Date.now());
  if (!session) return null;
  if (session.role === "customer") {
    // Har koden bytts sedan inloggningen gäller den inte längre.
    const tenant = await loadTenant(kvStore(env.KV), session.tenant);
    if (!tenant || mark(tenant.codeHash) !== session.mark) return null;
  }
  return session;
}

async function startSession(request: Request, secret: string, session: Omit<Session, "expires">): Promise<string> {
  const token = await signSession({ ...session, expires: Date.now() + SESSION_HOURS * 3_600_000 }, secret);
  return sessionCookie(token, new URL(request.url).protocol === "https:", SESSION_HOURS * 3600);
}

async function handleLogin(request: Request, env: Env): Promise<Response> {
  const secret = env.ADMIN_TOKEN;
  if (!secret) return json({ error: "Adminpanelen är inte påslagen på den här servern." }, { status: 401 });

  if (env.LIMITER) {
    const { success } = await env.LIMITER.limit({ key: `login:${request.headers.get("CF-Connecting-IP") ?? "okänd"}` });
    if (!success) return json({ error: "För många försök. Vänta en minut och försök igen." }, { status: 429 });
  }
  const body = (await readJson(request, 2_000)) as { kund?: unknown; kod?: unknown } | undefined;
  const code = typeof body?.kod === "string" ? body.kod.trim() : "";
  const tenantId = typeof body?.kund === "string" ? body.kund.trim().toLowerCase() : "";
  const fail = json({ error: "Fel kod. Kontrollera att du har skrivit rätt." }, { status: 401 });
  if (!code || code.length > 200) return fail;

  if (safeEqual(await sha256Hex(code), await sha256Hex(secret))) {
    return json({ role: "owner", kund: "" }, { headers: { "Set-Cookie": await startSession(request, secret, { role: "owner", tenant: "", mark: "" }) } });
  }
  // Koden räcker: servern letar själv upp kunden. Gamla länkar skickar också kund-id, och då måste det stämma.
  const codeHash = await hashCode(code);
  const tenant = await findTenantByCode(kvStore(env.KV), codeHash);
  if (!tenant || !safeEqual(codeHash, tenant.codeHash) || (tenantId && tenantId !== tenant.id)) return fail;
  return json(
    { role: "customer", kund: tenant.id },
    { headers: { "Set-Cookie": await startSession(request, secret, { role: "customer", tenant: tenant.id, mark: mark(tenant.codeHash) }) } },
  );
}

type KeyCheck = "ok" | "invalid" | "unknown";

/** Frågar Anthropic om nyckeln gäller. Anropet listar bara modeller och kostar ingenting. */
async function checkApiKey(key: string): Promise<KeyCheck> {
  try {
    const response = await fetch("https://api.anthropic.com/v1/models?limit=1", {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return "ok";
    return response.status === 401 || response.status === 403 ? "invalid" : "unknown";
  } catch {
    return "unknown";
  }
}

function tenantSummary(tenant: Tenant) {
  return {
    id: tenant.id,
    name: tenant.config.name,
    siteUrl: tenant.config.siteUrl,
    createdAt: tenant.createdAt,
    hasOwnKey: Boolean(tenant.apiKey),
    useSharedKey: tenant.useSharedKey,
  };
}

async function adminStatus(env: Env, customer: Customer): Promise<Response> {
  const { tenant, config, kv } = customer;
  const knowledge = await loadKnowledge(kv);
  const sources = await listSources(kv, config);
  const loaded = await Promise.all(sources.map((s) => loadSource(kv, s.id)));
  const today = new Date();
  const days: Record<string, DayStats> = {};
  for (let i = 0; i < 7; i++) {
    const day = stockholmDate(new Date(today.getTime() - i * 86_400_000)).iso;
    days[day] = await readStats(kv, day);
  }
  const panel = await loadPanel(kv);
  const active = await resolveApiKey(tenant, env);
  return json({
    kund: tenant.id,
    siteUrl: config.siteUrl,
    chatOn: knowledge ? knowledge.chatOn : panel.on,
    ready: isReady(knowledge, config),
    model: env.ANTHROPIC_MODEL || DEFAULT_MODEL,
    hasApiKey: active !== null,
    apiKey: {
      own: Boolean(tenant.apiKey),
      hint: tenant.apiKey?.hint ?? null,
      savedAt: tenant.apiKey?.savedAt ?? null,
      /** Den egna nyckeln ligger inne men går inte att låsa upp (serverns hemlighet har bytts). */
      broken: Boolean(tenant.apiKey) && active?.source !== "own",
      shared: active?.source === "shared",
    },
    settings: editableSettings(config),
    panel,
    limits: config.limits,
    knowledge: knowledge ? { builtAt: knowledge.builtAt, sourceCount: knowledge.sourceCount, characters: knowledge.doc.length } : null,
    pages: await getPageUrls(kv),
    sources: sources.map((s, i) => ({
      id: s.id,
      title: loaded[i]?.title ?? s.title,
      url: loaded[i]?.url ?? s.publicUrl ?? s.url,
      characters: loaded[i]?.text.length ?? 0,
      changedAt: loaded[i]?.changedAt ?? null,
    })),
    rotation: await rotationIds(kv, config),
    skipped: await loadSkipped(kv),
    failures: await listFailures(kv),
    stats: days,
    // Senaste sju dagarna, störst först.
    topTopics: topCounts(Object.values(days).map((d) => d.topics)).map(([id, count]) => ({ label: topicLabel(id), count })),
    topSuggestions: topCounts(Object.values(days).map((d) => d.suggested)).map(([text, count]) => ({ text, count })),
  });
}

/** Så många frågetester en kund får starta per dag. Varje test kostar pengar på kundens API-nyckel. */
const TESTS_PER_DAY = 3;
/** Högsta antal sparade svar från frågetestet. Svaren följer med i varje fråga till AI:n. */
const MAX_ANSWERS = 200;
const MAX_ANSWER_CHARS = 1_500;

/** Kontrollerar svaren från formuläret: `svar` är ifyllda frågor, `hoppa` är frågor som kunden väljer bort. */
function validateTestAnswers(input: unknown, test: TestState): { answers: { id: string; text: string }[]; skip: string[] } | string {
  const data = (input ?? {}) as Record<string, unknown>;
  const ids = new Set(test.form.map((f) => f.id));
  const answers: { id: string; text: string }[] = [];
  const skip: string[] = [];
  const svar = data.svar ?? [];
  const hoppa = data.hoppa ?? [];
  if (!Array.isArray(svar) || !Array.isArray(hoppa) || svar.length + hoppa.length > MAX_FORM_QUESTIONS * 2) return "Ogiltig förfrågan.";
  for (const item of svar) {
    const { id, text } = (item ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !ids.has(id) || typeof text !== "string") return "Ogiltig förfrågan.";
    if (text.trim().length > MAX_ANSWER_CHARS) return `Ett svar får vara högst ${MAX_ANSWER_CHARS} tecken.`;
    if (text.trim()) answers.push({ id, text: text.trim() });
  }
  for (const id of hoppa) {
    if (typeof id !== "string" || !ids.has(id)) return "Ogiltig förfrågan.";
    skip.push(id);
  }
  return { answers, skip };
}

function validatePanel(input: unknown, current: ChatInfo): ChatInfo | string {
  const data = (input ?? {}) as Record<string, unknown>;
  const next: ChatInfo = { ...current };
  if (data.on !== undefined) {
    if (typeof data.on !== "boolean") return "Av/på ska vara sant eller falskt.";
    next.on = data.on;
  }
  if (data.extra !== undefined) {
    if (typeof data.extra !== "string" || data.extra.length > 8_000) return "Den extra informationen får vara högst 8 000 tecken.";
    next.extra = data.extra.trim();
  }
  if (data.skipPaths !== undefined) {
    if (!Array.isArray(data.skipPaths) || data.skipPaths.length > 100 || data.skipPaths.some((p) => typeof p !== "string" || p.length > 300)) {
      return "Listan över sidor som inte ska läsas är för lång.";
    }
    next.skipPaths = [...new Set((data.skipPaths as string[]).map((p) => p.trim()).filter(Boolean).map(normalizePath))];
  }
  return next;
}

async function handleAdmin(request: Request, env: Env, path: string): Promise<Response> {
  const method = request.method;
  const url = new URL(request.url);

  // Ändringar får bara komma från adminpanelen själv, inte från en annan webbplats.
  const origin = request.headers.get("Origin");
  if (method !== "GET" && origin && origin !== url.origin) return json({ error: "Otillåten webbplats." }, { status: 403 });

  if (path === "/api/admin/login" && method === "POST") return handleLogin(request, env);
  if (path === "/api/admin/logout" && method === "POST") {
    return json({ ok: true }, { headers: { "Set-Cookie": sessionCookie("", url.protocol === "https:", 0) } });
  }

  const session = await authenticate(request, env);
  if (!session) return json({ error: "Inte inloggad." }, { status: 401 });
  const secret = env.ADMIN_TOKEN!;
  const root = kvStore(env.KV);
  const isOwner = session.role === "owner";

  if (path === "/api/admin/me" && method === "GET") {
    if (!isOwner) return json({ role: "customer", kund: session.tenant });
    const tenants = (await Promise.all((await listTenantIds(root)).map((id) => loadTenant(root, id)))).filter((t): t is Tenant => t !== null);
    return json({
      role: "owner",
      kund: "",
      kunder: tenants.map(tenantSummary),
      mallar: Object.entries(TEMPLATES).map(([id, t]) => ({ id, title: t.title })),
      sharedKeyExists: Boolean(env.ANTHROPIC_API_KEY),
    });
  }

  if (path === "/api/admin/kunder" && method === "POST") {
    if (!isOwner) return json({ error: "Bara serverägaren kan lägga till kunder." }, { status: 403 });
    const body = (await readJson(request, 5_000)) as Record<string, unknown> | undefined;
    if (!body) return json({ error: "Ogiltig förfrågan." }, { status: 400 });
    const template = typeof body.mall === "string" && body.mall ? TEMPLATES[body.mall] : undefined;
    let config: CustomerConfig;
    if (template) {
      if (!isValidId(body.id)) return json({ error: "Kund-id ska vara 2–31 tecken: små bokstäver (a–z), siffror och bindestreck." }, { status: 400 });
      config = finalizeConfig({ ...template.config, id: body.id });
    } else {
      const input = validateNewCustomer(body);
      if (typeof input === "string") return json({ error: input }, { status: 400 });
      config = defaultConfig(input);
    }
    if (await loadTenant(root, config.id)) return json({ error: "Det finns redan en kund med det id:t." }, { status: 409 });
    const code = generateCode();
    const tenant: Tenant = { id: config.id, config, createdAt: new Date().toISOString(), codeHash: await hashCode(code), useSharedKey: true };
    await saveTenant(root, tenant);
    cache.delete(tenant.id);
    // Koden visas bara den här gången. Servern sparar inte själva koden.
    return json({ kund: tenantSummary(tenant), code });
  }

  // Allt nedanför gäller en bestämd kund: kundens egen, eller den som ägaren har valt.
  const tenantId = isOwner ? (url.searchParams.get("kund") ?? "") : session.tenant;
  const loaded = await getCustomer(env, tenantId, true);
  if (!loaded) return json({ error: "Kunden finns inte." }, { status: 404 });
  const customer: Customer = loaded;
  const { tenant, config, kv } = customer;
  const deps = { kv, config, fetchFn: fetchPage };
  const saveConfig = async (next: CustomerConfig) => {
    await saveTenant(root, { ...tenant, config: next });
    await rebuild({ kv, config: next });
    cache.delete(tenant.id);
  };

  if (path === "/api/admin/status" && method === "GET") return adminStatus(env, customer);

  if (path === "/api/admin/knowledge" && method === "GET") {
    const knowledge = await loadKnowledge(kv);
    return new Response(knowledge?.doc ?? "", { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }

  if (path === "/api/admin/fragetest" && method === "GET") {
    const test = await loadTest(kv);
    // Det tekniska felet stannar på servern.
    if (test) delete test.errorDetail;
    return json({ test, answers: await loadAnswers(kv), size: TEST_SIZE, perDay: TESTS_PER_DAY });
  }

  if (path === "/api/admin/fragetest/start" && method === "POST") {
    if (!isReady(await loadKnowledge(kv), config)) return json({ error: "Chatten har inte läst in hemsidan än. Tryck på Uppdatera nu först." }, { status: 409 });
    if (!(await resolveApiKey(tenant, env))) return json({ error: "Chatten har ingen API-nyckel. Lägg in en först." }, { status: 409 });
    const counterKey = `fragetest-start:${stockholmDate(new Date()).iso}`;
    const started = Number(await kv.get(counterKey)) || 0;
    if (started >= TESTS_PER_DAY) return json({ error: `Du kan starta högst ${TESTS_PER_DAY} frågetester per dag. Försök igen i morgon.` }, { status: 429 });
    await kv.put(counterKey, String(started + 1), { expirationTtl: 2 * 86_400 });
    const test = newTest(new Date());
    await saveTest(kv, test);
    return json({ test });
  }

  if (path === "/api/admin/fragetest/steg" && method === "POST") {
    const test = await loadTest(kv);
    if (!test) return json({ error: "Inget frågetest är startat." }, { status: 404 });
    if (test.phase === "done") return json({ test });
    const knowledge = await loadKnowledge(kv);
    if (!isReady(knowledge, config)) return json({ error: "Chatten har inte läst in hemsidan än. Tryck på Uppdatera nu först." }, { status: 409 });
    const apiKey = await resolveApiKey(tenant, env);
    if (!apiKey) return json({ error: "Chatten har ingen API-nyckel. Lägg in en först." }, { status: 409 });
    // Ett steg kan ta längre tid än en vanlig chattfråga, eftersom AI:n skriver många frågor på en gång.
    const model = createClaudeClient(apiKey.key, env.ANTHROPIC_MODEL || DEFAULT_MODEL, { timeoutMs: 90_000 });
    const next = await runStep(test, { model, knowledge: buildKnowledgeBlock(knowledge.doc), config });
    await saveTest(kv, next);
    console.log(JSON.stringify({ event: "fragetest", kund: tenant.id, key: apiKey.source, phase: next.phase, steps: next.steps, error: next.errorDetail ?? null }));
    const { errorDetail: _hidden, ...visible } = next;
    return json({ test: visible });
  }

  if (path === "/api/admin/fragetest/svar" && method === "POST") {
    const test = await loadTest(kv);
    if (!test || test.phase !== "done") return json({ error: "Det finns inget färdigt frågetest." }, { status: 404 });
    const input = validateTestAnswers(await readJson(request, 100_000), test);
    if (typeof input === "string") return json({ error: input }, { status: 400 });
    const saved = await loadAnswers(kv);
    const now = new Date().toISOString();
    for (const { id, text } of input.answers) {
      const question = test.form.find((f) => f.id === id)!;
      const existing = question.answerId ? saved.find((a) => a.id === question.answerId) : undefined;
      if (existing) {
        existing.answer = text;
        existing.savedAt = now;
      } else {
        const answerId = crypto.randomUUID().slice(0, 8);
        saved.push({ id: answerId, question: question.text, answer: text, savedAt: now });
        question.answerId = answerId;
      }
      question.state = "answered";
    }
    for (const id of input.skip) {
      const question = test.form.find((f) => f.id === id)!;
      if (question.state === "open") question.state = "skipped";
    }
    if (saved.length > MAX_ANSWERS) return json({ error: `Chatten kan ha högst ${MAX_ANSWERS} sparade svar. Ta bort några gamla först.` }, { status: 400 });
    await saveAnswers(kv, saved);
    await saveTest(kv, test);
    await rebuild({ kv, config });
    cache.delete(tenant.id);
    return json({ ok: true, saved: input.answers.length });
  }

  if (path === "/api/admin/svar" && method === "DELETE") {
    const id = url.searchParams.get("id") ?? "";
    const saved = await loadAnswers(kv);
    const next = saved.filter((a) => a.id !== id);
    if (next.length === saved.length) return json({ error: "Svaret finns inte." }, { status: 404 });
    await saveAnswers(kv, next);
    // Frågan blir öppen i formuläret igen, så att den kan besvaras på nytt.
    const test = await loadTest(kv);
    const question = test?.form.find((f) => f.answerId === id);
    if (test && question) {
      question.state = "open";
      delete question.answerId;
      await saveTest(kv, test);
    }
    await rebuild({ kv, config });
    cache.delete(tenant.id);
    return json({ ok: true });
  }

  if (path === "/api/admin/refresh" && method === "POST") {
    const source = url.searchParams.get("source") ?? "next";
    cache.delete(tenant.id);
    if (source === "all") {
      // Sidlistan först, så att nya sidor kommer med i samma körning.
      const first = await refreshOne("index", deps);
      const ids = (await rotationIds(kv, config)).filter((id) => id !== "index");
      const results = [first];
      for (const id of ids) results.push(await refreshOne(id, deps));
      return json({ results });
    }
    const id = source === "next" ? pickByTime(await rotationIds(kv, config), new Date(), REFRESH_INTERVAL_MINUTES) : source;
    return json({ results: [await refreshOne(id, deps)], rotation: await rotationIds(kv, config) });
  }

  if (path === "/api/admin/settings" && method === "POST") {
    const body = (await readJson(request, 30_000)) as { settings?: unknown; panel?: unknown } | undefined;
    if (!body) return json({ error: "Ogiltig förfrågan." }, { status: 400 });
    let next = config;
    if (body.settings !== undefined) {
      const applied = applySettings(config, body.settings);
      if (typeof applied === "string") return json({ error: applied }, { status: 400 });
      next = applied;
    }
    if (body.panel !== undefined) {
      const panel = validatePanel(body.panel, await loadPanel(kv));
      if (typeof panel === "string") return json({ error: panel }, { status: 400 });
      await savePanel(kv, panel);
    }
    await saveConfig(next);
    return json({ ok: true });
  }

  if (path === "/api/admin/key" && method === "POST") {
    const body = (await readJson(request, 2_000)) as { key?: unknown } | undefined;
    const key = typeof body?.key === "string" ? body.key.trim() : "";
    if (!/^sk-ant-[A-Za-z0-9_-]{30,300}$/.test(key)) {
      return json({ error: "Det där ser inte ut som en API-nyckel från Anthropic. Den börjar med sk-ant- och är lång." }, { status: 400 });
    }
    const check = await checkApiKey(key);
    if (check === "invalid") return json({ error: "Anthropic godkände inte nyckeln. Kontrollera att hela nyckeln kom med och att den inte är borttagen." }, { status: 400 });
    if (check === "unknown") return json({ error: "Det gick inte att kontrollera nyckeln just nu. Försök igen om en stund. Inget ändrades." }, { status: 502 });
    const apiKey = { enc: await encryptSecret(key, secret), hint: key.slice(-4), savedAt: new Date().toISOString() };
    await saveTenant(root, { ...tenant, apiKey });
    cache.delete(tenant.id);
    return json({ ok: true, hint: apiKey.hint });
  }

  if (path === "/api/admin/key" && method === "DELETE") {
    const { apiKey: _removed, ...rest } = tenant;
    await saveTenant(root, rest);
    cache.delete(tenant.id);
    return json({ ok: true });
  }

  if (path === "/api/admin/code" && method === "POST") {
    const code = generateCode();
    const codeHash = await hashCode(code);
    await forgetCode(root, tenant.codeHash);
    await saveTenant(root, { ...tenant, codeHash });
    cache.delete(tenant.id);
    // Kunden som byter sin egen kod förblir inloggad. Alla andra inloggningar slutar gälla.
    const headers: Record<string, string> = {};
    if (!isOwner) headers["Set-Cookie"] = await startSession(request, secret, { role: "customer", tenant: tenant.id, mark: mark(codeHash) });
    return json({ code }, { headers });
  }

  // Resten får bara serverägaren göra.
  if (!isOwner) return json({ error: "Finns inte." }, { status: 404 });

  if (path === "/api/admin/config" && method === "GET") return json({ config });

  if (path === "/api/admin/config" && method === "POST") {
    const body = (await readJson(request, 100_000)) as { config?: unknown } | undefined;
    const next = validateFullConfig(body?.config, tenant.id);
    if (typeof next === "string") return json({ error: next }, { status: 400 });
    await saveConfig(next);
    return json({ ok: true });
  }

  if (path === "/api/admin/shared-key" && method === "POST") {
    const body = (await readJson(request, 1_000)) as { use?: unknown } | undefined;
    if (typeof body?.use !== "boolean") return json({ error: "Ogiltig förfrågan." }, { status: 400 });
    await saveTenant(root, { ...tenant, useSharedKey: body.use });
    cache.delete(tenant.id);
    return json({ ok: true });
  }

  if (path === "/api/admin/kunder" && method === "DELETE") {
    await deleteTenant(root, tenant.id);
    cache.delete(tenant.id);
    return json({ ok: true });
  }

  return json({ error: "Finns inte." }, { status: 404 });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    if (pathname.startsWith("/api/admin/")) return handleAdmin(request, env, pathname);

    const match = /^\/api\/k\/([a-z0-9-]+)\/(status|chat)$/.exec(pathname);
    if (!match) return json({ error: "Finns inte." }, { status: 404 });
    const customer = await getCustomer(env, match[1]!);
    if (!customer) return json({ error: "Chatten finns inte." }, { status: 404 });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, env, customer.config) });
    if (match[2] === "status" && request.method === "GET") return handleStatus(request, env, customer);
    if (match[2] === "chat" && request.method === "POST") return handleChat(request, env, ctx, customer);
    return json({ error: "Finns inte." }, { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const root = kvStore(env.KV);
    const ids = await listTenantIds(root);
    if (!ids.length) return;
    // Kunderna turas om: varje körning läser en källa hos en kund.
    const slot = Math.floor(Date.now() / (REFRESH_INTERVAL_MINUTES * 60_000));
    const tenant = await loadTenant(root, ids[slot % ids.length]!);
    if (!tenant) return;
    const kv = scopedKv(root, tenant.id);
    const rotation = await rotationIds(kv, tenant.config);
    const id = rotation[Math.floor(slot / ids.length) % rotation.length]!;
    const result = await refreshOne(id, { kv, config: tenant.config, fetchFn: fetchPage });
    console.log(JSON.stringify({ event: "refresh", kund: tenant.id, ...result }));
  },
} satisfies ExportedHandler<Env>;
