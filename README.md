# kids-manager

어린이집 독립 DB 기반 AI 업무자동화. **앱·업데이트·과금은 중앙 1곳(Control Plane)**, **모든 어린이집 데이터는 각 원 전용 무료 Supabase(Data Plane)** 에 저장하는 BYO-DB 구조입니다.

```
kids-manager/
├── apps/web/                    Next.js 15 (App Router) — 앱 본체 + /admin
│   └── src/
│       ├── app/admin/           [Control Plane] 라이선스·과금·원 연결 관리
│       ├── app/[slug]/          [App Plane] 원별 접속 (onboarding / docs / coupang / social)
│       ├── app/api/license      라이선스 검증 → 원 Supabase URL/anon key 반환
│       ├── app/api/hwpx         JSZip 기반 .hwpx 치환 (메모리 처리, 저장 0B)
│       ├── app/api/ai           Gemini 무료(기본) / Groq / Ollama 라우터 (무상태)
│       └── lib/supabase/tenantClient.ts   원별 Supabase 동적 클라이언트
├── supabase/control_plane.sql   중앙 DB: daycare_licenses 1개 테이블만
└── supabase/tenant_init.sql     각 원 DB: 업무 테이블 6개 + RLS + Storage
```

## 로컬 실행

```bash
npm install
cp apps/web/.env.example apps/web/.env.local   # ADMIN_PASSWORD 만 채워도 됨
npm run dev                                     # http://localhost:3000
npm test                                        # 단위 + SQL(PGlite) 테스트
npm run build
```

Control Plane 환경변수(`CONTROL_PLANE_SUPABASE_URL`, `CONTROL_PLANE_SERVICE_ROLE_KEY`)가 없으면 **개발 모드에서만** `apps/web/.data/control-plane.json` 파일을 라이선스 저장소로 씁니다.

## 운영 세팅

1. **중앙 DB**: 대표님 Supabase 프로젝트 → SQL Editor 에서 `supabase/control_plane.sql` 실행.
2. **Vercel**: Root Directory = `apps/web`, 환경변수 `CONTROL_PLANE_SUPABASE_URL`, `CONTROL_PLANE_SERVICE_ROLE_KEY`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`.
3. **새 원 추가** (`/admin`):
   1. 원장님 명의 Supabase 무료 프로젝트 생성
   2. `/admin` 의 **tenant_init.sql 원클릭 복사** → 원 프로젝트 SQL Editor 에서 실행
   3. 원 프로젝트의 Project URL + **anon(public) key** 로 "새 원 추가" → **연결 테스트**
   4. 원장님께 `https://<도메인>/<slug>` 전달 → 가입 → **원장 등록**(최초 1회) → 6단계 온보딩
   5. 원장 계정 생성 후 원 Supabase › Authentication 에서 **신규 가입 비활성화** 권장 (교사는 원장이 이메일 등록 → 그 이메일로 가입 시 자동 연결)

## 동작 방식

- `/{slug}` 접속 → 서버가 Control Plane 에서 라이선스 판정 → `suspended` 이거나 `expires_at < 오늘(KST)` 이면 *"서비스 이용 기간이 만료되었습니다. 관리자에게 문의하세요."* 로 차단, 접속정보 미전달.
- 허용 시 그 원의 URL/anon key 로 브라우저에서 Supabase 클라이언트를 만들어 **원 DB 와 직접** 로그인·읽기·쓰기 (세션 저장 키를 원별로 분리).
- 원 DB 는 RLS 로 **`staff_members.user_id` 에 연결된 구성원만** 접근 가능 (anon key 가 공개돼도 데이터 보호).
- `/api/hwpx`, `/api/ai` 는 유효 라이선스 slug 를 요구하며, 요청을 메모리에서만 처리하고 아무것도 기록하지 않습니다.

## HWPX 양식 만들기

한글에서 원 양식을 열고 채울 자리에 `{{아동명}}`, `{{관찰내용}}` 처럼 이중 중괄호로 입력 → **.hwpx** 로 저장 → 온보딩 5단계에서 등록. 직인 자리에는 임의의 그림을 넣어 두면 생성 시 원 직인으로 교체됩니다. 샘플: `GET /api/hwpx/sample`.

## 로드맵

- Phase 1 ✅ 모노레포, Control/Data Plane SQL, /admin, 동적 테넌트 클라이언트, 6단계 온보딩, HWPX 생성기
- Phase 2 크롬 확장(`/api/license?key=` 이미 제공) + 쿠팡 4대 장부
- Phase 3 카드뉴스 PNG + 인스타 승인/예약
- Phase 4 Supabase/Google OAuth 연동 도우미, 영상 관찰 리포트
