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

export const ADMIN_PASSWORD_MIN = 12;

/** 설정 안 됨 / 너무 짧음 → 로그인 자체를 막습니다 (짧은 비밀번호는 무차별 대입에 약함) */
export function adminConfigError(): string | null {
  const p = process.env.ADMIN_PASSWORD ?? "";
  if (!p) return "서버에 ADMIN_PASSWORD 환경변수가 설정되지 않았습니다.";
  if (p.length < ADMIN_PASSWORD_MIN) return `ADMIN_PASSWORD 는 ${ADMIN_PASSWORD_MIN}자 이상이어야 합니다. 환경변수를 바꾼 뒤 다시 배포하세요.`;
  return null;
}

export function isAdminConfigured(): boolean {
  return adminConfigError() === null;
}

/**
 * 로그인 실패 제한 (IP 별, 메모리) — 서버리스에서는 인스턴스마다 따로 세므로 '최선 노력' 방어입니다.
 * 10분에 5번 틀리면 그 IP 는 10분간 차단.
 */
export class LoginLimiter {
  private fails = new Map<string, number[]>();
  constructor(private max = 5, private windowMs = 10 * 60_000) {}
  private recent(ip: string, now: number) {
    const list = (this.fails.get(ip) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.fails.set(ip, list); else this.fails.delete(ip);
    return list;
  }
  blocked(ip: string, now = Date.now()): boolean {
    return this.recent(ip, now).length >= this.max;
  }
  fail(ip: string, now = Date.now()) {
    const list = this.recent(ip, now);
    list.push(now);
    this.fails.set(ip, list);
    if (this.fails.size > 10_000) this.fails.delete(this.fails.keys().next().value!); // 메모리 상한
  }
  reset(ip: string) {
    this.fails.delete(ip);
  }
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
