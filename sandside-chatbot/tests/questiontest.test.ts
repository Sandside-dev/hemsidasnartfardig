import { describe, expect, it } from "vitest";
import { answersText } from "../src/core/knowledge";
import {
  MAX_FORM_QUESTIONS,
  MAX_STEPS,
  newTest,
  normalizeQuestion,
  parseForm,
  parseLines,
  parseTopics,
  parseVerdicts,
  progressOf,
  runStep,
  type TestState,
} from "../src/core/questiontest";
import type { ModelRequest, ModelResponse } from "../src/core/types";
import { fakeModel, memoryKv, TEST_CONFIG } from "./helpers";
import { loadAnswers, rebuild, saveAnswers } from "../src/refresh";

const NOW = new Date("2026-11-26T10:00:00Z");
const usage = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, cacheWriteTokens: 0 };

/** Låtsas-AI som gör varje uppgift i testet på ett förutsägbart sätt. */
function testModel(overrides: Partial<Record<"plan" | "write" | "check" | "summarize", (request: ModelRequest) => string>> = {}) {
  let counter = 0;
  return fakeModel((request): ModelResponse => {
    const task = request.messages[0]!.content;
    let text: string;
    if (task.includes("Dela in")) text = overrides.plan?.(request) ?? "Priser | 40\nBokning | 30\nKurser | 30";
    else if (task.includes("olika frågor")) {
      if (overrides.write) text = overrides.write(request);
      else {
        const wanted = Number(/Skriv (\d+) olika/.exec(task)![1]);
        text = Array.from({ length: wanted }, () => `Fråga nummer ${++counter}?`).join("\n");
      }
    } else if (task.includes("Avgör")) {
      if (overrides.check) text = overrides.check(request);
      else {
        const count = (task.split("<fragor>")[1]!.match(/^\d+\. /gm) ?? []).length;
        text = Array.from({ length: count }, (_, i) => (i % 3 === 0 ? `${i + 1} | nej | priset saknas` : `${i + 1} | ja`)).join("\n");
      }
    } else text = overrides.summarize?.(request) ?? "Priser | Vad kostar en extra lektion? | 1, 2, 3\nKurser | Har ni kvällskurser? | 4";
    return { kind: "text", text, usage };
  });
}

const deps = (model: ReturnType<typeof fakeModel>) => ({ model, knowledge: "<kunskap>\nPriser: 955 kr\n</kunskap>", config: TEST_CONFIG, now: NOW });

async function runAll(state: TestState, model: ReturnType<typeof fakeModel>): Promise<TestState> {
  let test = state;
  for (let i = 0; i < 100 && test.phase !== "done"; i++) {
    test = await runStep(test, deps(model));
    if (test.error) break;
  }
  return test;
}

