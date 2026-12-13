// 라이선스 판정 로직 (순수 함수 — 서버/테스트 공용)

export type LicenseStatus = "trial" | "active" | "suspended";
export type AiProvider = "gemini_free" | "groq" | "ollama";

export const AI_PROVIDERS: AiProvider[] = ["gemini_free", "groq", "ollama"];
export const LICENSE_STATUSES: LicenseStatus[] = ["trial", "active", "suspended"];

export interface DaycareLicense {
  id: string;
  slug: string;
  daycare_name: string;
  license_key: string;
  status: LicenseStatus;
  expires_at: string | null; // YYYY-MM-DD
  tenant_supabase_url: string;
  tenant_supabase_anon_key: string;
  tenant_ai_provider: AiProvider;
  created_at: string;
  // [Phase 4] 월 과금 관리 (브라우저/원에는 내려보내지 않음)
  monthly_fee?: number | null;
  last_paid_at?: string | null; // YYYY-MM-DD
  billing_memo?: string | null;
}

export type LicenseDenyReason = "not_found" | "suspended" | "expired";

export type LicenseDecision =
  | { ok: true; license: DaycareLicense }
  | { ok: false; reason: LicenseDenyReason; license?: DaycareLicense };

export const BLOCKED_MESSAGE = "서비스 이용 기간이 만료되었습니다. 관리자에게 문의하세요.";

/** 한국 시간(KST) 기준 오늘 날짜 YYYY-MM-DD */
export function todayKst(now: Date = new Date()): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * 접속 허용 여부 판정.
 * - suspended → 차단
 * - expires_at < 오늘(KST) → 차단 (만료일 당일까지는 사용 가능)
 * - active / trial → 허용 (trial 은 체험판으로 만료일까지 허용)
 */
export function evaluateLicense(
  license: DaycareLicense | null | undefined,
  now: Date = new Date(),
): LicenseDecision {
  if (!license) return { ok: false, reason: "not_found" };
  if (license.status !== "active" && license.status !== "trial") {
    return { ok: false, reason: "suspended", license };
  }
  if (license.expires_at && license.expires_at < todayKst(now)) {
    return { ok: false, reason: "expired", license };
  }
  return { ok: true, license };
}

/** 브라우저로 내려보내도 되는 공개 정보 (anon key 는 RLS 전제의 공개키) */
export interface PublicTenantInfo {
  slug: string;
  daycareName: string;
  status: LicenseStatus;
  expiresAt: string | null;
  aiProvider: AiProvider;
  tenant: { url: string; anonKey: string };
}

export function toPublicTenantInfo(l: DaycareLicense): PublicTenantInfo {
  return {
    slug: l.slug,
    daycareName: l.daycare_name,
    status: l.status,
    expiresAt: l.expires_at,
    aiProvider: l.tenant_ai_provider,
    tenant: { url: l.tenant_supabase_url, anonKey: l.tenant_supabase_anon_key },
  };
}

// ───────── 입력 검증 (admin) ─────────

export const RESERVED_SLUGS = new Set([
  "admin", "api", "_next", "static", "public", "samples", "login", "logout",
  "favicon.ico", "robots.txt", "sitemap.xml",
]);

export function validateSlug(slug: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) {
    return "slug 는 영문 소문자·숫자·하이픈 2~40자여야 합니다 (첫 글자는 영문/숫자).";
  }
  if (RESERVED_SLUGS.has(slug)) return `'${slug}' 는 예약어라 사용할 수 없습니다.`;
  return null;
}

export function validateTenantUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "Supabase URL 형식이 올바르지 않습니다.";
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) {
    return "Supabase URL 은 https:// 로 시작해야 합니다.";
  }
  return null;
}

export function suggestLicenseKey(slug: string, year = new Date().getFullYear()): string {
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `KM-${slug.toUpperCase().replace(/[^A-Z0-9]/g, "")}-${year}-${rand}`;
}

/** 만료일 연장: 기준일(만료일이 미래면 만료일, 아니면 오늘)에 개월 수 더하기 */
export function extendExpiry(current: string | null, months: number, now: Date = new Date()): string {
  const today = todayKst(now);
  const base = current && current > today ? current : today;
  const [y, m, d] = base.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}
