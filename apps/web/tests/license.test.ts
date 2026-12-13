import { describe, expect, it } from "vitest";
import { evaluateLicense, extendExpiry, todayKst, validateSlug, validateTenantUrl, type DaycareLicense } from "@/lib/license";

const base: DaycareLicense = {
  id: "1", slug: "hanul", daycare_name: "하늘어린이집", license_key: "KM-HANUL-2026",
  status: "active", expires_at: "2026-12-31", tenant_supabase_url: "https://a.supabase.co",
  tenant_supabase_anon_key: "anon", tenant_ai_provider: "gemini_free", created_at: "",
};
const NOW = new Date("2026-12-13T03:00:00Z"); // KST 12:00

describe("evaluateLicense", () => {
  it("없는 원은 not_found", () => expect(evaluateLicense(null, NOW)).toEqual({ ok: false, reason: "not_found" }));
  it("active + 만료 전 → 허용", () => expect(evaluateLicense(base, NOW).ok).toBe(true));
  it("만료일 당일까지 허용", () => expect(evaluateLicense({ ...base, expires_at: "2026-12-13" }, NOW).ok).toBe(true));
  it("만료일이 지나면 expired", () => {
    const d = evaluateLicense({ ...base, expires_at: "2026-12-12" }, NOW);
    expect(d).toMatchObject({ ok: false, reason: "expired" });
  });
  it("suspended → 차단 (만료일과 무관)", () => {
    expect(evaluateLicense({ ...base, status: "suspended", expires_at: null }, NOW)).toMatchObject({ ok: false, reason: "suspended" });
  });
  it("trial 은 만료일까지 허용", () => {
    expect(evaluateLicense({ ...base, status: "trial" }, NOW).ok).toBe(true);
    expect(evaluateLicense({ ...base, status: "trial", expires_at: "2026-12-01" }, NOW).ok).toBe(false);
  });
  it("expires_at null 이면 무기한", () => expect(evaluateLicense({ ...base, expires_at: null }, NOW).ok).toBe(true));
  it("KST 날짜 경계: UTC 15:00 = KST 다음날", () => {
    expect(todayKst(new Date("2026-12-13T14:59:59Z"))).toBe("2026-12-13");
    expect(todayKst(new Date("2026-12-13T15:00:00Z"))).toBe("2026-12-14");
  });
});

describe("extendExpiry", () => {
  it("미래 만료일 기준 연장", () => expect(extendExpiry("2027-01-31", 1, NOW)).toBe("2027-02-28"));
  it("이미 만료되었으면 오늘 기준", () => expect(extendExpiry("2026-01-01", 12, NOW)).toBe("2027-12-13"));
  it("null 이면 오늘 기준", () => expect(extendExpiry(null, 1, NOW)).toBe("2027-01-13"));
});

describe("validators", () => {
  it("slug", () => {
    expect(validateSlug("hanul")).toBeNull();
    expect(validateSlug("sky-2")).toBeNull();
    expect(validateSlug("Hanul")).not.toBeNull();
    expect(validateSlug("admin")).not.toBeNull();
    expect(validateSlug("a")).not.toBeNull();
    expect(validateSlug("-abc")).not.toBeNull();
  });
  it("tenant url", () => {
    expect(validateTenantUrl("https://abcd.supabase.co")).toBeNull();
    expect(validateTenantUrl("http://localhost:54321")).toBeNull();
    expect(validateTenantUrl("http://evil.com")).not.toBeNull();
    expect(validateTenantUrl("nope")).not.toBeNull();
  });
});
