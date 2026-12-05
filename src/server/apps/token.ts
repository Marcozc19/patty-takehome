import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Short-lived app token (HMAC-signed, JWT-like). Minted by the platform page that embeds an app;
 * presented by the parent relay on every gateway call. The gateway trusts nothing else.
 *  sub   = the user whose permissions the app runs with (for "View as", the impersonated user)
 *  actor = the real signed-in user (audit trail)
 */
export type AppToken = { appId: number; versionId: number; tenantId: number; sub: number; actor: number; preview: boolean; exp: number };

const SECRET = process.env.APP_TOKEN_SECRET ?? "dev-only-app-token-secret-change-me";
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signAppToken(t: Omit<AppToken, "exp">, ttlSeconds = 60 * 60): string {
  const payload = b64(JSON.stringify({ ...t, exp: Math.floor(Date.now() / 1000) + ttlSeconds }));
  const sig = b64(createHmac("sha256", SECRET).update(payload).digest());
  return `${payload}.${sig}`;
}

export function verifyAppToken(token: string | null | undefined): AppToken | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", SECRET).update(payload).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const t = JSON.parse(Buffer.from(payload, "base64url").toString()) as AppToken;
  return t.exp > Date.now() / 1000 ? t : null;
}
