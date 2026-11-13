export const AUTH_SECRET_MISSING_MESSAGE = "AUTH_SECRET 未配置。请在 .env 中设置安全随机密钥。";

export class AuthSecretMissingError extends Error {
  constructor() {
    super(AUTH_SECRET_MISSING_MESSAGE);
    this.name = "AuthSecretMissingError";
  }
}

export type TokenPurpose = "user" | "admin" | "setup" | "anon";

export function getAuthSecret(): string {
  const secret = process.env.AUTH_SECRET || process.env.SESSION_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (process.env.NODE_ENV === "development") return secret || "dev-session-secret";
  throw new AuthSecretMissingError();
}

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function importPurposeKey(purpose: TokenPurpose): Promise<CryptoKey> {
  const secret = getAuthSecret();
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const domain = await crypto.subtle.sign("HMAC", keyMaterial, encoder.encode(`purpose:${purpose}`));
  return crypto.subtle.importKey("raw", domain, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signToken(purpose: TokenPurpose, payload: string): Promise<string> {
  const key = await importPurposeKey(purpose);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${purpose}.${payload}.${toHex(sig)}`;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function secureCompare(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  return timingSafeEqualHex(ha, hb);
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toHex(digest);
}

export async function verifyToken(token: string | null | undefined, purpose: TokenPurpose): Promise<string | null> {
  if (!token) return null;
  const firstDot = token.indexOf(".");
  const lastDot = token.lastIndexOf(".");
  if (firstDot === -1 || lastDot === firstDot) return null;
  const tokenPurpose = token.slice(0, firstDot);
  const payload = token.slice(firstDot + 1, lastDot);
  const signature = token.slice(lastDot + 1);
  if (tokenPurpose !== purpose || !payload || !signature) return null;
  const expected = await signToken(purpose, payload);
  const expectedSig = expected.slice(expected.lastIndexOf(".") + 1);
  if (!timingSafeEqualHex(signature, expectedSig)) return null;
  return payload;
}
