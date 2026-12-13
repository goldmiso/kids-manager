import { describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DIRECTOR_SQL, MgmtError, configureAuth, createProject, generateDbPassword, getPublicKey, listOrganizations,
  refFromUrl, runSql, validatePat, validateDirector,
} from "@/lib/provision/supabaseMgmt";
import { summarizeBilling } from "@/lib/controlPlane/billing";
import { parseLicenseInput, parseLicensePatch } from "@/lib/controlPlane/adminInput";
import type { DaycareLicense } from "@/lib/license";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const PAT = "sbp_" + "a1".repeat(20);
const REF = "abcdefghijklmnopqrst";

describe("Supabase 관리 API (설치 마법사)", () => {
  it("토큰·ref 검증", () => {
    expect(validatePat(` ${PAT} `)).toBe(PAT);
    expect(() => validatePat("eyJhbGciOi")).toThrow(MgmtError);
    expect(refFromUrl(`https://${REF}.supabase.co/`)).toBe(REF);
    expect(refFromUrl("https://my-db.example.com")).toBeNull();
    expect(generateDbPassword()).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(generateDbPassword()).not.toBe(generateDbPassword());
  });

  it("조직 목록: slug 사용, 토큰은 Bearer 헤더", async () => {
    const f = vi.fn(async () => json(200, [{ id: "old", slug: "org-1", name: "하늘" }]));
    expect(await listOrganizations(PAT, f as unknown as typeof fetch)).toEqual([{ slug: "org-1", name: "하늘" }]);
    const [url, init] = (f.mock.calls[0] as unknown as [string, RequestInit]);
    expect(url).toBe("https://api.supabase.com/v1/organizations");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${PAT}`);
  });

  it("프로젝트 생성 본문: organization_slug + region_selection (deprecated 필드 미사용)", async () => {
    const f = vi.fn(async (_u: string, _i?: RequestInit) => json(201, { ref: REF, status: "COMING_UP" }));
    const r = await createProject(PAT, { organizationSlug: "org-1", name: "kids-manager-hanul", region: "ap-northeast-2", dbPass: "pw", siteUrl: "https://app/hanul" }, f as unknown as typeof fetch);
    expect(r).toEqual({ ref: REF, status: "COMING_UP" });
    const body = JSON.parse(String(f.mock.calls[0][1]!.body));
    expect(body).toEqual({
      name: "kids-manager-hanul", organization_slug: "org-1", db_pass: "pw",
      region_selection: { type: "specific", code: "ap-northeast-2" }, auth_site_url: "https://app/hanul",
    });
    await expect(createProject(PAT, { organizationSlug: "org-1", name: "x", region: "mars-1" as never, dbPass: "p" }, f as unknown as typeof fetch))
      .rejects.toMatchObject({ status: 400 });
  });

  it("공개 키: anon 우선, 없으면 publishable, secret 은 절대 반환 안 함, reveal 미사용", async () => {
    const keys = [
      { name: "service_role", type: "legacy", api_key: "eyJ.service" },
      { name: "default", type: "secret", api_key: "sb_secret_xx" },
      { name: "default", type: "publishable", api_key: "sb_publishable_yy" },
      { name: "anon", type: "legacy", api_key: "eyJ.anon" },
    ];
    const f = vi.fn(async (_u: string) => json(200, keys));
    expect(await getPublicKey(PAT, REF, f as unknown as typeof fetch)).toBe("eyJ.anon");
    expect(String(f.mock.calls[0][0])).not.toContain("reveal");
    const g = vi.fn(async () => json(200, keys.filter((k) => k.name !== "anon")));
    expect(await getPublicKey(PAT, REF, g as unknown as typeof fetch)).toBe("sb_publishable_yy");
    const h = vi.fn(async () => json(200, keys.slice(0, 2)));
    await expect(getPublicKey(PAT, REF, h as unknown as typeof fetch)).rejects.toBeInstanceOf(MgmtError);
  });

  it("SQL 실행·인증 설정 요청 형식", async () => {
    const f = vi.fn(async (_u: string, _i?: RequestInit) => json(200, []));
    await runSql(PAT, REF, "select 1", ["a"], f as unknown as typeof fetch);
    expect(String(f.mock.calls[0][0])).toBe(`https://api.supabase.com/v1/projects/${REF}/database/query`);
    expect(JSON.parse(String(f.mock.calls[0][1]!.body))).toEqual({ query: "select 1", parameters: ["a"] });
    await configureAuth(PAT, REF, "https://app.example/hanul", "https://app.example", f as unknown as typeof fetch);
    expect(f.mock.calls[1][1]!.method).toBe("PATCH");
    expect(JSON.parse(String(f.mock.calls[1][1]!.body))).toEqual({ site_url: "https://app.example/hanul", uri_allow_list: "https://app.example/**" });
  });

  it("오류 메시지: 401 토큰, 402 요금제, 429", async () => {
    await expect(listOrganizations(PAT, (async () => json(401, { message: "x" })) as unknown as typeof fetch)).rejects.toMatchObject({ status: 401 });
    const e = await createProject(PAT, { organizationSlug: "o", name: "n", region: "ap-northeast-2", dbPass: "p" },
      (async () => json(402, { message: "free project limit reached" })) as unknown as typeof fetch).catch((x) => x);
    expect(e.status).toBe(402);
    expect(e.message).toContain("free project limit");
    await expect(listOrganizations(PAT, (async () => json(429, {})) as unknown as typeof fetch)).rejects.toMatchObject({ status: 429 });
  });

  it("원장 입력 검증", () => {
    expect(validateDirector("", "")).toBeNull();
    expect(validateDirector(" 김원장 ", "Kim@Example.com")).toEqual({ name: "김원장", email: "Kim@Example.com" });
    expect(validateDirector("", "a@b.co")).toEqual({ name: "원장", email: "a@b.co" });
    expect(() => validateDirector("x", "not-an-email")).toThrow(MgmtError);
  });

  it("원장 사전 등록 SQL: 매개변수 바인딩, 재실행 시 이메일 갱신, 가입 완료 원장은 유지", async () => {
    const root = path.resolve(__dirname, "../../..");
    const db = new PGlite();
    await db.exec(`create role anon nologin; create role authenticated nologin;
      create schema auth; create table auth.users (id uuid primary key, email text);
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
      create schema storage; create table storage.buckets (id text primary key, name text, public boolean);
      create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);`);
    await db.exec(readFileSync(path.join(root, "supabase/tenant_init.sql"), "utf8"));

    await db.query(DIRECTOR_SQL, ["김원장", "Kim@X.com"]);
    await db.query(DIRECTOR_SQL, ["김원장", "kim2@x.com'); drop table staff_members; --"]);
    let rows = (await db.query("select name, role, email from staff_members")).rows;
    expect(rows).toEqual([{ name: "김원장", role: "director", email: "kim2@x.com'); drop table staff_members; --" }]);

    await db.query(DIRECTOR_SQL, ["박원장", "park@x.com"]);
    rows = (await db.query("select name, email from staff_members")).rows;
    expect(rows).toEqual([{ name: "박원장", email: "park@x.com" }]);

    const uid = "11111111-1111-1111-1111-111111111111";
    await db.query("insert into auth.users values ($1,'park@x.com')", [uid]);
    await db.query("update staff_members set user_id=$1", [uid]);
    await db.query(DIRECTOR_SQL, ["해커", "evil@x.com"]);
    rows = (await db.query("select name, email from staff_members")).rows;
    expect(rows).toEqual([{ name: "박원장", email: "park@x.com" }]);
  });
});

