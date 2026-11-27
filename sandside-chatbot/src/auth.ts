/**
 * Inloggning till adminpanelen och skyddad lagring av kundernas API-nycklar.
 *
 * - Inloggningskoder är långa och slumpade. Servern sparar bara ett fingeravtryck (SHA-256) av dem.
 * - Efter inloggning får webbläsaren en signerad kaka som gäller i tolv timmar.
 * - API-nycklar sparas krypterade (AES-GCM). De visas aldrig igen, bara de fyra sista tecknen.
 *
 * Allt bygger på serverns hemlighet ADMIN_TOKEN. Byts den måste kunderna logga in på nytt
 * och lägga in sina API-nycklar igen.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const SESSION_HOURS = 12;
export const COOKIE_NAME = "chatt_admin";

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

/** Jämför två texter utan att avslöja var de skiljer sig. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Utan tecken som är lätta att förväxla (0/o, 1/l/i).
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** En ny inloggningskod, till exempel "k7mp-x2qd-9vhn-r4ta-w8ce". */
export function generateCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(40));
  let code = "";
  // Byte som skulle ge en sned fördelning hoppas över.
  const limit = 256 - (256 % CODE_ALPHABET.length);
  for (const b of bytes) {
    if (b >= limit || code.length === 20) continue;
    code += CODE_ALPHABET[b % CODE_ALPHABET.length];
  }
  while (code.length < 20) code += CODE_ALPHABET[crypto.getRandomValues(new Uint8Array(1))[0]! % CODE_ALPHABET.length];
  return code.match(/.{4}/g)!.join("-");
}

/** Koden får skrivas med eller utan bindestreck, mellanslag och stora bokstäver. */
export function normalizeCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function hashCode(code: string): Promise<string> {
  return sha256Hex(`kod|${normalizeCode(code)}`);
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(`session|${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export interface Session {
  role: "owner" | "customer";
  /** Kundens id. Tomt för ägaren. */
  tenant: string;
  /** Början av kodens fingeravtryck. När koden byts slutar gamla inloggningar att gälla. */
  mark: string;
  /** När inloggningen går ut (millisekunder). */
  expires: number;
}

export async function signSession(session: Session, secret: string): Promise<string> {
  const payload = toBase64Url(encoder.encode(JSON.stringify(session)));
  const signature = toHex(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(payload)));
  return `${payload}.${signature}`;
}

export async function readSession(token: string, secret: string, now: number): Promise<Session | null> {
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = toHex(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(payload)));
  if (!safeEqual(signature, expected)) return null;
  try {
    const session = JSON.parse(decoder.decode(fromBase64Url(payload))) as Session;
    if ((session.role !== "owner" && session.role !== "customer") || typeof session.expires !== "number" || session.expires < now) return null;
    return session;
  } catch {
    return null;
  }
}

async function aesKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.digest("SHA-256", encoder.encode(`api-nyckel|${secret}`));
  return crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Krypterar en API-nyckel innan den sparas. */
export async function encryptSecret(plain: string, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), encoder.encode(plain)));
  const joined = new Uint8Array(iv.length + cipher.length);
  joined.set(iv);
  joined.set(cipher, iv.length);
  return toBase64Url(joined);
}

/** Ger null om texten inte går att låsa upp, till exempel om serverns hemlighet har bytts. */
export async function decryptSecret(stored: string, secret: string): Promise<string | null> {
  try {
    const joined = fromBase64Url(stored);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: joined.slice(0, 12) }, await aesKey(secret), joined.slice(12));
    return decoder.decode(plain);
  } catch {
    return null;
  }
}

export function readCookie(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

export function sessionCookie(value: string, secure: boolean, maxAgeSeconds: number): string {
  return `${COOKIE_NAME}=${value}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}