describe("frågetestet", () => {
  it("skriver frågor, provar dem och gör ett formulär av det som saknas", async () => {
    const model = testModel();
    const test = await runAll(newTest(NOW, 30), model);

    expect(test.error).toBeUndefined();
    expect(test.phase).toBe("done");
    expect(test.finishedAt).toBe(NOW.toISOString());
    expect(test.topics.map((t) => t.name)).toEqual(["Priser", "Bokning", "Kurser"]);
    expect(test.questions).toHaveLength(30);
    expect(test.questions.every((q) => q.verdict)).toBe(true);
    expect(test.questions.filter((q) => q.verdict === "nej").length).toBeGreaterThan(0);
    expect(test.form).toEqual([
      { id: "f1", topic: "Priser", text: "Vad kostar en extra lektion?", covers: 3, state: "open" },
      { id: "f2", topic: "Kurser", text: "Har ni kvällskurser?", covers: 1, state: "open" },
    ]);
    expect(progressOf(test).share).toBe(1);
    // Användningen räknas ihop över alla steg.
    expect(test.usage.inputTokens).toBe(100 * model.requests.length);
  });

  it("använder samma regler och samma kunskap i alla steg, så att de kan cachas", async () => {
    const model = testModel();
    await runAll(newTest(NOW, 30), model);
    expect(new Set(model.requests.map((r) => r.system)).size).toBe(1);
    expect(new Set(model.requests.map((r) => r.knowledge)).size).toBe(1);
    expect(model.requests[0]!.system).toContain(TEST_CONFIG.name);
  });

  it("ber om fler frågor i omgångar och säger vilka som redan finns", async () => {
    const model = testModel({ plan: () => "Priser | 100\nBokning | 1\nKurser | 1" });
    const test = await runAll(newTest(NOW, 130), model);
    const writes = model.requests.filter((r) => r.messages[0]!.content.includes("olika frågor"));
    expect(writes.length).toBeGreaterThan(3);
    expect(writes[1]!.messages[0]!.content).toContain("De här frågorna finns redan");
    expect(test.questions.length).toBe(130);
  });

  it("tar bort frågor som redan finns, även med andra skiljetecken", async () => {
    const model = testModel({ write: () => "Vad kostar det?\nvad kostar det\nVAD KOSTAR DET!!\nHar ni halkbana?" });
    let test = newTest(NOW, 15);
    test = await runStep(test, deps(model));
    test = await runStep(test, deps(model));
    expect(test.questions.map((q) => q.text)).toEqual(["Vad kostar det?", "Har ni halkbana?"]);
  });

  it("räknar ett ämne som klart när AI:n inte hittar på fler frågor", async () => {
    let calls = 0;
    const model = testModel({ write: () => (calls++ === 0 ? "Vad kostar det?\nHar ni halkbana?" : "Vad kostar det?") });
    const test = await runAll(newTest(NOW, 15), model);
    expect(test.phase).toBe("done");
    expect(test.questions.map((q) => q.text)).toEqual(["Vad kostar det?", "Har ni halkbana?"]);
  });

  it("säger fel format när AI:n inte skriver några frågor alls", async () => {
    const model = testModel({ write: () => "" });
    let test = await runStep(newTest(NOW, 15), deps(model));
    test = await runStep(test, deps(model));
    expect(test.error).toMatch(/svarade inte|fel format/);
    expect(test.phase).toBe("write");
  });

  it("sparar felet och försöker samma steg igen när AI:n svarar i fel format", async () => {
    let bad = true;
    const model = testModel({ plan: () => (bad ? "Här är ämnena!" : "A | 50\nB | 30\nC | 20") });
    const failed = await runStep(newTest(NOW, 30), deps(model));
    expect(failed.phase).toBe("plan");
    expect(failed.error).toMatch(/fel format/);
    expect(failed.usage.inputTokens).toBe(100);
    bad = false;
    const next = await runStep(failed, deps(model));
    expect(next.error).toBeUndefined();
    expect(next.phase).toBe("write");
  });

  it("visar ett begripligt fel när AI:n inte svarar, men sparar det tekniska felet för loggen", async () => {
    const model = { generate: async () => Promise.reject(new Error("529 overloaded_error")) };
    const failed = await runStep(newTest(NOW, 30), { ...deps(fakeModel({ kind: "text", text: "" })), model });
    expect(failed.error).toBe("AI:n svarade inte just nu. Försök igen om en stund.");
    expect(failed.errorDetail).toContain("529");
  });

  it("gör om en kontrollomgång om många bedömningar saknas", async () => {
    let first = true;
    const model = testModel({
      check: (request) => {
        const count = (request.messages[0]!.content.split("<fragor>")[1]!.match(/^\d+\. /gm) ?? []).length;
        if (first) {
          first = false;
          return "1 | ja";
        }
        return Array.from({ length: count }, (_, i) => `${i + 1} | ja`).join("\n");
      },
    });
    let test = newTest(NOW, 15);
    for (let i = 0; i < 10 && test.phase !== "check"; i++) test = await runStep(test, deps(model));
    const failed = await runStep(test, deps(model));
    expect(failed.error).toMatch(/fel format/);
    expect(failed.questions.every((q) => q.verdict === undefined)).toBe(true);
    const done = await runAll(failed, model);
    expect(done.phase).toBe("done");
    expect(done.form).toEqual([]);
  });

  it("stoppar ett test som aldrig blir klart", async () => {
    const stuck = { ...newTest(NOW, 30), steps: MAX_STEPS };
    const model = testModel();
    const result = await runStep(stuck, deps(model));
    expect(result.error).toMatch(/för många steg/);
    expect(model.requests).toHaveLength(0);
  });

  it("ändrar inte testet som skickades in", async () => {
    const start = newTest(NOW, 30);
    const copy = structuredClone(start);
    await runStep(start, deps(testModel()));
    expect(start).toEqual(copy);
  });
});

