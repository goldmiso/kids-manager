-- =====================================================================
-- kids-manager · [Data Plane] 어린이집 독립 DB 초기화 SQL
-- ---------------------------------------------------------------------
-- 실행 위치: 새 어린이집 전용(원장님 명의) 무료 Supabase 프로젝트 > SQL Editor
-- 여러 번 실행해도 안전합니다(idempotent).
-- 이 원의 모든 업무 데이터(원 정보·교사·서류·영수증·콘텐츠)는 이 DB에만 저장됩니다.
--
-- 접근 통제:
--   - 브라우저는 이 원의 anon key로 접속하지만, 모든 테이블은 RLS로 보호됩니다.
--   - staff_members.user_id 로 연결된 로그인 사용자(= 이 원 구성원)만 읽기/쓰기 가능.
--   - 최초 1명은 km_claim_director() 로 원장 등록, 이후 교사는 원장이 등록한
--     이메일로 가입 → km_link_my_staff() 로 자동 연결됩니다.
--   - 원장 계정 생성 후 Supabase > Authentication > Sign In / Providers 에서
--     "Allow new users to sign up" 을 꺼 두는 것을 권장합니다.
-- =====================================================================

-- 원 기본정보, 로고, 직인, 테마
create table if not exists public.daycare_profile (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  license_number text,
  business_number text,
  director_name text,
  address text,
  phone text,
  logo_url text,                       -- Storage 경로 (daycare-assets 버킷 내)
  seal_url text,                       -- Storage 경로 (daycare-assets 버킷 내)
  theme_config jsonb default '{}'::jsonb,
  gemini_api_key text,                 -- 원장님 무료 Gemini 키 (브라우저/서버 전달용)
  updated_at timestamptz default now()
);

-- 교사 및 반 배정
create table if not exists public.staff_members (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id),
  name text not null,
  role text check (role in ('director', 'vice_director', 'teacher', 'cook')),
  assigned_class text,
  email text,                          -- 계정 자동 연결용 (선택)
  created_at timestamptz default now()
);
alter table public.staff_members add column if not exists email text;
create unique index if not exists staff_members_user_id_key
  on public.staff_members(user_id) where user_id is not null;

-- 원 고유 HWPX 양식
create table if not exists public.doc_templates (
  id uuid primary key default gen_random_uuid(),
  doc_type text not null,              -- 'observation', 'meal_expense', 'equipment', 'teaching_aid', 'book'
  title text not null,
  file_url text not null,              -- Storage 경로 (daycare-assets 버킷 내)
  placeholders jsonb default '[]'::jsonb,
  created_at timestamptz default now()
);

-- 쿠팡 주문 및 4대 장부
create table if not exists public.purchase_records (
  id uuid primary key default gen_random_uuid(),
  order_id text not null,
  order_date date not null,
  item_name text not null,
  quantity int default 1,
  amount int not null,
  ledger_category text check (ledger_category in ('meal', 'equipment', 'teaching_aid', 'book', 'other')),
  receipt_data jsonb,
  updated_by text,
  created_at timestamptz default now(),
  unique(order_id, item_name)
);

-- 교사 관찰일지
create table if not exists public.observation_logs (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid references public.staff_members(id),
  child_name text not null,
  class_name text,
  keywords text not null,
  generated_text text,
  status text default 'draft',
  created_at timestamptz default now()
);

-- 부모교육 카드뉴스 & 인스타 승인 큐
create table if not exists public.content_queue (
  id uuid primary key default gen_random_uuid(),
  content_type text check (content_type in ('card_news', 'reels_post')),
  title text not null,
  slides_json jsonb default '[]'::jsonb,
  caption text,
  scheduled_at timestamptz,
  approval_status text default 'pending',
  created_at timestamptz default now()
);

-- ---------------------------------------------------------------------
-- 구성원 확인 / 원장 최초 등록 / 교사 계정 연결 함수
-- ---------------------------------------------------------------------
create or replace function public.km_is_member()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.staff_members where user_id = auth.uid()
  );
$$;

create or replace function public.km_claim_director(p_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'login required';
  end if;
  -- 이미 계정이 연결된 구성원이 있으면 원장 자가등록 불가
  if exists (select 1 from public.staff_members where user_id is not null) then
    raise exception 'director already claimed';
  end if;
  insert into public.staff_members (user_id, name, role, email)
  values (auth.uid(), coalesce(nullif(trim(p_name), ''), '원장'), 'director', auth.jwt() ->> 'email')
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.km_link_my_staff()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_email text := lower(auth.jwt() ->> 'email');
begin
  if auth.uid() is null then
    return null;
  end if;
  select id into v_id from public.staff_members where user_id = auth.uid() limit 1;
  if v_id is not null then
    return v_id;
  end if;
  if v_email is null or v_email = '' then
    return null;
  end if;
  update public.staff_members
     set user_id = auth.uid()
   where id = (
     select id from public.staff_members
      where user_id is null and lower(email) = v_email
      order by created_at
      limit 1
   )
  returning id into v_id;
  return v_id;
end;
$$;

-- 상태 확인용 (로그인 전에도 호출 가능): 원장 등록 여부만 노출
create or replace function public.km_setup_state()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'schema_version', 1,
    'director_claimed', exists (select 1 from public.staff_members where user_id is not null)
  );
$$;

revoke all on function public.km_claim_director(text) from public, anon;
revoke all on function public.km_link_my_staff() from public, anon;
grant execute on function public.km_is_member() to authenticated;
grant execute on function public.km_claim_director(text) to authenticated;
grant execute on function public.km_link_my_staff() to authenticated;
grant execute on function public.km_setup_state() to anon, authenticated;

-- ---------------------------------------------------------------------
-- RLS: 이 원 구성원만 접근
-- ---------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'daycare_profile', 'staff_members', 'doc_templates',
    'purchase_records', 'observation_logs', 'content_queue'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists km_members_all on public.%I', t);
    execute format(
      'create policy km_members_all on public.%I for all to authenticated '
      'using (public.km_is_member()) with check (public.km_is_member())', t);
    execute format('revoke all on table public.%I from anon', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
  end loop;
end
$$;

-- ---------------------------------------------------------------------
-- Storage: 로고·직인·HWPX 양식 (비공개 버킷)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('daycare-assets', 'daycare-assets', false)
on conflict (id) do nothing;

drop policy if exists km_assets_members_all on storage.objects;
create policy km_assets_members_all on storage.objects
  for all to authenticated
  using (bucket_id = 'daycare-assets' and public.km_is_member())
  with check (bucket_id = 'daycare-assets' and public.km_is_member());
