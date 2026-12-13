// /admin 입력 정규화·검증
import {
  AI_PROVIDERS, LICENSE_STATUSES, validateSlug, validateTenantUrl,
  type AiProvider, type LicenseStatus,
} from "@/lib/license";
import type { LicenseInput, LicensePatch } from "./store";

type Body = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function parseLicensePatch(body: Body, requireAll: boolean): { value?: LicensePatch; error?: string } {
  const out: LicensePatch = {};
  const has = (k: string) => requireAll || k in body;

  if (has("slug")) {
    const slug = s(body.slug).toLowerCase();
    const err = validateSlug(slug);
    if (err) return { error: err };
    out.slug = slug;
  }
  if (has("daycare_name")) {
    const v = s(body.daycare_name);
    if (!v) return { error: "원 이름을 입력하세요." };
    out.daycare_name = v.slice(0, 100);
  }
  if (has("license_key")) {
    const v = s(body.license_key);
    if (!/^[A-Za-z0-9-]{6,64}$/.test(v)) return { error: "라이선스 키는 영문·숫자·하이픈 6~64자여야 합니다." };
    out.license_key = v;
  }
  if (has("status")) {
    const v = s(body.status) || "active";
    if (!LICENSE_STATUSES.includes(v as LicenseStatus)) return { error: "status 값이 올바르지 않습니다." };
    out.status = v as LicenseStatus;
  }
  if (has("expires_at")) {
    const v = s(body.expires_at);
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return { error: "만료일은 YYYY-MM-DD 형식이어야 합니다." };
    out.expires_at = v || null;
  }
  if (has("tenant_supabase_url")) {
    const v = s(body.tenant_supabase_url).replace(/\/+$/, "");
    const err = validateTenantUrl(v);
    if (err) return { error: err };
    out.tenant_supabase_url = v;
  }
  if (has("tenant_supabase_anon_key")) {
    const v = s(body.tenant_supabase_anon_key);
    if (v.length < 20) return { error: "원 Supabase anon(public) key 를 입력하세요." };
    if (looksLikeServiceRole(v)) {
      return { error: "service_role 키는 등록할 수 없습니다. 반드시 anon(public) 키를 입력하세요." };
    }
    out.tenant_supabase_anon_key = v;
  }
  if (has("tenant_ai_provider")) {
    const v = s(body.tenant_ai_provider) || "gemini_free";
    if (!AI_PROVIDERS.includes(v as AiProvider)) return { error: "AI 제공자 값이 올바르지 않습니다." };
    out.tenant_ai_provider = v as AiProvider;
  }
  // 과금 필드는 생성 시에도 선택 항목
  if ("monthly_fee" in body) {
    const raw = typeof body.monthly_fee === "number" ? body.monthly_fee : Number(s(body.monthly_fee).replace(/[,원\s]/g, "") || 0);
    if (!Number.isInteger(raw) || raw < 0 || raw > 100_000_000) return { error: "월 요금은 0 이상의 정수(원)여야 합니다." };
    out.monthly_fee = raw;
  }
  if ("last_paid_at" in body) {
    const v = s(body.last_paid_at);
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return { error: "입금일은 YYYY-MM-DD 형식이어야 합니다." };
    out.last_paid_at = v || null;
  }
  if ("billing_memo" in body) {
    out.billing_memo = s(body.billing_memo).slice(0, 500) || null;
  }
  return { value: out };
}

export function parseLicenseInput(body: Body): { value?: LicenseInput; error?: string } {
  const r = parseLicensePatch(body, true);
  return r.error ? { error: r.error } : { value: r.value as LicenseInput };
}

/** 레거시 JWT 형식 키의 role 클레임 / 신규 sb_secret_ 접두사로 service 키 차단 */
export function looksLikeServiceRole(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  const parts = key.split(".");
  if (parts.length !== 3) return false;
  try {
    const json = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return json?.role === "service_role";
  } catch {
    return false;
  }
}
