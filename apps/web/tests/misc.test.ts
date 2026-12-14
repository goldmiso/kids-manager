import { describe, expect, it, beforeEach } from "vitest";
import { parseStaffCsv, parseCsv } from "@/lib/csv";
import { THEMES, pickThemeForColor } from "@/lib/themes";
import { LoginLimiter, adminConfigError, createAdminToken, verifyAdminPassword, verifyAdminToken } from "@/lib/adminAuth";
import { looksLikeServiceRole, parseLicenseInput, parseLicensePatch } from "@/lib/controlPlane/adminInput";
import { FileLicenseStore, DuplicateError } from "@/lib/controlPlane/store";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

describe("교사 CSV", () => {
  it("BOM·따옴표·한글 헤더·역할 매핑", () => {
    const csv = '﻿이름,역할,반,이메일\r\n김하늘,원장,,DIRECTOR@Example.com\r\n"이, 바다",교사,햇살반,\r\n박숲,조리사,,\r\n';
    const r = parseStaffCsv(csv);
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      { name: "김하늘", role: "director", assigned_class: null, email: "director@example.com" },
      { name: "이, 바다", role: "teacher", assigned_class: "햇살반", email: null },
      { name: "박숲", role: "cook", assigned_class: null, email: null },
    ]);
  });
  it("오류 행 보고", () => {
    const r = parseStaffCsv("name,role,email\n,teacher,\n홍길동,사장,\n김,교사,bad-email\n");
    expect(r.rows).toEqual([]);
    expect(r.errors).toHaveLength(3);
  });
  it("이름 열 없으면 오류", () => expect(parseStaffCsv("a,b\n1,2").errors[0]).toContain("이름"));
  it("parseCsv 이스케이프 따옴표", () => expect(parseCsv('a,"b ""c"""\n')).toEqual([["a", 'b "c"']]));
});

describe("테마", () => {
  it("9종", () => expect(THEMES).toHaveLength(9));
  it("로고 색상 → 가까운 테마", () => {
    expect(pickThemeForColor("#e53935").id).toBe("strawberry");
    expect(pickThemeForColor("#43a047").id).toBe("forest");
    expect(pickThemeForColor("#1e88e5").id).toBe("ocean");
    expect(pickThemeForColor("#5d3a1a").id).toBe("cocoa");
    expect(pickThemeForColor("#888888").id).toBe("ocean"); // 무채색 → 기본
  });
});

describe("관리자 인증", () => {
  beforeEach(() => {
    process.env.ADMIN_PASSWORD = "pw-1234";
    delete process.env.ADMIN_SESSION_SECRET;
  });
  it("비밀번호 검증", async () => {
    expect(await verifyAdminPassword("pw-1234")).toBe(true);
    expect(await verifyAdminPassword("pw-12345")).toBe(false);
  });
  it("토큰 서명/만료/변조", async () => {
    const now = Date.now();
    const tok = await createAdminToken(now);
    expect(await verifyAdminToken(tok, now)).toBe(true);
    expect(await verifyAdminToken(tok, now + 13 * 3600 * 1000)).toBe(false);
    expect(await verifyAdminToken(tok.replace(/.$/, (c) => (c === "0" ? "1" : "0")), now)).toBe(false);
    const [exp, sig] = tok.split(".");
    expect(await verifyAdminToken(`${Number(exp) + 999999}.${sig}`, now)).toBe(false);
    process.env.ADMIN_PASSWORD = "changed";
    expect(await verifyAdminToken(tok, now)).toBe(false);
  });
  it("짧은 비밀번호는 설정 오류로 로그인 차단", () => {
    expect(adminConfigError()).toMatch(/12자 이상/);
    process.env.ADMIN_PASSWORD = "long-enough-pass";
    expect(adminConfigError()).toBeNull();
    delete process.env.ADMIN_PASSWORD;
    expect(adminConfigError()).toMatch(/설정되지 않았습니다/);
  });
  it("IP 별 실패 제한: 10분에 5번, 성공하면 초기화, 시간이 지나면 풀림", () => {
    const l = new LoginLimiter(5, 600_000);
    for (let i = 0; i < 4; i++) l.fail("1.1.1.1", 1000 + i);
    expect(l.blocked("1.1.1.1", 2000)).toBe(false);
    l.fail("1.1.1.1", 2000);
    expect(l.blocked("1.1.1.1", 2001)).toBe(true);
    expect(l.blocked("2.2.2.2", 2001)).toBe(false);
    expect(l.blocked("1.1.1.1", 1000 + 600_001)).toBe(false);
    l.fail("3.3.3.3", 0); l.reset("3.3.3.3");
    expect(l.blocked("3.3.3.3", 1)).toBe(false);
  });
});

describe("어드민 입력 검증", () => {
  const ok = {
    slug: "gckh", daycare_name: "초록나라어린이집", license_key: "KM-GCKH-2026", status: "active", expires_at: "2027-01-01",
    tenant_supabase_url: "https://abcd.supabase.co/", tenant_supabase_anon_key: "sb_publishable_abcdefghijklmnopqrstuvwxyz", tenant_ai_provider: "gemini_free",
  };
  it("정상 입력 정규화", () => {
    const r = parseLicenseInput(ok);
    expect(r.error).toBeUndefined();
    expect(r.value!.tenant_supabase_url).toBe("https://abcd.supabase.co");
  });
  it("service_role 키 거부 (JWT role / sb_secret_)", () => {
    const payload = Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url");
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`;
    expect(looksLikeServiceRole(jwt)).toBe(true);
    expect(looksLikeServiceRole("sb_secret_xxx")).toBe(true);
    const anon = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url")}.sig`;
    expect(looksLikeServiceRole(anon)).toBe(false);
    expect(parseLicenseInput({ ...ok, tenant_supabase_anon_key: jwt + "x".repeat(20) }).error).toContain("service_role");
  });
  it("부분 수정은 주어진 필드만", () => {
    expect(parseLicensePatch({ status: "suspended" }, false).value).toEqual({ status: "suspended" });
    expect(parseLicensePatch({ status: "deleted" }, false).error).toBeTruthy();
    expect(parseLicensePatch({ slug: "api" }, false).error).toBeTruthy();
  });
});

describe("FileLicenseStore (로컬 개발용)", () => {
  it("CRUD + 중복 방지", async () => {
    const s = new FileLicenseStore(path.join(mkdtempSync(path.join(tmpdir(), "km-")), "cp.json"));
    const input = {
      slug: "gckh", daycare_name: "초록나라", license_key: "KM-H-1", status: "active" as const, expires_at: null,
      tenant_supabase_url: "https://a.supabase.co", tenant_supabase_anon_key: "k", tenant_ai_provider: "gemini_free" as const,
    };
    const a = await s.create(input);
    expect((await s.getBySlug("gckh"))?.id).toBe(a.id);
    expect((await s.getByKey("KM-H-1"))?.id).toBe(a.id);
    await expect(s.create({ ...input, license_key: "other" })).rejects.toBeInstanceOf(DuplicateError);
    expect((await s.update(a.id, { status: "suspended" })).status).toBe("suspended");
    await s.remove(a.id);
    expect(await s.list()).toEqual([]);
  });
});
