/**
 * Vilka ämnen besökarna frågar om, räknat utifrån orden i frågan.
 *
 * Bara antalet per ämne sparas, aldrig själva frågan. Biträdesavtalet lovar att samtalens
 * innehåll inte sparas, och ett ämne som "Priser och betalning" säger ingenting om vem som frågade.
 */

export interface Topic {
  id: string;
  label: string;
  /** Ord som visar ämnet. "kost*" betyder alla ord som börjar på "kost". Annars måste hela ordet stämma. */
  words: string[];
}

export const OTHER_TOPIC = "ovrigt";

export const TOPICS: Topic[] = [
  {
    id: "priser",
    label: "Priser och betalning",
    words: ["pris*", "kost*", "avgift*", "betal*", "kr", "kronor", "rabatt*", "billig*", "dyr", "dyrt", "dyra", "swish", "faktur*", "erbjudand*", "price*", "cost*", "pay*"],
  },
  {
    id: "bokning",
    label: "Bokning och lediga tider",
    words: ["boka*", "bokn*", "avbok*", "ombok*", "reserv*", "ledig*", "book*"],
  },
  {
    id: "tider",
    label: "Datum och öppettider",
    words: ["när", "datum*", "öppet*", "öppnar", "öppettid*", "stäng*", "start*", "börjar", "schema*", "vecka", "veckan", "helg*", "måndag*", "tisdag*", "onsdag*", "torsdag*", "fredag*", "lördag*", "söndag*", "klockan", "nästa", "when", "open*", "date*"],
  },
  {
    id: "kontakt",
    label: "Kontakt och hitta hit",
    words: ["telefon*", "ring", "ringa", "mejl*", "mail*", "epost", "kontakt*", "adress*", "ligger", "hitta", "parker*", "vägbeskriv*", "phone", "email", "address", "contact*"],
  },
  {
    id: "utbud",
    label: "Tjänster och erbjudande",
    words: ["kurs*", "utbild*", "tjänst*", "behandling*", "erbjuder", "course*", "chatt*", "chat*"],
  },
];

const LABELS = new Map(TOPICS.map((t) => [t.id, t.label]));

export function topicLabel(id: string): string {
  return LABELS.get(id) ?? "Övrigt";
}

/** Gör om texten till ord. Bindestreck tas bort, så att "e-post" blir "epost". */
function wordsIn(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/-/g, "")
    .split(/[^a-z0-9åäöéü]+/)
    .filter(Boolean);
}

function matches(word: string, pattern: string): boolean {
  return pattern.endsWith("*") ? word.startsWith(pattern.slice(0, -1)) : word === pattern;
}

/** Ämnena i en fråga, varje ämne en gång. Frågor utan känt ämne hamnar under "övrigt". */
export function topicsOf(text: string): string[] {
  const words = wordsIn(text);
  const found = TOPICS.filter((topic) => words.some((word) => topic.words.some((pattern) => matches(word, pattern)))).map((t) => t.id);
  return found.length ? found : [OTHER_TOPIC];
}

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** Ger förslagsknappens text om frågan är en av kundens förslag, annars null. */
export function matchSuggestion(text: string, suggestions: string[]): string | null {
  const wanted = normalize(text);
  return suggestions.find((s) => normalize(s) === wanted) ?? null;
}
