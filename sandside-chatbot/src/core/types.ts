import type { ExtractOptions } from "./extract";

/** En källa som chatten läser sin kunskap från. */
export interface SourceDef {
  /** Unikt id, till exempel "sida:/paket-och-priser-korkort/" eller "kurser". */
  id: string;
  /** Rubrik som visas för AI-modellen. */
  title: string;
  /** Adressen som hämtas. */
  url: string;
  /** Adressen som besökare ska skickas till, om den skiljer sig från `url`. */
  publicUrl?: string;
  /**
   * - "html": en vanlig webbsida
   * - "wp-page": en WordPress-sida som hämtas via WordPress eget gränssnitt (används för Chattinfo)
   */
  kind: "html" | "wp-page";
  extract?: Omit<ExtractOptions, "baseUrl">;
  /** Sant för sidor som ingår i jämförelsen där avsnitt som upprepas på flera sidor bara tas med en gång. */
  dedupe?: boolean;
  /** Sant om det är i sin ordning att källan saknar text, till exempel en sidfot som inte finns på alla webbplatser. */
  optional?: boolean;
}

/** En hämtad och textomvandlad källa, så som den sparas. */
export interface SourceText {
  id: string;
  title: string;
  url: string;
  text: string;
  /** När innehållet senast ändrades (ISO-tid). */
  changedAt: string;
}

export interface WidgetConfig {
  greeting: string;
  suggestions: string[];
  /** Text under inmatningsfältet. */
  disclaimer: string;
  colors: { primary: string; primaryText: string; accent: string; accentText: string };
}

export interface CustomerConfig {
  id: string;
  name: string;
  /** Orten. Får vara tom. */
  city: string;
  /** Vad företaget är, med artikel: "en frisörsalong", "en bilverkstad", "ett företag". */
  kind: string;
  /** Hur företaget omtalas i bestämd form: "salongen", "verkstaden", "företaget". */
  label: string;
  /** Vad besökare brukar fråga om: "utbildningar, paket, priser, kursdatum och villkor". */
  topics: string;
  /** Egna regler till AI:n för just den här kunden, en per rad. Får vara tom. */
  extraRules: string;
  siteUrl: string;
  phone: string;
  email: string;
  /** Vart besökaren skickas för att boka och köpa. Får vara tom. */
  bookingUrl: string;
  contactUrl: string;
  privacyUrl: string;
  /** Webbplatser som får bädda in chatten. */
  allowedOrigins: string[];
  /** Webbplatser som chatten får länka till. */
  allowedLinkHosts: string[];
  /** Sitemap som listar sidorna som ska läsas. Tom betyder att servern letar upp den själv. */
  sitemapUrl: string;
  /** Sidor i sitemapen som inte ska läsas (sökvägar). */
  excludePaths: string[];
  /** Inställningar för hur sidorna på kundens webbplats läses. */
  pageExtract: Omit<ExtractOptions, "baseUrl">;
  /** Källor utöver sidorna i sitemapen. */
  extraSources: SourceDef[];
  /** Valfri WordPress-sida där kunden skriver extra information. Tom betyder att bara adminpanelen används. */
  chatInfoUrl: string;
  /** Fast text som alltid följer med, till exempel länkar som inte står på någon sida. */
  staticNotes: string;
  widget: WidgetConfig;
  limits: {
    /** Högsta antal meddelanden per dygn, totalt för alla besökare. */
    dailyMessages: number;
    /**
     * Högsta antal frågor per besökare och dag. Därefter hänvisas besökaren till kundens telefon och e-post.
     * 0 betyder ingen gräns. Saknas den gäller 20.
     */
    visitorDailyMessages?: number;
    maxMessageChars: number;
    /** Högsta antal meddelanden i ett samtal. */
    maxHistory: number;
    /** Så många sidor måste vara inlästa innan chatten svarar. */
    minSources: number;
    /** Högsta antal sidor som läses från webbplatsen. */
    maxPages: number;
    /** Högsta antal tecken i kunskapen. Mer text gör varje svar dyrare. */
    maxKnowledgeChars: number;
  };
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelRequest {
  /** Fasta regler. */
  system: string;
  /** Kunskapen från webbplatsen. Samma text mellan anrop, så att den kan cachas. */
  knowledge: string;
  messages: ChatMessage[];
}

export type ModelResponse = { kind: "text"; text: string; usage?: Usage } | { kind: "refusal"; usage?: Usage };

/** Det enda chatten behöver av AI-leverantören. Gör logiken testbar utan nätverk. */
export interface ModelClient {
  generate(request: ModelRequest): Promise<ModelResponse>;
}
