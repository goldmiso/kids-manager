// supabase/*.sql 을 실제 Postgres(PGlite, WASM)에서 실행해 문법·멱등성·RLS 동작을 검증
// Supabase 의 auth / storage 스키마와 역할(anon, authenticated)은 최소 스텁으로 흉내냅니다.
import { describe, expect, it, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const CONTROL = readFileSync(path.join(root, "supabase/control_plane.sql"), "utf8");
const TENANT = readFileSync(path.join(root, "supabase/tenant_init.sql"), "utf8");

const SUPABASE_STUB = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create schema auth; grant usage on schema auth to anon, authenticated;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create schema storage; grant usage on schema storage to authenticated;
  create table storage.buckets (id text primary key, name text, public boolean);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  grant all on storage.objects to authenticated;
`;

const U1 = "11111111-1111-1111-1111-111111111111"; // 원장
const U2 = "22222222-2222-2222-2222-222222222222"; // 교사 (이메일 사전 등록)
const U3 = "33333333-3333-3333-3333-333333333333"; // 외부인 (가입만 함)

async function as(db: PGlite, uid: string | null, email: string | null, sql: string, params: unknown[] = []) {
  await db.exec("reset role");
  if (uid) {
    await db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)", [
      uid, JSON.stringify({ sub: uid, email, role: "authenticated" }),
    ]);
    await db.exec("set role authenticated");
  } else {
    await db.query("select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claims', '', false)");
    await db.exec("set role anon");
  }
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec("reset role");
  }
}

describe("control_plane.sql", () => {
  it("테이블 1개만 생성, anon/authenticated 접근 차단, slug 형식 검사", async () => {
    const db = new PGlite();
    await db.exec(SUPABASE_STUB);
    await db.exec(CONTROL);
    await db.exec(CONTROL); // 멱등성

    const tables = await db.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema='public'");
    expect(tables.rows.map((r) => r.table_name)).toEqual(["daycare_licenses"]);

    await db.query(`insert into daycare_licenses (slug, daycare_name, license_key, tenant_supabase_url, tenant_supabase_anon_key)
      values ('hanul','하늘','KM-HANUL-2026','https://a.supabase.co','anon')`);
    const row = await db.query<{ status: string; tenant_ai_provider: string }>("select status, tenant_ai_provider from daycare_licenses");
    expect(row.rows[0]).toEqual({ status: "active", tenant_ai_provider: "gemini_free" });

    await expect(db.query(`insert into daycare_licenses (slug, daycare_name, license_key, tenant_supabase_url, tenant_supabase_anon_key)
      values ('Bad Slug','x','KM-X','https://a','k')`)).rejects.toThrow(/slug_format/);
    await expect(db.query("update daycare_licenses set status='deleted'")).rejects.toThrow();

    await expect(as(db, null, null, "select * from daycare_licenses")).rejects.toThrow(/permission denied/);
    await expect(as(db, U1, "a@b.c", "select * from daycare_licenses")).rejects.toThrow(/permission denied/);
  });
});

describe("tenant_init.sql", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(SUPABASE_STUB);
    await db.exec(TENANT);
    await db.exec(TENANT); // 여러 번 실행해도 안전
    await db.query("insert into auth.users values ($1,'director@x.com'),($2,'teacher@x.com'),($3,'outsider@x.com')", [U1, U2, U3]);
  });

  it("스펙의 6개 업무 테이블 + 버킷 생성", async () => {
    const t = await db.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema='public' order by 1");
    expect(t.rows.map((r) => r.table_name)).toEqual([
      "content_queue", "daycare_profile", "doc_templates", "observation_logs", "purchase_records", "staff_members",
    ]);
    const b = await db.query("select id, public from storage.buckets");
    expect(b.rows).toEqual([{ id: "daycare-assets", public: false }]);
  });

  it("비로그인(anon)은 업무 테이블 접근 불가, 설정 상태만 조회 가능", async () => {
    await expect(as(db, null, null, "select * from daycare_profile")).rejects.toThrow(/permission denied/);
    const s = await as(db, null, null, "select public.km_setup_state() as s");
    expect(s.rows[0]).toEqual({ s: { schema_version: 1, director_claimed: false } });
  });

  it("원장 최초 등록 → 구성원만 읽기/쓰기, 외부인 차단", async () => {
    // 등록 전: 로그인만 한 사용자는 아무것도 못 봄
    await as(db, U1, "director@x.com", "insert into daycare_profile (name) values ('몰래')").catch(() => null);
    expect((await db.query("select * from daycare_profile")).rows).toHaveLength(0);

    await as(db, U1, "director@x.com", "select public.km_claim_director('김원장')");
    await expect(as(db, U3, "outsider@x.com", "select public.km_claim_director('해커')")).rejects.toThrow(/already claimed/);

    await as(db, U1, "director@x.com", "insert into daycare_profile (name) values ('하늘어린이집')");
    await as(db, U1, "director@x.com", "insert into staff_members (name, role, email) values ('이교사','teacher','Teacher@X.com')");
    expect((await as(db, U1, "director@x.com", "select name from daycare_profile")).rows).toEqual([{ name: "하늘어린이집" }]);

    // 외부인: 0행 / 쓰기 거부
    expect((await as(db, U3, "outsider@x.com", "select * from daycare_profile")).rows).toHaveLength(0);
    expect((await as(db, U3, "outsider@x.com", "select * from staff_members")).rows).toHaveLength(0);
    await expect(as(db, U3, "outsider@x.com", "insert into observation_logs (child_name, keywords) values ('a','b')"))
      .rejects.toThrow(/row-level security/);
    expect((await as(db, U3, "outsider@x.com", "select public.km_link_my_staff() as id")).rows[0]).toEqual({ id: null });
  });

  it("교사: 원장이 등록한 이메일로 가입 → 자동 연결 후 접근 가능", async () => {
    expect((await as(db, U2, "teacher@x.com", "select * from daycare_profile")).rows).toHaveLength(0);
    const link = await as(db, U2, "teacher@x.com", "select public.km_link_my_staff() as id");
    expect(link.rows[0]).toHaveProperty("id");
    expect((link.rows[0] as { id: string | null }).id).not.toBeNull();
    expect((await as(db, U2, "teacher@x.com", "select name from daycare_profile")).rows).toEqual([{ name: "하늘어린이집" }]);
    await as(db, U2, "teacher@x.com", "insert into observation_logs (child_name, keywords) values ('김하늘','블록')");
    expect((await db.query("select count(*)::int as n from observation_logs")).rows[0]).toEqual({ n: 1 });
  });

  it("storage: 구성원만 daycare-assets 버킷 접근", async () => {
    await as(db, U1, "director@x.com", "insert into storage.objects (bucket_id, name) values ('daycare-assets','branding/seal.png')");
    await expect(as(db, U3, "outsider@x.com", "insert into storage.objects (bucket_id, name) values ('daycare-assets','x.png')"))
      .rejects.toThrow(/row-level security/);
    expect((await as(db, U3, "outsider@x.com", "select * from storage.objects")).rows).toHaveLength(0);
    expect((await as(db, U2, "teacher@x.com", "select name from storage.objects")).rows).toEqual([{ name: "branding/seal.png" }]);
  });

  it("purchase_records (order_id, item_name) 유니크·장부 분류 제약", async () => {
    const ins = "insert into purchase_records (order_id, order_date, item_name, amount, ledger_category) values ('O1','2026-12-01','우유',3000,'meal')";
    await as(db, U1, "director@x.com", ins);
    await expect(as(db, U1, "director@x.com", ins)).rejects.toThrow(/duplicate key/);
    await expect(as(db, U1, "director@x.com",
      "insert into purchase_records (order_id, order_date, item_name, amount, ledger_category) values ('O2','2026-12-01','x',1,'toy')"))
      .rejects.toThrow(/check constraint/);
  });
});
