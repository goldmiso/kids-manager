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
--   - 원장은 설치 마법사가 이메일로 사전 등록 → 그 이메일로 가입하면 자동 연결.
--     (사전 등록이 없으면 최초 1명이 km_claim_director() 로 원장 등록)
--   - 교사는 원장이 등록한 이메일로 가입 → km_link_my_staff() 로 자동 연결됩니다.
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

-- [Phase 3] 카드뉴스 승인·게시 상태 추적
alter table public.content_queue add column if not exists image_paths jsonb default '[]'::jsonb; -- social-public 버킷 JPEG 경로
alter table public.content_queue add column if not exists created_by text;
alter table public.content_queue add column if not exists approved_by text;
alter table public.content_queue add column if not exists approved_at timestamptz;
alter table public.content_queue add column if not exists posted_at timestamptz;
alter table public.content_queue add column if not exists ig_media_id text;
alter table public.content_queue add column if not exists publish_error text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'content_queue_approval_status_check') then
    alter table public.content_queue add constraint content_queue_approval_status_check
      check (approval_status in ('pending', 'approved', 'rejected', 'publishing', 'posted', 'failed'));
  end if;
end
$$;

-- [Phase 3] 인스타그램 연결 정보 (1행, 원장·원감만 읽기/쓰기)
create table if not exists public.social_settings (
  id int primary key default 1 check (id = 1),
  ig_user_id text,                     -- 인스타 프로페셔널 계정 ID
  ig_access_token text,                -- 장기 액세스 토큰 (약 60일)
  token_expires_at date,
  auto_publish boolean default false,  -- 매일 밤 9시 자동 게시
  cron_key_hash text,                  -- 자동 게시 서버 인증키의 SHA-256 (키 원문은 저장하지 않음)
  updated_at timestamptz default now()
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

-- 원장·원감 여부 (카드뉴스 승인·인스타 설정 권한)
create or replace function public.km_is_director()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.staff_members
     where user_id = auth.uid() and role in ('director', 'vice_director')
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
  -- 이미 계정이 연결된 구성원이 있거나, 원장이 이메일로 사전 등록돼 있으면 자가등록 불가
  -- (사전 등록된 원장은 그 이메일로 가입하면 km_link_my_staff 로 자동 연결됩니다)
  if exists (select 1 from public.staff_members where user_id is not null or role = 'director') then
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
    'schema_version', 4,
    'director_claimed', exists (
      select 1 from public.staff_members where user_id is not null or role = 'director'
    ),
    'director_linked', exists (
      select 1 from public.staff_members where user_id is not null and role = 'director'
    )
  );
$$;

revoke all on function public.km_claim_director(text) from public, anon;
revoke all on function public.km_link_my_staff() from public, anon;
grant execute on function public.km_is_member() to authenticated;
grant execute on function public.km_is_director() to authenticated;
grant execute on function public.km_claim_director(text) to authenticated;
grant execute on function public.km_link_my_staff() to authenticated;
grant execute on function public.km_setup_state() to anon, authenticated;

-- ---------------------------------------------------------------------
-- RLS: 이 원 구성원만 접근
--   업무 데이터(장부·관찰일지·카드뉴스): 구성원 누구나 읽기/쓰기 (카드뉴스 승인은 별도 가드)
--   원 설정(원 정보·AI 키·구성원 명단·서류 양식·로고/직인 파일): 구성원은 읽기만, 쓰기는 원장·원감만
--   → 교사가 자기 역할을 원장으로 바꾸거나 원 AI 키·직인을 바꾸는 권한 상승을 막습니다.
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
    execute format('drop policy if exists km_members_read on public.%I', t);
    execute format('drop policy if exists km_directors_write on public.%I', t);
    if t in ('daycare_profile', 'staff_members', 'doc_templates') then
      execute format(
        'create policy km_members_read on public.%I for select to authenticated '
        'using (public.km_is_member())', t);
      execute format(
        'create policy km_directors_write on public.%I for all to authenticated '
        'using (public.km_is_director()) with check (public.km_is_director())', t);
    else
      execute format(
        'create policy km_members_all on public.%I for all to authenticated '
        'using (public.km_is_member()) with check (public.km_is_member())', t);
    end if;
    execute format('revoke all on table public.%I from anon', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
  end loop;
end
$$;

-- ---------------------------------------------------------------------
-- Storage: 로고·직인·HWPX 양식 (비공개 버킷) — 구성원 읽기, 원장·원감 쓰기
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('daycare-assets', 'daycare-assets', false)
on conflict (id) do nothing;

drop policy if exists km_assets_members_all on storage.objects;
drop policy if exists km_assets_members_read on storage.objects;
drop policy if exists km_assets_directors_write on storage.objects;
create policy km_assets_members_read on storage.objects
  for select to authenticated
  using (bucket_id = 'daycare-assets' and public.km_is_member());
create policy km_assets_directors_write on storage.objects
  for all to authenticated
  using (bucket_id = 'daycare-assets' and public.km_is_director())
  with check (bucket_id = 'daycare-assets' and public.km_is_director());

-- =====================================================================
-- [Phase 3] 카드뉴스 · 인스타 승인/예약 게시
-- =====================================================================

-- 인스타 연결 정보: 원장·원감만
alter table public.social_settings enable row level security;
drop policy if exists km_directors_all on public.social_settings;
create policy km_directors_all on public.social_settings for all to authenticated
  using (public.km_is_director()) with check (public.km_is_director());
revoke all on table public.social_settings from anon;
grant select, insert, update, delete on table public.social_settings to authenticated;

-- 승인 가드: 교사는 '대기(pending)' 상태로만 만들고, 대기·반려 건만 수정/삭제할 수 있습니다.
-- 승인·반려·승인된 글 수정은 원장·원감만. 자동 게시 함수(km.system)는 예외.
create or replace function public.km_content_queue_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('km.system', true), '') = 'on' or public.km_is_director() then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    if coalesce(new.approval_status, 'pending') <> 'pending' then
      raise exception 'only directors can approve content';
    end if;
    return new;
  end if;
  if coalesce(old.approval_status, 'pending') not in ('pending', 'rejected') then
    raise exception 'only directors can change approved content';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if coalesce(new.approval_status, 'pending') <> 'pending' then
    raise exception 'only directors can approve content';
  end if;
  return new;
