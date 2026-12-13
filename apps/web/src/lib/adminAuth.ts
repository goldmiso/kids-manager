// /admin 세션 쿠키 (HMAC 서명) — Web Crypto 사용 (Edge middleware / Node 공용)

export const ADMIN_COOKIE = "km_admin";
export const ADMIN_SESSION_SECONDS = 60 * 60 * 12; // 12시간

const enc = new TextEncoder();

function getSecret(): string | null {
  return process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD || null;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function isAdminConfigured(): boolean {
  return Boolean(process.env.ADMIN_PASSWORD);
}

/** 비밀번호 비교 (양쪽을 HMAC 한 뒤 상수시간 비교) */
export async function verifyAdminPassword(input: string): Promise<boolean> {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return false;
  const k = "km-admin-password-compare";
  return safeEqual(await hmacHex(k, input), await hmacHex(k, expected));
}

export async function createAdminToken(nowMs = Date.now()): Promise<string> {
  const secret = getSecret();
  if (!secret) throw new Error("ADMIN_PASSWORD 가 설정되지 않았습니다.");
  const exp = Math.floor(nowMs / 1000) + ADMIN_SESSION_SECONDS;
  return `${exp}.${await hmacHex(secret, `km-admin-v1:${exp}`)}`;
}

export async function verifyAdminToken(token: string | undefined, nowMs = Date.now()): Promise<boolean> {
  const secret = getSecret();
  if (!secret || !token) return false;
  const [expStr, sig] = token.split(".");
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || !sig || exp * 1000 < nowMs) return false;
  return safeEqual(sig, await hmacHex(secret, `km-admin-v1:${exp}`));
}