const L = (o: Partial<DaycareLicense>): DaycareLicense => ({
  id: o.slug ?? "x", slug: "x", daycare_name: "원", license_key: "KM-X-1", status: "active", expires_at: null,
  tenant_supabase_url: "https://a.supabase.co", tenant_supabase_anon_key: "anon", tenant_ai_provider: "gemini_free",
  created_at: "2026-01-01", ...o,
});

describe("월 과금 요약", () => {
  const NOW = new Date("2026-12-14T03:00:00Z"); // KST 12:00
  it("매출은 접속 가능한 활성 유료 원만, 만료 임박·만료 구분", () => {
    const s = summarizeBilling([
      L({ slug: "a", monthly_fee: 30000, expires_at: "2027-01-14" }),
      L({ slug: "b", monthly_fee: 50000, expires_at: "2026-12-20" }), // D-6
      L({ slug: "c", monthly_fee: 40000, expires_at: "2026-12-13" }), // 어제 만료
      L({ slug: "d", monthly_fee: 40000, status: "suspended", expires_at: "2026-11-01" }),
      L({ slug: "e", monthly_fee: 0, status: "trial", expires_at: "2026-12-14" }), // 오늘 만료 (D-0)
      L({ slug: "f", monthly_fee: 20000, expires_at: null }),
    ], NOW);
    expect(s.monthlyRevenue).toBe(100000);
    expect(s.payingCount).toBe(3);
    expect(s.expiringSoon.map((l) => l.slug)).toEqual(["e", "b"]);
    expect(s.overdue.map((l) => l.slug)).toEqual(["c"]);
  });

  it("요금 입력 검증", () => {
    expect(parseLicensePatch({ monthly_fee: "30,000원" }, false).value).toEqual({ monthly_fee: 30000 });
    expect(parseLicensePatch({ monthly_fee: -1 }, false).error).toContain("월 요금");
    expect(parseLicensePatch({ last_paid_at: "12/1" }, false).error).toContain("입금일");
    expect(parseLicensePatch({ billing_memo: "  " }, false).value).toEqual({ billing_memo: null });
    const full = parseLicenseInput({
      slug: "hanul", daycare_name: "하늘", license_key: "KM-HANUL-1", tenant_supabase_url: "https://a.supabase.co",
      tenant_supabase_anon_key: "x".repeat(30),
    });
    expect(full.error).toBeUndefined();
    expect(full.value).not.toHaveProperty("monthly_fee");
  });
});
