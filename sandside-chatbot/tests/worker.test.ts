import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { clearKnowledgeCache, type Env } from "../src/worker";
import { hashCode } from "../src/auth";
import { CONFIG } from "../src/config";
import { buildKnowledge, DEFAULT_CHAT_INFO } from "../src/core/knowledge";
import { finalizeConfig, type Tenant } from "../src/tenants";

const BASE = "https://chatt.example";
const CODE = "abcd-efgh-jkmn-pqrs-tuvw";
const TOKEN = "serverns-hemliga-losenord";
const VALID_KEY = "sk-ant-api03-" + "a".repeat(40) + "WXYZ";

interface Options {
  chatOn?: boolean;
  sources?: number;
  sharedKey?: string;
  adminToken?: string;
  limiterOk?: boolean;
  tenant?: boolean;
  useSharedKey?: boolean;
  /** Högsta antal frågor per besökare och dag. */
  visitorLimit?: number;
}

async function fakeEnv(options: Options = {}) {
  const data = new Map<string, string>();
  const sources = Array.from({ length: options.sources ?? 6 }, (_, i) => ({
    id: `s${i}`,
    title: `Sida ${i}`,
    url: `https://sandside.se/s${i}/`,
    text: `Text ${i}`,
    changedAt: "2026-11-11T10:00:00Z",
  }));
  const knowledge = buildKnowledge({
    sources,
    dedupeIds: new Set(),
    chatInfo: { ...DEFAULT_CHAT_INFO, on: options.chatOn ?? true },
    staticNotes: "",
    now: new Date("2026-11-11T10:00:00Z"),
  });
  if (options.tenant !== false) {
    const config = options.visitorLimit === undefined ? CONFIG : { ...CONFIG, limits: { ...CONFIG.limits, visitorDailyMessages: options.visitorLimit } };
    const tenant: Tenant = { id: "sandside", config: finalizeConfig(config), createdAt: "2026-11-11T10:00:00Z", codeHash: await hashCode(CODE), useSharedKey: options.useSharedKey ?? true };
    data.set("kund:sandside", JSON.stringify(tenant));
    data.set("kunder", JSON.stringify(["sandside"]));
    data.set("k:sandside:knowledge", JSON.stringify(knowledge));
    data.set("k:sandside:panel", JSON.stringify({ on: options.chatOn ?? true, extra: "", skipPaths: [] }));
  }
  const env = {
    KV: {
      get: async (key: string) => data.get(key) ?? null,
      put: async (key: string, value: string) => void data.set(key, value),
      delete: async (key: string) => void data.delete(key),
      list: async ({ prefix }: { prefix: string }) => ({ keys: [...data.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }),
    },
    ASSETS: { fetch: async () => new Response("fil", { status: 200 }) },
    LIMITER: { limit: async () => ({ success: options.limiterOk ?? true }) },
    ANTHROPIC_API_KEY: options.sharedKey,
    ADMIN_TOKEN: options.adminToken,
  } as unknown as Env;
  return { env, data };
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
const SITE = "https://sandside.se";

function chatRequest(body: unknown, origin: string | null = SITE, tenant = "sandside"): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (origin) headers.Origin = origin;
  return new Request(`${BASE}/api/k/${tenant}/chat`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

const question = { messages: [{ role: "user", content: "Vad kostar det?" }] };

/** Loggar in och ger tillbaka kakan som webbläsaren skulle skicka med. */
async function login(env: Env, body: { kund?: string; kod: string }): Promise<{ status: number; cookie: string; body: Record<string, unknown> }> {
  const response = await worker.fetch(new Request(`${BASE}/api/admin/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify(body) }), env, ctx);
  const cookie = (response.headers.get("Set-Cookie") ?? "").split(";")[0]!;
  return { status: response.status, cookie, body: (await response.json()) as Record<string, unknown> };
}

function admin(env: Env, cookie: string, method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { Cookie: cookie, Origin: BASE };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return worker.fetch(new Request(`${BASE}/api/admin/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx) as Promise<Response>;
}

beforeEach(() => clearKnowledgeCache());
afterEach(() => vi.unstubAllGlobals());

describe("GET /api/k/<kund>/status", () => {
  it("ger chattfönstret dess inställningar", async () => {
    const { env } = await fakeEnv();
    const response = await worker.fetch(new Request(`${BASE}/api/k/sandside/status`, { headers: { Origin: SITE } }), env, ctx);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ on: true, ready: true, name: CONFIG.name });
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(SITE);
  });

  it("säger ifrån när chatten är avstängd eller inte har hunnit läsa in sidorna", async () => {
    const off = await worker.fetch(new Request(`${BASE}/api/k/sandside/status`), (await fakeEnv({ chatOn: false })).env, ctx);
    expect(await off.json()).toMatchObject({ on: false });
    clearKnowledgeCache();
    const notReady = await worker.fetch(new Request(`${BASE}/api/k/sandside/status`), (await fakeEnv({ sources: 1 })).env, ctx);
    expect(await notReady.json()).toMatchObject({ on: true, ready: false });
  });

  it("ger inga CORS-rubriker till andra webbplatser", async () => {
    const response = await worker.fetch(new Request(`${BASE}/api/k/sandside/status`, { headers: { Origin: "https://annan.example" } }), (await fakeEnv()).env, ctx);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("svarar 404 för en kund som inte finns", async () => {
    const { env } = await fakeEnv();
    expect((await worker.fetch(new Request(`${BASE}/api/k/okand/status`), env, ctx)).status).toBe(404);
    expect((await worker.fetch(chatRequest(question, SITE, "okand"), env, ctx)).status).toBe(404);
  });
});

describe("POST /api/k/<kund>/chat", () => {
  it("avvisar andra webbplatser", async () => {
    const response = await worker.fetch(chatRequest(question, "https://annan.example"), (await fakeEnv({ sharedKey: "x" })).env, ctx);
    expect(response.status).toBe(403);
  });

  it("avvisar trasiga och felaktiga förfrågningar", async () => {
    const { env } = await fakeEnv({ sharedKey: "x" });
    expect((await worker.fetch(chatRequest("inte json"), env, ctx)).status).toBe(400);
    expect((await worker.fetch(chatRequest({ messages: [] }), env, ctx)).status).toBe(400);
    expect((await worker.fetch(chatRequest({ messages: [{ role: "user", content: "x".repeat(5000) }] }), env, ctx)).status).toBe(400);
  });

  it("svarar med ett meddelande när chatten är avstängd", async () => {
    const response = await worker.fetch(chatRequest(question), (await fakeEnv({ chatOn: false, sharedKey: "x" })).env, ctx);
    expect(await response.json()).toMatchObject({ kind: "notice", reply: expect.stringContaining("avstängd") });
  });

  it("svarar med ett meddelande när sidorna inte är inlästa", async () => {
    const response = await worker.fetch(chatRequest(question), (await fakeEnv({ sources: 1, sharedKey: "x" })).env, ctx);
    expect(await response.json()).toMatchObject({ kind: "notice", reply: expect.stringContaining("starta") });
  });

  it("bromsar den som skickar för många frågor", async () => {
    const response = await worker.fetch(chatRequest(question), (await fakeEnv({ sharedKey: "x", limiterOk: false })).env, ctx);
    expect(response.status).toBe(429);
  });

  it("stannar vid dygnsgränsen utan att anropa AI:n", async () => {
    const { env, data } = await fakeEnv({ sharedKey: "x" });
    const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm" }).format(new Date());
    data.set(`k:sandside:stats:${day}`, JSON.stringify({ messages: CONFIG.limits.dailyMessages }));
    const response = await worker.fetch(chatRequest(question), env, ctx);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ kind: "notice", reply: expect.stringContaining("gräns") });
  });

  it("ger ett felmeddelande med kontaktuppgifter när API-nyckel saknas", async () => {
    const response = await worker.fetch(chatRequest(question), (await fakeEnv()).env, ctx);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ kind: "notice", reply: expect.stringContaining(CONFIG.phone) });
  });

  it("loggar vilken sorts uppgift faktakontrollen stoppade, men aldrig själva uppgiften", async () => {
    // Svaret innehåller ett telefonnummer som inte finns i kunskapen, till exempel besökarens eget.
    vi.stubGlobal("fetch", async () =>
      new Response(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "Vi ringer dig på 0709 99 99 99." }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => void logs.push(String(line)));
    try {
      const response = await worker.fetch(chatRequest(question), (await fakeEnv({ sharedKey: "x" })).env, ctx);
      expect(((await response.json()) as { kind: string }).kind).toBe("notice");
      const chatLog = JSON.parse(logs.find((line) => line.includes('"event":"chat"'))!) as Record<string, unknown>;
      expect(chatLog.guard).toBeTruthy();
      expect(logs.join("\n")).not.toMatch(/0709|99 99/);
    } finally {
      spy.mockRestore();
    }
  });

  it("räknar frågans ämne i statistiken men sparar aldrig själva frågan", async () => {
    vi.stubGlobal("fetch", async () =>
      new Response(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "Det står på prissidan." }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const pending: Promise<unknown>[] = [];
    const waitCtx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
    const { env, data } = await fakeEnv({ sharedKey: "x", adminToken: TOKEN });
    const secret = "Vad kostar det för Kalle Testsson 0709999999?";
    await worker.fetch(chatRequest({ messages: [{ role: "user", content: secret }] }), env, waitCtx);
    await Promise.all(pending);
    await worker.fetch(chatRequest({ messages: [{ role: "user", content: "Hur kontaktar jag er?" }] }), env, waitCtx);
    await Promise.all(pending);

    // Bara antal per ämne sparas. Varken frågan, namnet eller numret finns någonstans.
    const stored = [...data.values()].join("\n");
    expect(stored).not.toContain("Kalle");
    expect(stored).not.toContain("0709999999");

    const { cookie } = await login(env, { kod: CODE });
    const status = (await (await admin(env, cookie, "GET", "status")).json()) as {
      topTopics: { label: string; count: number }[];
      topSuggestions: { text: string; count: number }[];
    };
    expect(status.topTopics).toEqual(expect.arrayContaining([{ label: "Priser och betalning", count: 1 }, { label: "Kontakt och hitta hit", count: 1 }]));
    // Den andra frågan är en av Sandsides förslagsknappar och räknas därför också för sig.
    expect(status.topSuggestions).toEqual([{ text: "Hur kontaktar jag er?", count: 1 }]);
  });

  describe("gräns per besökare och dag", () => {
    function stubAnthropic() {
      vi.stubGlobal("fetch", async () =>
        new Response(
          JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text: "Svar." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    function ask(env: Env, ip: string, pending: Promise<unknown>[]) {
      const waitCtx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
      const request = new Request(`${BASE}/api/k/sandside/chat`, { method: "POST", headers: { "Content-Type": "application/json", Origin: SITE, "CF-Connecting-IP": ip }, body: JSON.stringify(question) });
      return worker.fetch(request, env, waitCtx).then(async (r) => {
        await Promise.all(pending);
        return { status: r.status, body: (await r.json()) as { reply: string; kind: string } };
      });
    }

    it("hänvisar besökaren till kundservice när dagens gräns är nådd, utan att spara IP-adressen", async () => {
      stubAnthropic();
      const { env, data } = await fakeEnv({ sharedKey: "x", visitorLimit: 2 });
      const pending: Promise<unknown>[] = [];
      expect((await ask(env, "203.0.113.5", pending)).body.kind).toBe("answer");
      expect((await ask(env, "203.0.113.5", pending)).body.kind).toBe("answer");
      const third = await ask(env, "203.0.113.5", pending);
      expect(third.status).toBe(429);
      expect(third.body.kind).toBe("notice");
      expect(third.body.reply).toContain(CONFIG.phone);
      // En annan besökare påverkas inte.
      expect((await ask(env, "198.51.100.7", pending)).body.kind).toBe("answer");
      // IP-adresserna finns ingenstans i lagringen, bara slumpade fingeravtryck.
      const everything = [...data.keys(), ...data.values()].join("\n");
      expect(everything).not.toContain("203.0.113.5");
      expect(everything).not.toContain("198.51.100.7");
      expect([...data.keys()].filter((k) => k.startsWith("k:sandside:besok:")).length).toBe(2);
    });

    it("har ingen gräns när den är satt till 0", async () => {
      stubAnthropic();
      const { env } = await fakeEnv({ sharedKey: "x", visitorLimit: 0 });
      const pending: Promise<unknown>[] = [];
      for (let i = 0; i < 4; i++) expect((await ask(env, "203.0.113.5", pending)).body.kind).toBe("answer");
    });

    it("kan ställas in av kunden i adminpanelen", async () => {
      const { env } = await fakeEnv({ adminToken: TOKEN });
      const { cookie } = await login(env, { kod: CODE });
      const before = (await (await admin(env, cookie, "GET", "status")).json()) as { settings: { visitorDailyMessages: number } };
      expect(before.settings.visitorDailyMessages).toBe(20);
      expect((await admin(env, cookie, "POST", "settings", { settings: { visitorDailyMessages: 5 } })).status).toBe(200);
      const after = (await (await admin(env, cookie, "GET", "status")).json()) as { settings: { visitorDailyMessages: number } };
      expect(after.settings.visitorDailyMessages).toBe(5);
      for (const bad of [-1, 2.5, "fem", 5000]) {
        expect((await admin(env, cookie, "POST", "settings", { settings: { visitorDailyMessages: bad } })).status).toBe(400);
      }
    });
  });

  it("använder inte ägarens gemensamma nyckel om ägaren har stängt av det för kunden", async () => {
    const response = await worker.fetch(chatRequest(question), (await fakeEnv({ sharedKey: "x", useSharedKey: false })).env, ctx);
    expect(response.status).toBe(503);
  });
});

describe("AI-märkning", () => {
  it("hälsningen säger alltid att det är en AI, även om kunden skriver en egen", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN });
    const status = async () => (await (await worker.fetch(new Request(`${BASE}/api/k/sandside/status`), env, ctx)).json()) as { greeting: string };
    // Sandsides hälsning nämner redan AI och lämnas som den är.
    expect((await status()).greeting).toBe(CONFIG.widget.greeting);
    const { cookie } = await login(env, { kod: CODE });
    expect((await admin(env, cookie, "POST", "settings", { settings: { greeting: "Välkommen till oss!" } })).status).toBe(200);
    const greeting = (await status()).greeting;
    expect(greeting).toMatch(/^Jag är en AI-assistent\./);
    expect(greeting).toContain("Välkommen till oss!");
  });
});

describe("inloggning i adminpanelen", () => {
  it("är helt avstängd om servern saknar lösenord", async () => {
    const { env } = await fakeEnv();
    expect((await login(env, { kund: "sandside", kod: CODE })).status).toBe(401);
    const bearer = await worker.fetch(new Request(`${BASE}/api/admin/status?kund=sandside`, { headers: { Authorization: "Bearer undefined" } }), env, ctx);
    expect(bearer.status).toBe(401);
  });

  it("släpper in kunden med bara koden, hur den än är skriven", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN });
    const ok = await login(env, { kod: " ABCD efgh-jkmn pqrs TUVW " });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ role: "customer", kund: "sandside" });
    expect(ok.cookie).toMatch(/^chatt_admin=.+/);
    expect((await admin(env, ok.cookie, "GET", "status")).status).toBe(200);
  });

  it("avvisar fel kod, okänd kund och förfalskad kaka", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN });
    expect((await login(env, { kod: "fel-kod" })).status).toBe(401);
    expect((await login(env, { kod: "" })).status).toBe(401);
    expect((await login(env, { kund: "sandside", kod: "fel-kod" })).status).toBe(401);
    // Skickar någon med ett kund-id måste det stämma med koden.
    expect((await login(env, { kund: "okand", kod: CODE })).status).toBe(401);
    expect((await admin(env, "", "GET", "status")).status).toBe(401);
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    expect((await admin(env, cookie.slice(0, -4) + "0000", "GET", "status")).status).toBe(401);
  });

  it("släpper fortfarande in den som skickar kund-id och kod, som gamla länkar gör", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN });
    expect((await login(env, { kund: "sandside", kod: CODE })).body).toMatchObject({ role: "customer", kund: "sandside" });
  });

  it("hittar kunder som skapades innan koden räckte, och bygger registret en gång", async () => {
    const { env, data } = await fakeEnv({ adminToken: TOKEN });
    const hash = await hashCode(CODE);
    expect(data.has("kod:" + hash)).toBe(false);
    expect((await login(env, { kod: CODE })).body).toMatchObject({ role: "customer", kund: "sandside" });
    expect(data.get("kod:" + hash)).toBe("sandside");
    expect(data.has("kodindex-klart")).toBe(true);
    // Efter det letar servern bara i registret.
    expect((await login(env, { kod: CODE })).status).toBe(200);
    expect((await login(env, { kod: "fel-kod" })).status).toBe(401);
  });

  it("låter en ny kund logga in med bara koden, och en borttagen kund inte alls", async () => {
    const { env, data } = await fakeEnv({ adminToken: TOKEN });
    const owner = await login(env, { kod: TOKEN });
    const created = (await (await admin(env, owner.cookie, "POST", "kunder", { id: "salong-anna", name: "Salong Anna", siteUrl: "https://salong.example", phone: "", email: "" })).json()) as { code: string };
    const customer = await login(env, { kod: created.code });
    expect(customer.body).toMatchObject({ role: "customer", kund: "salong-anna" });
    // Den gamla kunden hittas fortfarande.
    expect((await login(env, { kod: CODE })).body).toMatchObject({ kund: "sandside" });

    const remove = await worker.fetch(new Request(`${BASE}/api/admin/kunder?kund=salong-anna`, { method: "DELETE", headers: { Cookie: owner.cookie, Origin: BASE } }), env, ctx);
    expect(remove.status).toBe(200);
    expect((await login(env, { kod: created.code })).status).toBe(401);
    expect(data.has("kod:" + (await hashCode(created.code)))).toBe(false);
  });

  it("bromsar den som gissar koder", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN, limiterOk: false });
    expect((await login(env, { kund: "sandside", kod: CODE })).status).toBe(429);
  });

  it("släpper in serverägaren med serverns lösenord, i panelen och från skript", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN });
    const owner = await login(env, { kod: TOKEN });
    expect(owner.body).toMatchObject({ role: "owner" });
    const me = (await (await admin(env, owner.cookie, "GET", "me")).json()) as { kunder: { id: string }[] };
    expect(me.kunder.map((k) => k.id)).toEqual(["sandside"]);
    const right = await worker.fetch(new Request(`${BASE}/api/admin/status?kund=sandside`, { headers: { Authorization: `Bearer ${TOKEN}` } }), env, ctx);
    expect(right.status).toBe(200);
    const wrong = await worker.fetch(new Request(`${BASE}/api/admin/status?kund=sandside`, { headers: { Authorization: "Bearer fel" } }), env, ctx);
    expect(wrong.status).toBe(401);
  });

  it("tar inte emot ändringar som skickas från en annan webbplats", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    const response = await worker.fetch(
      new Request(`${BASE}/api/admin/settings`, { method: "POST", headers: { Cookie: cookie, Origin: "https://elak.example", "Content-Type": "application/json" }, body: "{}" }),
      env,
      ctx,
    );
    expect(response.status).toBe(403);
  });
});

