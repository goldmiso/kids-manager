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
      values ('gckh','초록나라','KM-GCKH-2026','https://a.supabase.co','anon')`);
    const row = await db.query<{ status: string; tenant_ai_provider: string }>("select status, tenant_ai_provider from daycare_licenses");
    expect(row.rows[0]).toEqual({ status: "active", tenant_ai_provider: "gemini_free" });

    await expect(db.query(`insert into daycare_licenses (slug, daycare_name, license_key, tenant_supabase_url, tenant_supabase_anon_key)
      values ('Bad Slug','x','KM-X','https://a','k')`)).rejects.toThrow(/slug_format/);
    await expect(db.query("update daycare_licenses set status='deleted'")).rejects.toThrow();

    await db.query("update daycare_licenses set monthly_fee=30000, last_paid_at='2026-12-01', billing_memo='12월 입금'");
    await expect(db.query("update daycare_licenses set monthly_fee=-1")).rejects.toThrow(/monthly_fee/);
    const fee = await db.query("select monthly_fee from daycare_licenses");
    expect(fee.rows[0]).toEqual({ monthly_fee: 30000 });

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
      "content_queue", "daycare_profile", "doc_templates", "observation_logs", "purchase_records", "social_settings", "staff_members",
    ]);
    const b = await db.query("select id, public from storage.buckets order by id");
    expect(b.rows).toEqual([{ id: "daycare-assets", public: false }, { id: "social-public", public: true }]);
  });

  it("비로그인(anon)은 업무 테이블 접근 불가, 설정 상태만 조회 가능", async () => {
    await expect(as(db, null, null, "select * from daycare_profile")).rejects.toThrow(/permission denied/);
    const s = await as(db, null, null, "select public.km_setup_state() as s");
    expect(s.rows[0]).toEqual({ s: { schema_version: 4, director_claimed: false, director_linked: false } });
  });

  it("원장 최초 등록 → 구성원만 읽기/쓰기, 외부인 차단", async () => {
    // 등록 전: 로그인만 한 사용자는 아무것도 못 봄
    await as(db, U1, "director@x.com", "insert into daycare_profile (name) values ('몰래')").catch(() => null);
    expect((await db.query("select * from daycare_profile")).rows).toHaveLength(0);

    await as(db, U1, "director@x.com", "select public.km_claim_director('김원장')");
    await expect(as(db, U3, "outsider@x.com", "select public.km_claim_director('해커')")).rejects.toThrow(/already claimed/);

    await as(db, U1, "director@x.com", "insert into daycare_profile (name) values ('초록나라어린이집')");
    await as(db, U1, "director@x.com", "insert into staff_members (name, role, email) values ('이교사','teacher','Teacher@X.com')");
    expect((await as(db, U1, "director@x.com", "select name from daycare_profile")).rows).toEqual([{ name: "초록나라어린이집" }]);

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
    expect((await as(db, U2, "teacher@x.com", "select name from daycare_profile")).rows).toEqual([{ name: "초록나라어린이집" }]);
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

  describe("[Phase 3] 카드뉴스 승인 · 인스타 자동 게시", () => {
    const KEY = "server-derived-cron-key";
    let postId: string;

    it("교사는 대기(pending)로만 등록, 승인은 원장만", async () => {
      await expect(as(db, U2, "teacher@x.com",
        "insert into content_queue (content_type, title, approval_status) values ('card_news','몰래 승인','approved')"))
        .rejects.toThrow(/only directors/);
      const r = await as(db, U2, "teacher@x.com",
        "insert into content_queue (content_type, title, caption, scheduled_at) values ('card_news','잠자리 독립','캡션', now() - interval '1 minute') returning id");
      postId = (r.rows[0] as { id: string }).id;
      await expect(as(db, U2, "teacher@x.com", "update content_queue set approval_status='approved' where id=$1", [postId]))
        .rejects.toThrow(/only directors/);
      await as(db, U2, "teacher@x.com", "update content_queue set title='잠자리 독립 3단계' where id=$1", [postId]);
      await expect(as(db, U1, "director@x.com", "update content_queue set approval_status='done' where id=$1", [postId]))
        .rejects.toThrow(/check constraint/);
      await as(db, U1, "director@x.com",
        "update content_queue set approval_status='approved', image_paths='[\"p/1.jpg\",\"p/2.jpg\"]' where id=$1", [postId]);
      // 승인 후 교사는 수정·삭제 불가
      await expect(as(db, U2, "teacher@x.com", "update content_queue set caption='변조' where id=$1", [postId]))
        .rejects.toThrow(/only directors/);
      await expect(as(db, U2, "teacher@x.com", "delete from content_queue where id=$1", [postId]))
        .rejects.toThrow(/only directors/);
    });

    it("인스타 설정은 원장·원감만 읽기/쓰기", async () => {
      const hash = (await db.query<{ h: string }>("select encode(sha256(convert_to($1,'UTF8')),'hex') as h", [KEY])).rows[0].h;
      await as(db, U1, "director@x.com",
        "insert into social_settings (id, ig_user_id, ig_access_token, auto_publish, cron_key_hash) values (1,'1784','IGTOKEN',true,$1)", [hash]);
      expect((await as(db, U2, "teacher@x.com", "select * from social_settings")).rows).toHaveLength(0);
      await expect(as(db, U2, "teacher@x.com", "insert into social_settings (id) values (1) on conflict (id) do update set ig_access_token='x'"))
        .rejects.toThrow(/row-level security/);
      await expect(as(db, null, null, "select * from social_settings")).rejects.toThrow(/permission denied/);
    });

    it("자동 게시 RPC: 키가 틀리면 null, 맞으면 기한 지난 승인 건만 1회 잡음", async () => {
      expect((await as(db, null, null, "select public.km_social_claim_due('wrong') as r")).rows[0]).toEqual({ r: null });
      // 미래 예약 건은 제외
      await as(db, U1, "director@x.com",
        "insert into content_queue (content_type, title, approval_status, scheduled_at) values ('card_news','내일 글','approved', now() + interval '1 day')");
      const r = (await as(db, null, null, "select public.km_social_claim_due($1) as r", [KEY])).rows[0] as { r: { ig_user_id: string; ig_access_token: string; posts: Array<{ id: string; image_paths: string[] }> } };
      expect(r.r.ig_user_id).toBe("1784");
      expect(r.r.ig_access_token).toBe("IGTOKEN");
      expect(r.r.posts.map((p) => p.id)).toEqual([postId]);
      expect(r.r.posts[0].image_paths).toEqual(["p/1.jpg", "p/2.jpg"]);
      // 두 번째 호출은 이미 publishing 이라 비어 있음 (중복 게시 방지)
      const again = (await as(db, null, null, "select public.km_social_claim_due($1) as r", [KEY])).rows[0] as { r: { posts: unknown[] } };
      expect(again.r.posts).toEqual([]);
      // anon 이 km.system 우회 플래그를 남기지 않음
      await expect(as(db, U2, "teacher@x.com", "update content_queue set approval_status='approved' where id=$1", [postId]))
        .rejects.toThrow(/only directors/);
    });

    it("결과 기록: 키 검증 후 posted / failed", async () => {
      expect((await as(db, null, null, "select public.km_social_report('wrong',$1,true,'m1',null) as ok", [postId])).rows[0]).toEqual({ ok: false });
      expect((await as(db, null, null, "select public.km_social_report($1,$2,true,'IGMEDIA1',null) as ok", [KEY, postId])).rows[0]).toEqual({ ok: true });
      const row = (await db.query<{ approval_status: string; ig_media_id: string; posted_at: string | null }>(
        "select approval_status, ig_media_id, posted_at from content_queue where id=$1", [postId])).rows[0];
      expect(row.approval_status).toBe("posted");
      expect(row.ig_media_id).toBe("IGMEDIA1");
      expect(row.posted_at).not.toBeNull();
      // 이미 posted 인 건은 다시 바뀌지 않음
      expect((await as(db, null, null, "select public.km_social_report($1,$2,false,null,'x') as ok", [KEY, postId])).rows[0]).toEqual({ ok: false });
    });

    it("자동 게시가 꺼져 있으면 아무것도 잡지 않음", async () => {
      await as(db, U1, "director@x.com", "update social_settings set auto_publish=false");
      expect((await as(db, null, null, "select public.km_social_claim_due($1) as r", [KEY])).rows[0]).toEqual({ r: null });
    });

    it("social-public 버킷 쓰기는 원장만", async () => {
      await as(db, U1, "director@x.com", "insert into storage.objects (bucket_id, name) values ('social-public','p/1.jpg')");
      await expect(as(db, U2, "teacher@x.com", "insert into storage.objects (bucket_id, name) values ('social-public','p/evil.jpg')"))
        .rejects.toThrow(/row-level security/);
    });
  });
});

describe("tenant_init.sql · 설치 마법사의 원장 사전 등록", () => {
  it("사전 등록된 원장 이메일로 가입한 사람만 원장으로 연결, 다른 사람은 원장 선점 불가", async () => {
    const db = new PGlite();
    await db.exec(SUPABASE_STUB);
    await db.exec(TENANT);
    await db.query("insert into auth.users values ($1,'director@x.com'),($2,'teacher@x.com'),($3,'outsider@x.com')", [U1, U2, U3]);
    // 마법사가 관리 API 로 실행하는 것과 같은 SQL (소유자 권한)
    await db.query("insert into staff_members (name, role, email) values ('김원장','director','director@x.com')");

    expect((await as(db, null, null, "select public.km_setup_state() as s")).rows[0])
      .toEqual({ s: { schema_version: 4, director_claimed: true, director_linked: false } });
    // 주소를 먼저 알게 된 외부인이 원장 자리를 가로챌 수 없음
    await expect(as(db, U3, "outsider@x.com", "select public.km_claim_director('해커')")).rejects.toThrow(/already claimed/);
    expect((await as(db, U3, "outsider@x.com", "select public.km_link_my_staff() as id")).rows[0]).toEqual({ id: null });

    const link = await as(db, U1, "Director@X.com", "select public.km_link_my_staff() as id");
    expect((link.rows[0] as { id: string | null }).id).not.toBeNull();
    expect((await as(db, U1, "director@x.com", "select public.km_is_director() as d")).rows[0]).toEqual({ d: true });
    expect((await as(db, null, null, "select public.km_setup_state() as s")).rows[0])
      .toEqual({ s: { schema_version: 4, director_claimed: true, director_linked: true } });
  });
});

describe("tenant_init.sql · 교사 권한 상승 방지", () => {
  async function setup() {
    const db = new PGlite();
    await db.exec(SUPABASE_STUB);
    await db.exec(TENANT);
    await db.query("insert into auth.users values ($1,'director@x.com'),($2,'teacher@x.com')", [U1, U2]);
    await as(db, U1, "director@x.com", "select public.km_claim_director('김원장')");
    await as(db, U1, "director@x.com", "insert into staff_members (name, role, email) values ('이교사','teacher','teacher@x.com')");
    await as(db, U2, "teacher@x.com", "select public.km_link_my_staff()");
    return db;
  }

  it("교사는 자기·남의 역할을 바꾸거나 구성원을 추가/삭제할 수 없음", async () => {
    const db = await setup();
    // RLS 로 막힌 UPDATE/DELETE 는 오류 없이 0행 — 결과로 확인
    await as(db, U2, "teacher@x.com", "update staff_members set role='director' where user_id=$1", [U2]);
    await expect(as(db, U2, "teacher@x.com", "insert into staff_members (name, role, email) values ('가짜','director','x@x.com')")).rejects.toThrow();
    await as(db, U2, "teacher@x.com", "update staff_members set user_id=null where role='director'");
    await as(db, U2, "teacher@x.com", "delete from staff_members where role='director'");
    expect((await db.query("select role, user_id is not null as linked from staff_members order by role")).rows)
      .toEqual([{ role: "director", linked: true }, { role: "teacher", linked: true }]);
    expect((await as(db, U2, "teacher@x.com", "select public.km_is_director() as d")).rows[0]).toEqual({ d: false });
    // 명단 읽기는 가능 (관찰일지 담임 표시 등)
    expect((await as(db, U2, "teacher@x.com", "select count(*)::int as n from staff_members")).rows[0]).toEqual({ n: 2 });
  });

  it("교사는 원 정보(AI 키 포함)·서류 양식을 바꿀 수 없고, 원장은 가능", async () => {
    const db = await setup();
    await as(db, U1, "director@x.com", "insert into daycare_profile (name) values ('초록나라')");
    await as(db, U2, "teacher@x.com", "update daycare_profile set gemini_api_key='evil'");
    expect((await db.query("select gemini_api_key from daycare_profile")).rows).toEqual([{ gemini_api_key: null }]);
    await expect(as(db, U2, "teacher@x.com", "insert into doc_templates (doc_type,title,file_url) values ('book','x','y')")).rejects.toThrow();
    await expect(as(db, U2, "teacher@x.com", "insert into storage.objects (bucket_id, name) values ('daycare-assets','branding/seal.png')")).rejects.toThrow();
    await as(db, U1, "director@x.com", "insert into storage.objects (bucket_id, name) values ('daycare-assets','branding/seal.png')");
    expect((await as(db, U2, "teacher@x.com", "select name from storage.objects")).rows).toEqual([{ name: "branding/seal.png" }]);
    await as(db, U1, "director@x.com", "update daycare_profile set gemini_api_key='AIza'");
    expect((await db.query("select gemini_api_key from daycare_profile")).rows).toEqual([{ gemini_api_key: "AIza" }]);
    await as(db, U1, "director@x.com", "update staff_members set assigned_class='햇살반' where email='teacher@x.com'");
    expect((await as(db, U2, "teacher@x.com", "select name from daycare_profile")).rows).toEqual([{ name: "초록나라" }]);
  });
});
