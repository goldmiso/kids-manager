# `kids-manager` — 어린이집 독립 DB 기반 AI 업무자동화 개발 지시서 (Claude Code)

> **프로젝트명 및 루트 폴더명**: `kids-manager`
> **핵심 아키텍처**: **앱/업데이트/과금 통제는 중앙 1곳(Control Plane), 실제 모든 데이터(아동·교사·영수증·서류)는 각 어린이집 전용 무료 계정(Data Plane)에 100% 분리 저장**하는 **BYO-DB(독립 데이터) 하이브리드 구조**입니다.

---

## 1. 왜 이 구조인가? (보안 · 장애 격리 · 비용 0원 · 과금 통제)

1. **보안 및 법적 리스크 제로화**: 우리(개발사) DB에는 아이·교사·학부모·영수증 데이터가 **1바이트도 저장되지 않습니다.** 모든 데이터는 각 어린이집 원장님 명의의 Supabase / Google 계정에만 존재합니다.
2. **장애 전파 차단**: A 어린이집에 트래픽이 몰리거나 문제가 생겨도 다른 어린이집은 전혀 영향을 받지 않습니다.
3. **무한 무료 스케일링**: 각 어린이집마다 **Supabase Free(DB 500MB + 1GB)** 및 **Gemini Free(일 1,500회)** 한도가 독립적으로 적용되므로, 원이 100곳·500곳으로 늘어도 우리 서버 유지비는 **월 0원**입니다.
4. **중앙 업데이트 & 과금 관리**: 프로그램 웹 코드는 대표님의 Vercel 1곳에만 배포되므로 버그 수정·기능 추가 시 **1번 배포로 전 원 동시 반영**되며, `/admin` 라이선스 서버를 통해 미납·해지 원의 접속만 즉시 ON/OFF 제어할 수 있습니다.

---

## 2. 2-레이어 시스템 아키텍처 및 폴더 구조

```text
kids-manager/
├── apps/
│   ├── web/                      # Next.js 15 (Vercel 무료 배포 - 앱 본체 + 슈퍼어드민)
│   │   ├── src/app/
│   │   │   ├── admin/            # [Control Plane] 대표님 전용 과금/라이선스/원 연결 관리
│   │   │   ├── [slug]/           # [App Plane] 원별 접속 URL (예: /hanul, /sky)
│   │   │   │   ├── onboarding/   # 6단계 원별 초기 세팅 위저드
│   │   │   │   ├── coupang/      # 쿠팡 4대 장부 관리
│   │   │   │   ├── docs/         # 교사 관찰일지 HWPX 생성
│   │   │   │   └── social/       # 부모교육 카드뉴스 & 인스타 승인/예약
│   │   │   └── api/
│   │   │       ├── license/      # 라이선스 검증 및 해당 원의 Supabase 접속정보 반환
│   │   │       ├── hwpx/         # JSZip 기반 서버리스 .hwpx XML 치환 다운로드 (저장소 0B)
│   │   │       └── ai/           # Gemini 무료 API / Groq / Ollama 라우터
│   └── chrome-extension/         # Manifest V3 쿠팡 주문/영수증 추출 확장 (원별 라이선스 키 인증)
├── supabase/
│   ├── control_plane.sql         # [대표님 중앙 DB] 오직 라이선스·원 연결정보 1개 테이블만 보유
│   └── tenant_init.sql           # [각 어린이집 독립 DB용] 새 원 세팅 시 1회 실행하는 SQL
└── README.md
```

---

## 3. 데이터베이스 분리 설계

### 3.1 [Control Plane] 대표님 중앙 라이선스 DB (`supabase/control_plane.sql`)
**주의: 이 DB에는 어떤 어린이집의 업무·개인정보도 넣지 않습니다.**
```sql
create table daycare_licenses (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,           -- 접속 주소 (예: hanul)
  daycare_name text not null,          -- 원 이름 (관리 식별용)
  license_key text unique not null,    -- 원별 고유 라이선스/연동 코드 (예: KM-HANUL-2026)
  status text default 'active' check (status in ('trial', 'active', 'suspended')),
  expires_at date,                     -- 구독 만료일
  -- 해당 원의 독립 인프라 연결 정보 (원장님 소유의 무료 Supabase)
  tenant_supabase_url text not null,
  tenant_supabase_anon_key text not null,
  tenant_ai_provider text default 'gemini_free',
  created_at timestamptz default now()
);
```

### 3.2 [Data Plane] 각 어린이집 독립 DB (`supabase/tenant_init.sql`)
새 어린이집이 계약하면 원장님 명의(또는 원 전용)의 무료 Supabase 프로젝트에서 이 SQL 1개만 실행합니다.
```sql
-- 원 기본정보, 로고, 직인, 테마
create table daycare_profile (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  license_number text,
  business_number text,
  director_name text,
  address text,
  phone text,
  logo_url text,
  seal_url text,
  theme_config jsonb default '{}'::jsonb,
  gemini_api_key text,                 -- 원장님 무료 Gemini 키 (브라우저/서버 전달용)
  updated_at timestamptz default now()
);

-- 교사 및 반 배정
create table staff_members (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id),
  name text not null,
  role text check (role in ('director', 'vice_director', 'teacher', 'cook')),
  assigned_class text,
  created_at timestamptz default now()
);

-- 원 고유 HWPX 양식
create table doc_templates (
  id uuid primary key default gen_random_uuid(),
  doc_type text not null,              -- 'observation', 'meal_expense', 'equipment', 'teaching_aid', 'book'
  title text not null,
  file_url text not null,
  placeholders jsonb default '[]'::jsonb,
  created_at timestamptz default now()
);

-- 쿠팡 주문 및 4대 장부
create table purchase_records (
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
create table observation_logs (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid references staff_members(id),
  child_name text not null,
  class_name text,
  keywords text not null,
  generated_text text,
  status text default 'draft',
  created_at timestamptz default now()
);

-- 부모교육 카드뉴스 & 인스타 승인 큐
create table content_queue (
  id uuid primary key default gen_random_uuid(),
  content_type text check (content_type in ('card_news', 'reels_post')),
  title text not null,
  slides_json jsonb default '[]'::jsonb,
  caption text,
  scheduled_at timestamptz,
  approval_status text default 'pending',
  created_at timestamptz default now()
);
```