describe("kunden i adminpanelen", () => {
  it("ser bara sin egen chatt och kommer inte åt ägarens funktioner", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    // Även om kunden försöker peka ut en annan kund är det den egna som visas.
    const status = (await (await admin(env, cookie, "GET", "status?kund=annan")).json()) as { kund: string };
    expect(status.kund).toBe("sandside");
    expect((await admin(env, cookie, "GET", "config")).status).toBe(404);
    expect((await admin(env, cookie, "POST", "kunder", { id: "ny", name: "Ny", siteUrl: "https://ny.example", phone: "", email: "" })).status).toBe(403);
    expect((await admin(env, cookie, "DELETE", "kunder")).status).toBe(404);
    expect((await admin(env, cookie, "POST", "shared-key", { use: true })).status).toBe(404);
  });

  it("kan stänga av chatten, och då slutar den svara", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN, sharedKey: "x" });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    expect((await admin(env, cookie, "POST", "settings", { panel: { on: false } })).status).toBe(200);
    const status = await worker.fetch(new Request(`${BASE}/api/k/sandside/status`), env, ctx);
    expect(await status.json()).toMatchObject({ on: false });
  });

  it("kan ändra hälsning, färger och extra information", async () => {
    const { env, data } = await fakeEnv({ adminToken: TOKEN });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    const saved = await admin(env, cookie, "POST", "settings", {
      settings: { greeting: "Välkommen!", colors: { primary: "#112233" }, suggestions: ["En", " ", "Två"] },
      panel: { extra: "Vi har stängt vecka 29.", skipPaths: ["https://sandside.se/om-oss/"] },
    });
    expect(saved.status).toBe(200);
    const widget = (await (await worker.fetch(new Request(`${BASE}/api/k/sandside/status`), env, ctx)).json()) as Record<string, unknown>;
    // Hälsningen nämner inte AI, så meningen om att det är en AI läggs till först.
    expect(widget).toMatchObject({ greeting: "Jag är en AI-assistent. Välkommen!", suggestions: ["En", "Två"], colors: { primary: "#112233" } });
    expect(JSON.parse(data.get("k:sandside:panel")!)).toMatchObject({ extra: "Vi har stängt vecka 29.", skipPaths: ["/om-oss/"] });
    expect(JSON.parse(data.get("k:sandside:knowledge")!).doc).toContain("Vi har stängt vecka 29.");
  });

  it("stoppar ogiltiga färger och länkar", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    expect((await admin(env, cookie, "POST", "settings", { settings: { colors: { primary: "red;} body{display:none" } } })).status).toBe(400);
    expect((await admin(env, cookie, "POST", "settings", { settings: { bookingUrl: "javascript:alert(1)" } })).status).toBe(400);
    expect((await admin(env, cookie, "POST", "settings", { settings: { name: "" } })).status).toBe(400);
  });

  it("kan byta inloggningskod: den gamla slutar gälla, den nya fungerar", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN });
    const first = await login(env, { kund: "sandside", kod: CODE });
    const second = await login(env, { kund: "sandside", kod: CODE });
    const response = await admin(env, first.cookie, "POST", "code");
    const { code } = (await response.json()) as { code: string };
    expect(code).toMatch(/^([a-z2-9]{4}-){4}[a-z2-9]{4}$/);
    // Den som bytte koden får en ny kaka och är kvar. Den andra inloggningen kastas ut.
    const renewed = (response.headers.get("Set-Cookie") ?? "").split(";")[0]!;
    expect((await admin(env, renewed, "GET", "status")).status).toBe(200);
    expect((await admin(env, second.cookie, "GET", "status")).status).toBe(401);
    expect((await login(env, { kund: "sandside", kod: CODE })).status).toBe(401);
    expect((await login(env, { kund: "sandside", kod: code })).status).toBe(200);
    // Med bara koden: den gamla hittas inte längre, den nya gör det.
    expect((await login(env, { kod: CODE })).status).toBe(401);
    expect((await login(env, { kod: code })).body).toMatchObject({ role: "customer", kund: "sandside" });
  });
});

