/**
 * Mallen för Sandside. Den används när kunden "sandside" skapas i adminpanelen.
 * Därefter sparas kundens inställningar på servern och ändras i panelen, inte här.
 *
 * Chatten läser Sandsides egen hemsida och svarar bara utifrån den.
 */
import type { CustomerConfig } from "./core/types";

const SITE = "https://sandside.se";

export const CONFIG: CustomerConfig = {
  id: "sandside",
  name: "Sandside",
  city: "Göteborg",
  kind: "ett företag",
  label: "företaget",
  topics: "chattbottar, vad vi gör, hur det går till och hur man kontaktar oss",
  extraRules: [
    "Svara bara utifrån det som står på Sandsides hemsida.",
    "Om priset inte står i kunskapen säger du att priset gås igenom på ett möte och hänvisar till kontaktuppgifterna.",
  ].join("\n"),
  siteUrl: SITE,
  phone: "072-453 80 42",
  email: "info@sandside.se",
  bookingUrl: "",
  contactUrl: `${SITE}/#kontakt`,
  privacyUrl: "",

  allowedOrigins: [SITE, "https://www.sandside.se"],
  allowedLinkHosts: ["sandside.se"],

  sitemapUrl: `${SITE}/sitemap.xml`,
  excludePaths: [],

  pageExtract: {
    region: "page",
    skipTags: ["form"],
    skipClassOrId: ["cookie", "cmplz"],
  },

  extraSources: [
    {
      id: "sidfot",
      title: "Kontaktuppgifter (webbplatsens sidfot)",
      url: `${SITE}/`,
      kind: "html",
      extract: { region: "footer", dropLines: ["^©"] },
    },
  ],

  // Extra information och av/på sköts i adminpanelen.
  chatInfoUrl: "",

  staticNotes: `Kontaktsidan på webbplatsen: ${SITE}/#kontakt`,

  widget: {
    greeting: "Hej! Jag är Sandsides AI-assistent. Fråga mig om våra chattbottar och hur vi jobbar.",
    suggestions: ["Vad gör Sandside?", "Hur går det till?", "Hur kontaktar jag er?"],
    disclaimer: "Svaren kommer från en AI och kan innehålla fel. Skriv inga personuppgifter.",
    colors: { primary: "#141210", primaryText: "#FFFFFF", accent: "#4a4a4a", accentText: "#FFFFFF" },
  },

  limits: {
    dailyMessages: 300,
    maxMessageChars: 600,
    maxHistory: 16,
    minSources: 2,
    maxPages: 40,
    maxKnowledgeChars: 90_000,
  },
};