---

## 4. 동적 테넌트 연결 흐름 (핵심 메커니즘)

1. 원장님이 `https://kids-manager.vercel.app/{slug}` 접속
2. 앱이 `GET /api/license?slug={slug}` 호출 → 대표님 Control Plane에서 상태 확인:
   - `status !== 'active'` 또는 `expires_at < today` → **"서비스 이용 기간이 만료되었습니다. 관리자에게 문의하세요."** 화면 출력 및 차단.
   - `status === 'active'` → 해당 원의 `tenant_supabase_url` 과 `tenant_supabase_anon_key` 반환.
3. 프론트엔드(`src/lib/supabase/tenantClient.ts`)가 반환받은 URL/Key로 **원장님 전용 Supabase 클라이언트를 동적 생성**하여 로그인 및 모든 데이터 읽기/쓰기를 원장님 DB와 직접 수행!
4. **중요**: Next.js API Route(`/api/hwpx`, `/api/ai`)는 파일/텍스트만 메모리에서 처리해 즉시 응답하고 **디스크나 중앙 DB에 어떤 기록도 남기지 않는 무상태(Stateless) 방식**으로 동작합니다.

---

## 5. 6대 핵심 모듈 및 원 클릭 세팅 전략

- **모듈 A (6단계 온보딩)**: 원장님이 접속해 기본정보·로고·직인·교사 CSV·`.hwpx` 양식 등록 → 로고 색상 기반 9종 테마 적용.
- **모듈 B (크롬 확장 + 쿠팡 4대 장부)**: 확장에 `license_key` 입력 → 쿠팡 주문 추출 → 원별 무료 AI(Gemini Flash)가 급간식·비품·교구·도서 분류 후 원장님 DB `purchase_records`에 직접 저장.
- **모듈 C (교사 서류 HWPX)**: 키워드 입력 → 무료 AI 초안 생성 → `JSZip`이 원 양식 `.hwpx`에 텍스트·직인 치환 후 브라우저로 바로 다운로드.
- **모듈 D·E (카드뉴스·인스타)**: 브라우저 `html-to-image` PNG 생성 + 원장 승인 시 Meta API로 밤 9시 자동 게시.
- **모듈 F (`/admin` 슈퍼 어드민)**: 대표님이 새 원 추가(라이선스 키 & 그 원의 Supabase URL/Key 등록), 만료일 연장, 미납 시 `suspended` 전환, `tenant_init.sql` 원클릭 복사 기능 제공.

---

## 6. 단계별 개발 로드맵 (Phase 1 ~ 4)

- **Phase 1 (1~2주차)**: `kids-manager` 모노레포 생성, `control_plane.sql` + `tenant_init.sql` 분리, `/admin` 라이선스 관리, 동적 테넌트 Supabase 클라이언트, 6단계 온보딩 + `JSZip` HWPX 생성기 구현.
- **Phase 2 (3~4주차)**: 크롬 확장 프로그램(`license_key` 기반 원별 DB 직통 전송) + 쿠팡 주문 추출 및 4대 장부 분류/출력.
- **Phase 3 (5주차)**: 브라우저 기반 카드뉴스 PNG 생성기 + 인스타 승인/예약 게시.
- **Phase 4 (6주차~)**: 원장님용 원클릭 Supabase/Google 연동 도우미(OAuth) 고도화 및 영상 관찰 리포트 연동.

---

## 7. Claude Code 시작 프롬프트 (그대로 복사해서 실행)

```text
현재 디렉토리에 `kids-manager` 폴더를 루트로 모노레포 프로젝트를 생성하고 Phase 1을 구현해줘.
상세 스펙은 `2026-12-13-kids-manager-클로드코드-개발지시서.md` 파일을 읽고 그대로 따라줘.

가장 중요한 핵심 원칙 3가지야:
1. 중앙 DB에는 오직 `daycare_licenses` 테이블(라이선스·과금·원 Supabase 연결정보)만 두고, 모든 어린이집 업무 데이터(아동·교사·서류·영수증)는 각 어린이집 전용 Supabase 프로젝트(`tenant_init.sql`)에 분리 저장할 것.
2. `[slug]` 경로 접속 시 Control Plane에서 라이선스 활성 여부를 확인한 뒤, 해당 원의 Supabase URL/Key로 동적 클라이언트를 연결해 통신할 것.
3. 별도 Python 서버 없이 Next.js 내 `jszip`으로 `.hwpx` XML 치환을 처리하고, AI는 Gemini 무료 티어(기본)+Groq/Ollama 선택 구조로 유지비 월 0원이 되게 만들 것.

Phase 1으로 `apps/web`, `supabase/control_plane.sql`, `supabase/tenant_init.sql`, `/admin` 슈퍼어드민, 동적 `[slug]` 온보딩·HWPX 테스트 페이지까지 구현하고 로컬 테스트 결과를 보고해줘.
```
