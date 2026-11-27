/**
 * Chattflödet: kontrollera indata, stoppa känsliga uppgifter, fråga AI-modellen
 * och kontrollera svaret innan det visas.
 */
import { checkReply, containsSensitiveData, replies, type GuardReason } from "./guardrails";
import type { Knowledge } from "./knowledge";
import { buildKnowledgeBlock, buildSystemPrompt, buildUserTurn, stockholmDate, swedishDate } from "./prompt";
import type { ChatMessage, CustomerConfig, ModelClient, Usage } from "./types";

export interface ChatResult {
  reply: string;
  /** Varför svaret ersattes av ett standardsvar, om det gjordes. */
  guard?: GuardReason;
  /** Vad kontrollen reagerade på. Loggas, men visas aldrig för besökaren. */
  guardDetail?: string;
  usage?: Usage;
}

/** Kontrollerar formatet på samtalet som webbläsaren skickar. Returnerar ett felmeddelande om något är fel. */
export function validateMessages(input: unknown, config: CustomerConfig): ChatMessage[] | string {
  const { maxHistory, maxMessageChars } = config.limits;
  if (!Array.isArray(input) || input.length === 0) return "Meddelanden saknas.";
  if (input.length > maxHistory) return "Samtalet har blivit för långt. Börja om för att fortsätta.";
  const messages: ChatMessage[] = [];
  for (const [i, m] of input.entries()) {
    if (typeof m !== "object" || m === null) return "Ogiltigt meddelande.";
    const { role, content } = m as Record<string, unknown>;
    const expected = i % 2 === 0 ? "user" : "assistant";
    if (role !== expected || typeof content !== "string" || !content.trim()) return "Ogiltigt meddelande.";
    // Assistentens egna svar får vara längre än besökarens meddelanden.
    const limit = expected === "user" ? maxMessageChars : maxMessageChars * 6;
    if (content.length > limit) return `Meddelandet är för långt (högst ${maxMessageChars} tecken).`;
    messages.push({ role: expected, content: content.trim() });
  }
  if (messages.at(-1)!.role !== "user") return "Sista meddelandet måste komma från besökaren.";
  return messages;
}

export interface AnswerDeps {
  model: ModelClient;
  knowledge: Knowledge;
  config: CustomerConfig;
  now?: Date;
}

export async function answer(history: ChatMessage[], deps: AnswerDeps): Promise<ChatResult> {
  const { model, knowledge, config } = deps;
  const now = deps.now ?? new Date();
  const r = replies(config);

  // Känsliga uppgifter skickas aldrig vidare till AI-modellen.
  if (history.some((m) => m.role === "user" && containsSensitiveData(m.content))) {
    return { reply: r.sensitiveInput, guard: "sensitive_input" };
  }

  const question = history.at(-1)!.content;
  const messages: ChatMessage[] = [...history.slice(0, -1), { role: "user", content: buildUserTurn(question, swedishDate(now)) }];

  const response = await model.generate({
    system: buildSystemPrompt(config),
    knowledge: buildKnowledgeBlock(knowledge.doc),
    messages,
  });

  if (response.kind === "refusal") return { reply: r.refusal, guard: "refusal", usage: response.usage };

  const text = response.text.trim();
  if (!text) return { reply: r.error, usage: response.usage };

  const verdict = checkReply(text, { facts: knowledge.facts, config, todayMonthDay: stockholmDate(now).monthDay });
  if (!verdict.ok) {
    return { reply: verdict.replacement, guard: verdict.reason, guardDetail: verdict.detail, usage: response.usage };
  }
  return { reply: text, usage: response.usage };
}
