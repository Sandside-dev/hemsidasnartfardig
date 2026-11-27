/**
 * Skydd före och efter AI-modellen.
 *
 * Före: personnummer, kortnummer och lösenord stoppas och skickas aldrig vidare.
 * Efter: svar med belopp, datum, telefonnummer, e-postadresser eller länkar som inte
 * finns på webbplatsen ersätts av ett säkert standardsvar. Detsamma gäller svar som
 * påstår att något har bokats.
 */
import { amountsIn, datesIn, emailsIn, normalizeUrl, phonesIn, urlsIn, type Facts } from "./knowledge";
import type { CustomerConfig } from "./types";

export type GuardReason =
  | "sensitive_input"
  | "refusal"
  | "booking_claim"
  | "unknown_amount"
  | "unknown_date"
  | "unknown_contact"
  | "unknown_link";

/** Hälsningen ska alltid säga att besökaren pratar med en AI. Annars läggs en mening till först. */
export function withAiNotice(greeting: string): string {
  return /(^|[^a-zåäö])ai([^a-zåäö]|$)/i.test(greeting) ? greeting : `Jag är en AI-assistent. ${greeting}`;
}

export function contactLine(config: CustomerConfig): string {
  return `Kontakta ${config.name} på ${config.phone} eller ${config.email}.`;
}

export function replies(config: CustomerConfig) {
  const contact = contactLine(config);
  return {
    sensitiveInput:
      "Skriv inte personnummer, lösenord, BankID-uppgifter eller kortnummer här i chatten. Jag behöver dem inte och kan inte hantera dem. " +
      `Frågor om dina egna bokningar eller betalningar tar du direkt med ${config.label}. ${contact}`,
    bookingClaim:
      "Jag kan inte boka, avboka eller omboka något åt dig. " +
      (config.bookingUrl ? `Du bokar själv på ${config.bookingUrl} eller genom att kontakta ` : "Kontakta ") + `${config.label} på ${config.phone} eller ${config.email}.`,
    unverifiedFact: `Den uppgiften kan jag tyvärr inte bekräfta utifrån ${config.label}s information. ${contact}`,
    refusal: `Det kan jag tyvärr inte hjälpa till med här. ${contact}`,
    error: `Något gick fel och jag kan inte svara just nu. Försök igen om en stund, eller kontakta ${config.name} på ${config.phone} eller ${config.email}.`,
    off: `Chatten är avstängd just nu. ${contact}`,
    notReady: `Chatten håller på att starta och kan inte svara riktigt än. Försök igen om en stund. ${contact}`,
    busy: `Chatten har många frågor just nu. Försök igen om en stund. ${contact}`,
    dailyLimit: `Chatten har nått sin gräns för i dag. ${contact}`,
    visitorLimit: `Du har nått gränsen för antal frågor i chatten i dag. Vi hjälper dig gärna vidare direkt. ${contact}`,
  } as const;
}

/** Luhn-kontroll. Används för personnummer och kortnummer. */
function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

function looksLikePersonnummer(text: string): boolean {
  for (const m of text.matchAll(/(?<!\d)(?:19|20)?(\d{2})(\d{2})(\d{2})[-+ ]?(\d{4})(?!\d)/g)) {
    const month = Number(m[2]);
    const day = Number(m[3]);
    const validDay = (day >= 1 && day <= 31) || (day >= 61 && day <= 91); // 61–91 är samordningsnummer
    if (month >= 1 && month <= 12 && validDay && luhnValid(m[1]! + m[2]! + m[3]! + m[4]!)) return true;
  }
  return false;
}

function looksLikeCardNumber(text: string): boolean {
  for (const m of text.matchAll(/(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 13 && luhnValid(digits)) return true;
  }
  return false;
}

const CREDENTIAL_PATTERN = /(?:lösenord(?:et)?|password|pinkod|pin-kod|bankid-kod|säkerhetskod)\s*(?:är|=|:)\s*\S+/i;

/** Sant om meddelandet innehåller uppgifter som aldrig ska skickas vidare till AI-modellen. */
export function containsSensitiveData(text: string): boolean {
  return looksLikePersonnummer(text) || looksLikeCardNumber(text) || CREDENTIAL_PATTERN.test(text);
}

const BOOKING_CLAIM =
  /(?<![a-zåäö])(jag|vi)\s+har\s+(nu\s+)?(bokat|avbokat|ombokat|reserverat|registrerat|anmält)(?![a-zåäö])|(?<![a-zåäö])(bokningen|avbokningen|ombokningen|reservationen|anmälan)\s+är\s+(nu\s+)?(genomförd|klar|bekräftad|registrerad)(?![a-zåäö])|(?<![a-zåäö])(din|er|ditt)\s+(tid|lektion|kurs|plats|paket|köp)\s+är\s+(nu\s+)?(bokad|bokat|avbokad|reserverad|bekräftad|bekräftat)(?![a-zåäö])|\b(i|we)\s+have\s+(now\s+)?(booked|cancelled|canceled|reserved|registered)\b|\byour\s+(booking|reservation|lesson|course)\s+(is|has\s+been)\s+(now\s+)?(confirmed|booked|cancelled|canceled)\b/i;

export function claimsBooking(reply: string): boolean {
  return BOOKING_CLAIM.test(reply);
}

export type Verdict = { ok: true } | { ok: false; reason: GuardReason; detail: string; replacement: string };

export interface CheckContext {
  facts: Facts;
  config: CustomerConfig;
  /** Dagens datum som "MM-DD". Får alltid nämnas. */
  todayMonthDay: string;
}

/** Sista kontrollen innan svaret visas. */
export function checkReply(reply: string, context: CheckContext): Verdict {
  const { facts, config } = context;
  const r = replies(config);

  if (claimsBooking(reply)) return { ok: false, reason: "booking_claim", detail: "", replacement: r.bookingClaim };

  const numbers = new Set(facts.numbers);
  const badAmount = amountsIn(reply).find((n) => !numbers.has(n));
  if (badAmount) return { ok: false, reason: "unknown_amount", detail: badAmount, replacement: r.unverifiedFact };

  const dates = new Set([...facts.dates, context.todayMonthDay]);
  const badDate = datesIn(reply).find((d) => !dates.has(d));
  if (badDate) return { ok: false, reason: "unknown_date", detail: badDate, replacement: r.unverifiedFact };

  const phones = new Set([...facts.phones, ...phonesIn(config.phone)]);
  const badPhone = phonesIn(reply).find((p) => !phones.has(p));
  if (badPhone) return { ok: false, reason: "unknown_contact", detail: badPhone, replacement: r.unverifiedFact };

  const emails = new Set([...facts.emails, config.email.toLowerCase()]);
  const badEmail = emailsIn(reply).find((e) => !emails.has(e));
  if (badEmail) return { ok: false, reason: "unknown_contact", detail: badEmail, replacement: r.unverifiedFact };

  const urls = new Set([
    ...facts.urls,
    ...[config.siteUrl, config.bookingUrl, config.contactUrl, config.privacyUrl].filter(Boolean).map(normalizeUrl),
    ...config.allowedLinkHosts.map((host) => normalizeUrl(`https://${host}`)),
  ]);
  const badUrl = urlsIn(reply).find((u) => !urls.has(u));
  if (badUrl) return { ok: false, reason: "unknown_link", detail: badUrl, replacement: r.unverifiedFact };

  return { ok: true };
}