describe("API-nyckeln i adminpanelen", () => {
  function anthropic(status: number) {
    const calls: { url: string; key: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), key: new Headers(init?.headers).get("x-api-key") });
      return new Response("{}", { status });
    });
    return calls;
  }

  it("testar nyckeln, sparar den krypterad och visar bara slutet", async () => {
    const calls = anthropic(200);
    const { env, data } = await fakeEnv({ adminToken: TOKEN });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    const saved = await admin(env, cookie, "POST", "key", { key: `  ${VALID_KEY}  ` });
    expect(saved.status).toBe(200);
    expect(calls).toEqual([{ url: "https://api.anthropic.com/v1/models?limit=1", key: VALID_KEY }]);

    // Nyckeln finns ingenstans i klartext: varken i lagringen eller i något svar.
    expect([...data.values()].join("\n")).not.toContain(VALID_KEY);
    const statusText = await (await admin(env, cookie, "GET", "status")).text();
    expect(statusText).not.toContain(VALID_KEY);
    expect(JSON.parse(statusText)).toMatchObject({ hasApiKey: true, apiKey: { own: true, hint: "WXYZ", broken: false, shared: false } });
  });

  it("sparar inte en nyckel som Anthropic underkänner eller som inte går att kontrollera", async () => {
    const { env, data } = await fakeEnv({ adminToken: TOKEN });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    anthropic(401);
    expect((await admin(env, cookie, "POST", "key", { key: VALID_KEY })).status).toBe(400);
    anthropic(500);
    expect((await admin(env, cookie, "POST", "key", { key: VALID_KEY })).status).toBe(502);
    const calls = anthropic(200);
    expect((await admin(env, cookie, "POST", "key", { key: "inte-en-nyckel" })).status).toBe(400);
    expect(calls).toHaveLength(0);
    expect(JSON.parse(data.get("kund:sandside")!).apiKey).toBeUndefined();
  });

  it("går att ta bort, och en nyckel blir oanvändbar om serverns hemlighet byts", async () => {
    anthropic(200);
    const { env } = await fakeEnv({ adminToken: TOKEN });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    await admin(env, cookie, "POST", "key", { key: VALID_KEY });

    const other = { ...env, ADMIN_TOKEN: "ett-helt-annat-losenord" } as Env;
    const status = await worker.fetch(new Request(`${BASE}/api/admin/status?kund=sandside`, { headers: { Authorization: "Bearer ett-helt-annat-losenord" } }), other, ctx);
    expect(await status.json()).toMatchObject({ hasApiKey: false, apiKey: { own: true, broken: true } });

    expect((await admin(env, cookie, "DELETE", "key")).status).toBe(200);
    expect(await (await admin(env, cookie, "GET", "status")).json()).toMatchObject({ hasApiKey: false, apiKey: { own: false } });
  });
});

