/**
 * Sätter ihop de inlästa sidorna till den text som chatten får som kunskap,
 * och plockar ut fakta (belopp, datum, telefonnummer med mera) som svaren kontrolleras mot.
 */
import type { SourceText } from "./types";

export interface ChatInfo {
  /** Falskt om kunden har skrivit "Chatten: AV" på Chattinfo-sidan. */
  on: boolean;
  /** Fri text från Chattinfo-sidan: svar och uppgifter som inte står på webbplatsen. */
  extra: string;
  /** Sökvägar som kunden har bett chatten att inte läsa ("Läs inte: /sida/"). */
  skipPaths: string[];
}

export const DEFAULT_CHAT_INFO: ChatInfo = { on: true, extra: "", skipPaths: [] };

/** Ett svar som kunden har skrivit i frågetestets formulär i adminpanelen. */
export interface SavedAnswer {
  id: string;
  question: string;
  answer: string;
  savedAt: string;
}

/** Kundens svar som text till kunskapen. De hamnar bland den extra informationen från företaget. */
export function answersText(answers: SavedAnswer[]): string {
  const rows = answers.filter((a) => a.question.trim() && a.answer.trim()).map((a) => `Fråga: ${a.question.trim()}\nSvar: ${a.answer.trim()}`);
  return rows.length ? `Frågor och svar som företaget har skrivit:\n\n${rows.join("\n\n")}` : "";
}

/** Tolkar texten på Chattinfo-sidan. */
export function parseChatInfo(text: string): ChatInfo {
  const info: ChatInfo = { on: true, extra: "", skipPaths: [] };
  const rest: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^[#\-\s]+/, "").trim();
    // Obs: \b fungerar inte efter å, ä och ö, därför en egen kontroll av ordslutet.
    const onOff = /^chatt(?:en|bot|boten|botten)?\s*(?:är)?\s*[:=]\s*(på|pa|av|on|off)(?![a-zåäö])/i.exec(line);
    if (onOff) {
      info.on = /^(på|pa|on)$/i.test(onOff[1]!);
      continue;
    }
    const skip = /^läs\s+inte\s*[:=]\s*(.+)$/i.exec(line);
    if (skip) {
      const path = normalizePath(skip[1]!);
      if (path) info.skipPaths.push(path);
      continue;
    }
    rest.push(raw);
  }
  info.extra = rest.join("\n").trim();
  return info;
}

