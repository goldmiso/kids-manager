-- =====================================================================
-- kids-manager · [Control Plane] 대표님 중앙 라이선스 DB
-- ---------------------------------------------------------------------
-- 주의: 이 DB에는 어떤 어린이집의 업무·개인정보(아동·교사·서류·영수증)도
--       저장하지 않습니다. 오직 daycare_licenses 1개 테이블만 존재합니다.
-- 실행 위치: 대표님 소유 Supabase 프로젝트 > SQL Editor (1회)
-- 접근 방식: Next.js 서버(API Route)가 service_role 키로만 접근합니다.
--            anon / authenticated 역할은 RLS + 권한 회수로 전면 차단됩니다.
-- =====================================================================

create table if not exists public.daycare_licenses (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,           -- 접속 주소 (예: gckh)
  daycare_name text not null,          -- 원 이름 (관리 식별용)
  license_key text unique not null,    -- 원별 고유 라이선스/연동 코드 (예: KM-GCKH-2026)
  status text default 'active' check (status in ('trial', 'active', 'suspended')),
  expires_at date,                     -- 구독 만료일 (null = 무기한)
  -- 해당 원의 독립 인프라 연결 정보 (원장님 소유의 무료 Supabase)
  tenant_supabase_url text not null,
  tenant_supabase_anon_key text not null,
  tenant_ai_provider text default 'gemini_free'
    check (tenant_ai_provider in ('gemini_free', 'groq', 'ollama')),
  created_at timestamptz default now(),
  -- slug는 URL 경로로 쓰이므로 소문자·숫자·하이픈만 허용
  constraint daycare_licenses_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{1,39}$')
);

-- [Phase 4] 월 과금 관리 (원 단위 계약 정보만 — 원의 업무·개인정보 아님)
alter table public.daycare_licenses add column if not exists monthly_fee int default 0;
alter table public.daycare_licenses add column if not exists last_paid_at date;
alter table public.daycare_licenses add column if not exists billing_memo text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'daycare_licenses_monthly_fee_check') then
    alter table public.daycare_licenses add constraint daycare_licenses_monthly_fee_check check (monthly_fee >= 0);
  end if;
end
$$;

-- 브라우저(anon key)에서는 절대 읽을 수 없도록 RLS를 켜고 정책을 만들지 않습니다.
alter table public.daycare_licenses enable row level security;
revoke all on table public.daycare_licenses from anon, authenticated;
-- 서버(service_role)만 읽고 쓸 수 있게 명시적으로 권한 부여
-- (최근 Supabase 새 프로젝트는 public 테이블 권한을 자동으로 주지 않음)
grant usage on schema public to service_role;
grant select, insert, update, delete on table public.daycare_licenses to service_role;