describe("serverägaren i adminpanelen", () => {
  it("skapar en ny kund som får en egen kod och en egen chatt", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN, tenant: false });
    const owner = await login(env, { kod: TOKEN });
    const created = await admin(env, owner.cookie, "POST", "kunder", { id: "salong-anna", name: "Salong Anna", siteUrl: "https://www.salonganna.example/start", phone: "010-123", email: "hej@salonganna.example" });
    expect(created.status).toBe(200);
    const { code } = (await created.json()) as { code: string };

    const customer = await login(env, { kund: "salong-anna", kod: code });
    expect(customer.status).toBe(200);
    const widget = await worker.fetch(new Request(`${BASE}/api/k/salong-anna/status`, { headers: { Origin: "https://salonganna.example" } }), env, ctx);
    expect(await widget.json()).toMatchObject({ name: "Salong Anna", ready: false });
    expect(widget.headers.get("Access-Control-Allow-Origin")).toBe("https://salonganna.example");

    // Samma id går inte att använda två gånger, och ogiltiga id:n stoppas.
    expect((await admin(env, owner.cookie, "POST", "kunder", { id: "salong-anna", name: "X", siteUrl: "https://x.example", phone: "", email: "" })).status).toBe(409);
    expect((await admin(env, owner.cookie, "POST", "kunder", { id: "Inte Giltigt", name: "X", siteUrl: "https://x.example", phone: "", email: "" })).status).toBe(400);
    expect((await admin(env, owner.cookie, "POST", "kunder", { id: "admin", name: "X", siteUrl: "https://x.example", phone: "", email: "" })).status).toBe(400);
  });

  it("skapar Sandside från mallen", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN, tenant: false });
    const owner = await login(env, { kod: TOKEN });
    expect((await admin(env, owner.cookie, "POST", "kunder", { mall: "sandside", id: "kund2" })).status).toBe(200);
    const config = (await (await admin(env, owner.cookie, "GET", "config?kund=kund2")).json()) as { config: typeof CONFIG };
    expect(config.config).toMatchObject({ name: "Sandside", label: "företaget", phone: CONFIG.phone });
    expect(config.config.extraSources.map((s) => s.id)).toEqual(["sidfot"]);
  });

  it("kan ändra hela inställningsfilen, men inte spara en trasig", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN });
    const owner = await login(env, { kod: TOKEN });
    const { config } = (await (await admin(env, owner.cookie, "GET", "config?kund=sandside")).json()) as { config: typeof CONFIG };
    expect((await admin(env, owner.cookie, "POST", "config?kund=sandside", { config: { ...config, label: "skolan", id: "annat-id" } })).status).toBe(200);
    const after = (await (await admin(env, owner.cookie, "GET", "config?kund=sandside")).json()) as { config: typeof CONFIG };
    expect(after.config).toMatchObject({ label: "skolan", id: "sandside" });
    expect((await admin(env, owner.cookie, "POST", "config?kund=sandside", { config: { ...config, siteUrl: "inte en adress" } })).status).toBe(400);
    expect((await admin(env, owner.cookie, "POST", "config?kund=sandside", { config: { ...config, limits: { ...config.limits, maxPages: 5000 } } })).status).toBe(400);
  });

  it("tar bort en kund och allt som hör till den", async () => {
    const { env, data } = await fakeEnv({ adminToken: TOKEN });
    const owner = await login(env, { kod: TOKEN });
    expect((await admin(env, owner.cookie, "DELETE", "kunder?kund=sandside")).status).toBe(200);
    expect([...data.keys()].filter((k) => k !== "kunder")).toEqual([]);
    expect((await worker.fetch(new Request(`${BASE}/api/k/sandside/status`), env, ctx)).status).toBe(404);
  });
});