/** Gör om en adress eller sökväg till formen "/sida/undersida/". */
export function normalizePath(input: string): string {
  let value = input.trim().replace(/\s+\(.*\)$/, "");
  try {
    if (/^https?:\/\//i.test(value)) value = new URL(value).pathname;
  } catch {
    return "";
  }
  value = value.split(/[?#]/)[0]!.trim().toLowerCase();
  if (!value) return "";
  if (!value.startsWith("/")) value = "/" + value;
  if (!value.endsWith("/")) value += "/";
  return value;
}

interface Section {
  lines: string[];
  key: string;
  hasHeading: boolean;
}

function splitSections(text: string): Section[] {
  const sections: Section[] = [];
  let current: string[] = [];
  const push = () => {
    if (!current.length) return;
    sections.push({
      lines: current,
      key: current.join("\n").toLowerCase().replace(/\s+/g, " "),
      hasHeading: current[0]!.startsWith("#"),
    });
    current = [];
  };
  for (const line of text.split("\n")) {
    if (line.startsWith("#")) push();
    current.push(line);
  }
  push();
  return sections;
}

/**
 * Avsnitt som står likadant på minst tre sidor (till exempel "Kommande kurser")
 * tas bort från sidorna och läggs en gång i en egen del.
 */
export function dedupeSections(sources: SourceText[], dedupeIds: Set<string>): { sources: SourceText[]; shared: string } {
  const counts = new Map<string, number>();
  const split = new Map<string, Section[]>();
  for (const s of sources) {
    if (!dedupeIds.has(s.id)) continue;
    const sections = splitSections(s.text);
    split.set(s.id, sections);
    for (const key of new Set(sections.filter((x) => x.hasHeading).map((x) => x.key))) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const shared: string[] = [];
  const seen = new Set<string>();
  const result = sources.map((s) => {
    const sections = split.get(s.id);
    if (!sections) return s;
    const kept: string[] = [];
    for (const section of sections) {
      if (section.hasHeading && (counts.get(section.key) ?? 0) >= 3) {
        if (!seen.has(section.key)) {
          seen.add(section.key);
          shared.push(...section.lines);
        }
      } else {
        kept.push(...section.lines);
      }
    }
    return { ...s, text: kept.join("\n") };
  });
  return { sources: result, shared: shared.join("\n") };
}

export interface Facts {
  /** Alla tal i kunskapen, utan mellanslag ("13500"). */
  numbers: string[];
  /** Alla datum i kunskapen som "MM-DD". */
  dates: string[];
  /** Telefonnummer som bara siffror ("0705420024"). */
  phones: string[];
  emails: string[];
  /** Webbadresser, normaliserade. */
  urls: string[];
}

export interface Knowledge {
  /** Texten som AI-modellen får. */
  doc: string;
  facts: Facts;
  /** När kunskapen senast byggdes om (ISO-tid). */
  builtAt: string;
  /** Hur många källor som ingår. */
  sourceCount: number;
  chatOn: boolean;
}

const NUMBER = /\d{1,3}(?:[  .]\d{3})+(?!\d)|\d+/g;

export function numbersIn(text: string): string[] {
  return [...text.matchAll(NUMBER)].map((m) => m[0].replace(/[  .]/g, "").replace(/^0+(?=\d)/, ""));
}

/** Belopp och procentsatser: tal som följs av kr, kronor, :-, SEK, % eller procent. */
export function amountsIn(text: string): string[] {
  const pattern = /(\d{1,3}(?:[  .]\d{3})+|\d+)(?:,\d{1,2})?\s*(?:kr\b|kronor\b|:-|sek\b|%|procent\b)/gi;
  return [...text.matchAll(pattern)].map((m) => m[1]!.replace(/[  .]/g, "").replace(/^0+(?=\d)/, ""));
}

const MONTHS: Record<string, number> = {
  januari: 1, jan: 1, january: 1, februari: 2, feb: 2, february: 2, mars: 3, mar: 3, march: 3, april: 4, apr: 4,
  maj: 5, may: 5, juni: 6, jun: 6, june: 6, juli: 7, jul: 7, july: 7, augusti: 8, aug: 8, august: 8,
  september: 9, sept: 9, sep: 9, oktober: 10, okt: 10, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};
const MONTH_NAMES = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");

function monthDay(month: number, day: number): string | undefined {
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Datum i texten som "MM-DD". Förstår "16 november", "November 16" och "2026-11-16".
 * Med `slash` tolkas även "16/11". Det används inte på svaren, eftersom till exempel
 * "Riskutbildning 1/2" annars skulle se ut som ett datum.
 */
export function datesIn(text: string, options: { slash?: boolean } = {}): string[] {
  const found: string[] = [];
  const add = (value: string | undefined) => {
    if (value) found.push(value);
  };
  for (const m of text.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})(?::e|st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_NAMES})\\b`, "gi"))) {
    add(monthDay(MONTHS[m[2]!.toLowerCase()]!, Number(m[1])));
  }
  for (const m of text.matchAll(new RegExp(`\\b(${MONTH_NAMES})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)`, "gi"))) {
    add(monthDay(MONTHS[m[1]!.toLowerCase()]!, Number(m[2])));
  }
  for (const m of text.matchAll(/(?<!\d)\d{4}-(\d{2})-(\d{2})(?!\d)/g)) add(monthDay(Number(m[1]), Number(m[2])));
  if (options.slash) {
    for (const m of text.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/g)) add(monthDay(Number(m[2]), Number(m[1])));
  }
  return found;
}

export function phonesIn(text: string): string[] {
  return [...text.matchAll(/(?<![\d+])(?:\+46|0)(?:[ -]?\d){7,11}(?!\d)/g)].map((m) => m[0].replace(/^\+46/, "0").replace(/\D/g, ""));
}

export function emailsIn(text: string): string[] {
  return [...text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((m) => m[0].toLowerCase());
}

export function normalizeUrl(url: string): string {
  const cleaned = url.replace(/[.,;:!?)\]]+$/, "");
  try {
    const u = new URL(cleaned);
    u.hash = "";
    const path = u.pathname.replace(/\/+$/, "");
    return `${u.protocol}//${u.host.toLowerCase().replace(/^www\./, "")}${path}${u.search}`;
  } catch {
    return cleaned.toLowerCase();
  }
}

export function urlsIn(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s<>"']+/g)].map((m) => normalizeUrl(m[0]));
}

export function extractFacts(doc: string): Facts {
  const unique = (values: string[]) => [...new Set(values)];
  return {
    numbers: unique(numbersIn(doc)),
    dates: unique(datesIn(doc, { slash: true })),
    phones: unique(phonesIn(doc)),
    emails: unique(emailsIn(doc)),
    urls: unique(urlsIn(doc)),
  };
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

export interface BuildInput {
  sources: SourceText[];
  /** Id:n för de källor där upprepade avsnitt ska tas bort. */
  dedupeIds: Set<string>;
  chatInfo: ChatInfo;
  staticNotes: string;
  now: Date;
}

/** Bygger kunskapstexten av alla inlästa källor. */
export function buildKnowledge(input: BuildInput): Knowledge {
  const usable = input.sources.filter((s) => s.text.trim());
  const { sources, shared } = dedupeSections(usable, input.dedupeIds);

  const parts: string[] = [];
  for (const s of sources) {
    if (!s.text.trim()) continue;
    parts.push(`<kalla titel="${escapeAttr(s.title)}" adress="${escapeAttr(s.url)}">\n${s.text.trim()}\n</kalla>`);
  }
  if (shared.trim()) {
    parts.push(`<kalla titel="Står på flera av webbplatsens sidor">\n${shared.trim()}\n</kalla>`);
  }
  if (input.staticNotes.trim()) {
    parts.push(`<kalla titel="Länkar och fasta uppgifter">\n${input.staticNotes.trim()}\n</kalla>`);
  }
  if (input.chatInfo.extra.trim()) {
    parts.push(
      `<extra_information_fran_foretaget>\n${input.chatInfo.extra.trim()}\n</extra_information_fran_foretaget>`,
    );
  }
  const doc = parts.join("\n\n");
  return {
    doc,
    facts: extractFacts(doc),
    builtAt: input.now.toISOString(),
    sourceCount: sources.filter((s) => s.text.trim()).length,
    chatOn: input.chatInfo.on,
  };
}

/** Rubriken på en sida: första rubrikraden, annars sökvägen. */
export function titleFromText(text: string, fallback: string): string {
  const heading = text.split("\n").find((l) => l.startsWith("# "));
  return heading ? heading.replace(/^#+\s*/, "").trim() : fallback;
}