describe("tolkning av AI:ns svar", () => {
  it("tar bort nummer och punkter före raderna", () => {
    expect(parseLines("1. Vad kostar det?\n- Har ni halkbana?\n\n• Öppet i dag?\nx")).toEqual(["Vad kostar det?", "Har ni halkbana?", "Öppet i dag?"]);
  });

  it("räknar om ämnenas andelar till rätt antal frågor", () => {
    const topics = parseTopics("Priser | 50 %\nBokning | 30\nKurser | 20\nPriser | 10", 500);
    expect(topics.map((t) => t.name)).toEqual(["Priser", "Bokning", "Kurser"]);
    expect(topics.reduce((sum, t) => sum + t.count, 0)).toBe(500);
    expect(parseTopics("bara text", 500)).toEqual([]);
  });

  it("läser bedömningarna och vad som saknas", () => {
    const verdicts = parseVerdicts("1 | ja\n2 | Nej | priset saknas\n3 | delvis\n4 | kanske\nskräp");
    expect(verdicts.get(1)).toEqual({ verdict: "ja" });
    expect(verdicts.get(2)).toEqual({ verdict: "nej", missing: "priset saknas" });
    expect(verdicts.get(3)).toEqual({ verdict: "delvis" });
    expect(verdicts.has(4)).toBe(false);
  });

  it("sorterar formuläret efter hur många frågor varje fråga täcker och tar bort dubbletter", () => {
    const form = parseForm("Kurser | Har ni kvällskurser? | 4\nPriser | Vad kostar en lektion? | 1, 2, 3, 99\nPriser | vad kostar en lektion | 5", 10);
    expect(form).toEqual([
      { topic: "Priser", text: "Vad kostar en lektion?", covers: 3 },
      { topic: "Kurser", text: "Har ni kvällskurser?", covers: 1 },
    ]);
    const many = Array.from({ length: 80 }, (_, i) => `Ämne | Fråga nummer ${i}? | ${i}`).join("\n");
    expect(parseForm(many, 100)).toHaveLength(MAX_FORM_QUESTIONS);
  });

  it("jämför frågor utan skiljetecken och stora bokstäver", () => {
    expect(normalizeQuestion("  Vad KOSTAR det?! ")).toBe("vad kostar det");
  });
});

describe("kundens svar i kunskapen", () => {
  it("blir frågor och svar bland den extra informationen", async () => {
    expect(answersText([])).toBe("");
    const kv = memoryKv();
    await saveAnswers(kv, [{ id: "a1", question: "Har ni kvällskurser?", answer: "Ja, på tisdagar.", savedAt: NOW.toISOString() }]);
    expect(await loadAnswers(kv)).toHaveLength(1);
    const knowledge = await rebuild({ kv, config: TEST_CONFIG, now: NOW });
    expect(knowledge.doc).toContain("<extra_information_fran_foretaget>");
    expect(knowledge.doc).toContain("Fråga: Har ni kvällskurser?\nSvar: Ja, på tisdagar.");
  });

  it("struntar i trasiga poster", async () => {
    const kv = memoryKv();
    await kv.put("svar", JSON.stringify([{ id: "a1", question: "Q", answer: "A", savedAt: "" }, { id: 2 }, null]));
    expect(await loadAnswers(kv)).toHaveLength(1);
    await kv.put("svar", "inte json");
    expect(await loadAnswers(kv)).toEqual([]);
  });
});