describe("övriga adresser", () => {
  it("lämnas till de statiska filerna", async () => {
    const response = await worker.fetch(new Request(`${BASE}/widget.js`), (await fakeEnv()).env, ctx);
    expect(await response.text()).toBe("fil");
  });
});

describe("frågetestet i adminpanelen", () => {
  /** Låtsas vara Anthropic: varje uppgift i testet får ett förutsägbart svar. */
  function anthropicForTest() {
    const tasks: string[] = [];
    let counter = 0;
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      const task = body.messages[0]!.content;
      tasks.push(task);
      let text: string;
      if (task.includes("Dela in")) text = "Priser | 50\nKurser | 30\nBokning | 20";
      else if (task.includes("olika frågor")) {
        const wanted = Number(/Skriv (\d+) olika/.exec(task)![1]);
        text = Array.from({ length: wanted }, () => `Fråga ${++counter}?`).join("\n");
      } else if (task.includes("Avgör")) {
        const count = (task.split("<fragor>")[1]!.match(/^\d+\. /gm) ?? []).length;
        text = Array.from({ length: count }, (_, i) => (i === 0 ? `${i + 1} | nej | priset saknas` : `${i + 1} | ja`)).join("\n");
      } else text = "Priser | Vad kostar en extra lektion? | 1";
      return new Response(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5-5",
          content: [{ type: "text", text }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    return tasks;
  }

  interface TestBody {
    test: { phase: string; form: { id: string; text: string; state: string }[]; questions: unknown[]; error?: string; errorDetail?: string };
    answers: { id: string; question: string; answer: string }[];
  }

  it("körs steg för steg, och kundens svar blir en del av chattens kunskap", async () => {
    const { env, data } = await fakeEnv({ adminToken: TOKEN, sharedKey: "x" });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    const tasks = anthropicForTest();

    expect(((await (await admin(env, cookie, "GET", "fragetest")).json()) as TestBody).test).toBeNull();
    expect((await admin(env, cookie, "POST", "fragetest/start")).status).toBe(200);
    let test: TestBody["test"] = { phase: "plan", form: [], questions: [] };
    for (let i = 0; i < 40 && test.phase !== "done"; i++) {
      const response = await admin(env, cookie, "POST", "fragetest/steg");
      expect(response.status).toBe(200);
      test = ((await response.json()) as TestBody).test;
      expect(test.error).toBeUndefined();
    }
    expect(test.phase).toBe("done");
    expect(test.questions).toHaveLength(500);
    expect(test.form).toEqual([expect.objectContaining({ id: "f1", text: "Vad kostar en extra lektion?", state: "open" })]);
    // Inga riktiga besökares frågor följer med, bara de påhittade.
    expect(tasks.every((t) => !t.includes("Vad kostar det?"))).toBe(true);

    const saved = await admin(env, cookie, "POST", "fragetest/svar", { svar: [{ id: "f1", text: "  En extra lektion kostar 955 kr.  " }] });
    expect(saved.status).toBe(200);
    const after = (await (await admin(env, cookie, "GET", "fragetest")).json()) as TestBody;
    expect(after.test.form[0]!.state).toBe("answered");
    expect(after.answers).toEqual([expect.objectContaining({ question: "Vad kostar en extra lektion?", answer: "En extra lektion kostar 955 kr." })]);
    expect(data.get("k:sandside:knowledge")).toContain("Svar: En extra lektion kostar 955 kr.");

    // Ett nytt svar på samma fråga ersätter det gamla.
    await admin(env, cookie, "POST", "fragetest/svar", { svar: [{ id: "f1", text: "Den kostar 1 000 kr." }] });
    const replaced = (await (await admin(env, cookie, "GET", "fragetest")).json()) as TestBody;
    expect(replaced.answers).toHaveLength(1);
    expect(replaced.answers[0]!.answer).toBe("Den kostar 1 000 kr.");

    // Tas svaret bort försvinner det ur kunskapen, och frågan blir öppen igen.
    expect((await admin(env, cookie, "DELETE", "svar?id=" + replaced.answers[0]!.id)).status).toBe(200);
    const removed = (await (await admin(env, cookie, "GET", "fragetest")).json()) as TestBody;
    expect(removed.answers).toEqual([]);
    expect(removed.test.form[0]!.state).toBe("open");
    expect(data.get("k:sandside:knowledge")).not.toContain("1 000 kr");
  });

  it("kan hoppa över frågor och säger ifrån om frågor som inte finns", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN, sharedKey: "x" });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    anthropicForTest();
    await admin(env, cookie, "POST", "fragetest/start");
    expect((await admin(env, cookie, "POST", "fragetest/svar", { svar: [{ id: "f1", text: "x" }] })).status).toBe(404);
    for (let i = 0; i < 40; i++) {
      const test = ((await (await admin(env, cookie, "POST", "fragetest/steg")).json()) as TestBody).test;
      if (test.phase === "done") break;
    }
    expect((await admin(env, cookie, "POST", "fragetest/svar", { svar: [{ id: "f99", text: "x" }] })).status).toBe(400);
    expect((await admin(env, cookie, "POST", "fragetest/svar", { svar: [{ id: "f1", text: "x".repeat(1501) }] })).status).toBe(400);
    expect((await admin(env, cookie, "POST", "fragetest/svar", { hoppa: ["f1"] })).status).toBe(200);
    const body = (await (await admin(env, cookie, "GET", "fragetest")).json()) as TestBody;
    expect(body.test.form[0]!.state).toBe("skipped");
    expect(body.answers).toEqual([]);
  });

  it("kräver API-nyckel och inläst hemsida, och får startas högst tre gånger per dag", async () => {
    const noKey = await fakeEnv({ adminToken: TOKEN });
    const first = await login(noKey.env, { kund: "sandside", kod: CODE });
    expect((await admin(noKey.env, first.cookie, "POST", "fragetest/start")).status).toBe(409);

    clearKnowledgeCache();
    const notRead = await fakeEnv({ adminToken: TOKEN, sharedKey: "x", sources: 1 });
    const second = await login(notRead.env, { kund: "sandside", kod: CODE });
    expect((await admin(notRead.env, second.cookie, "POST", "fragetest/start")).status).toBe(409);

    clearKnowledgeCache();
    const { env } = await fakeEnv({ adminToken: TOKEN, sharedKey: "x" });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    for (let i = 0; i < 3; i++) expect((await admin(env, cookie, "POST", "fragetest/start")).status).toBe(200);
    const limited = await admin(env, cookie, "POST", "fragetest/start");
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { error: string }).error).toMatch(/högst 3/);
  });

  it("visar ett begripligt fel när AI:n inte svarar, men aldrig det tekniska felet", async () => {
    const { env } = await fakeEnv({ adminToken: TOKEN, sharedKey: "x" });
    const { cookie } = await login(env, { kund: "sandside", kod: CODE });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "hemlig detalj" } }), { status: 401, headers: { "Content-Type": "application/json" } }));
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => void logs.push(String(line)));
    try {
      await admin(env, cookie, "POST", "fragetest/start");
      const step = (await (await admin(env, cookie, "POST", "fragetest/steg")).json()) as TestBody;
      expect(step.test.error).toBe("AI:n svarade inte just nu. Försök igen om en stund.");
      expect(step.test.errorDetail).toBeUndefined();
      const status = (await (await admin(env, cookie, "GET", "fragetest")).json()) as TestBody;
      expect(JSON.stringify(status)).not.toContain("hemlig detalj");
      expect(logs.join("\n")).toContain('"event":"fragetest"');
    } finally {
      spy.mockRestore();
    }
  });
});