end;
$$;

drop trigger if exists km_content_queue_guard on public.content_queue;
create trigger km_content_queue_guard
  before insert or update or delete on public.content_queue
  for each row execute function public.km_content_queue_guard();

-- 자동 게시(서버 크론) 전용: 인증키가 맞을 때만 게시 시각이 지난 승인 건을 'publishing' 으로 잡아 반환
create or replace function public.km_social_claim_due(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.social_settings;
  v_posts jsonb;
begin
  select * into s from public.social_settings where id = 1;
  if s.id is null or not coalesce(s.auto_publish, false) or s.cron_key_hash is null
     or s.ig_user_id is null or s.ig_access_token is null then
    return null;
  end if;
  if encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex') <> s.cron_key_hash then
    return null;
  end if;
  perform set_config('km.system', 'on', true);
  with due as (
    select id from public.content_queue
     where approval_status = 'approved' and scheduled_at <= now()
     order by scheduled_at
     limit 10
     for update skip locked
  ), claimed as (
    update public.content_queue q
       set approval_status = 'publishing', publish_error = null
      from due
     where q.id = due.id
    returning q.id, q.title, q.caption, q.image_paths, q.slides_json, q.scheduled_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'title', title, 'caption', caption, 'image_paths', image_paths,
           'hashtags', coalesce(slides_json -> 'hashtags', '[]'::jsonb)
         ) order by scheduled_at), '[]'::jsonb)
    into v_posts from claimed;
  perform set_config('km.system', '', true);
  return jsonb_build_object(
    'ig_user_id', s.ig_user_id,
    'ig_access_token', s.ig_access_token,
    'posts', v_posts
  );
end;
$$;

-- 자동 게시 결과 기록
create or replace function public.km_social_report(
  p_key text, p_id uuid, p_ok boolean, p_media_id text, p_error text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hash text;
  v_n int;
begin
  select cron_key_hash into v_hash from public.social_settings where id = 1;
  if v_hash is null or encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex') <> v_hash then
    return false;
  end if;
  perform set_config('km.system', 'on', true);
  update public.content_queue
     set approval_status = case when p_ok then 'posted' else 'failed' end,
         posted_at = case when p_ok then now() else null end,
         ig_media_id = case when p_ok then p_media_id else null end,
         publish_error = case when p_ok then null else left(coalesce(p_error, '알 수 없는 오류'), 500) end
   where id = p_id and approval_status = 'publishing';
  get diagnostics v_n = row_count;
  perform set_config('km.system', '', true);
  return v_n > 0;
end;
$$;

revoke all on function public.km_social_claim_due(text) from public;
revoke all on function public.km_social_report(text, uuid, boolean, text, text) from public;
grant execute on function public.km_social_claim_due(text) to anon, authenticated;
grant execute on function public.km_social_report(text, uuid, boolean, text, text) to anon, authenticated;

-- 인스타가 가져갈 카드 이미지(JPEG) 공개 버킷: 누구나 URL 로 읽기, 쓰기는 원장·원감만
-- ※ 아동 사진·실명 등 개인정보가 담긴 이미지는 올리지 마세요.
insert into storage.buckets (id, name, public)
values ('social-public', 'social-public', true)
on conflict (id) do nothing;

drop policy if exists km_social_public_directors on storage.objects;
create policy km_social_public_directors on storage.objects
  for all to authenticated
  using (bucket_id = 'social-public' and public.km_is_director())
  with check (bucket_id = 'social-public' and public.km_is_director());
