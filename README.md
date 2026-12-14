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
│       ├── app/api/ledger       쿠팡 주문 텍스트 해석 + 4대 장부 분류 (무상태)
│       ├── app/api/social       인스타 지금 게시·연결 확인·자동 게시 설정 + 밤 9시 크론 (무상태)
│       └── lib/supabase/tenantClient.ts   원별 Supabase 동적 클라이언트
├── apps/chrome-extension/       MV3 확장 — 라이선스 키 인증, 쿠팡 주문 → 원 DB 직접 저장
├── supabase/control_plane.sql   중앙 DB: daycare_licenses 1개 테이블만
└── supabase/tenant_init.sql     각 원 DB: 업무 테이블 6개 + 인스타 설정 + RLS + Storage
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
2. **Vercel**: Root Directory = `apps/web`, 환경변수 `CONTROL_PLANE_SUPABASE_URL`, `CONTROL_PLANE_SERVICE_ROLE_KEY`, `ADMIN_PASSWORD`(12자 이상), `ADMIN_SESSION_SECRET`, `CRON_SECRET`(인스타 자동 게시용, 32자 이상 랜덤).
   `apps/web/vercel.json` 의 크론이 매일 12:00 UTC(밤 9시 KST)에 `/api/social/cron` 을 호출합니다 (Hobby 플랜은 그 시각대 안에서 실행).
3. **새 원 추가 — 원클릭** (`/admin` › **원클릭 새 원 세팅**, 원당 약 3분):
   1. 원장님 구글 계정으로 Supabase 가입 → Account › Access Tokens 에서 토큰(`sbp_…`) 발급
   2. 토큰·원 이름·slug·원장 이메일·월 요금 입력 → **세팅 시작**
      → 원장님 계정에 서울 리전 프로젝트 생성 → 준비 대기 → `tenant_init.sql` 실행 → 원장 이메일 사전 등록
      → 로그인 메일 주소(site URL) 설정 → 공개(anon) 키 자동 조회 → 라이선스 등록 → 연결 확인
   3. 화면의 **안내문 복사** → 원장님께 전달. 원장님은 등록된 이메일로 가입하면 바로 원장으로 연결됩니다.
   4. 토큰은 저장되지 않습니다. 세팅 후 원장님 계정에서 토큰을 삭제하세요. (DB 비밀번호는 완료 화면에서 한 번만 표시)
   - Supabase 무료 플랜은 계정당 활성 프로젝트 2개까지입니다.
4. **새 원 추가 — 직접** (`/admin` › 직접 등록):
   1. 원장님 명의 Supabase 무료 프로젝트 생성
   2. `/admin` 의 **tenant_init.sql 원클릭 복사** → 원 프로젝트 SQL Editor 에서 실행
   3. 원 프로젝트의 Project URL + **anon(public) key** 로 "새 원 추가" → **연결 테스트**
   4. 원장님께 `https://<도메인>/<slug>` 전달 → 가입 → **원장 등록**(최초 1회) → 6단계 온보딩
   5. 원장 계정 생성 후 원 Supabase › Authentication 에서 **신규 가입 비활성화** 권장 (교사는 원장이 이메일 등록 → 그 이메일로 가입 시 자동 연결)

## 동작 방식

- `/{slug}` 접속 → 서버가 Control Plane 에서 라이선스 판정 → `suspended` 이거나 `expires_at < 오늘(KST)` 이면 *"서비스 이용 기간이 만료되었습니다. 관리자에게 문의하세요."* 로 차단, 접속정보 미전달.
- 허용 시 그 원의 URL/anon key 로 브라우저에서 Supabase 클라이언트를 만들어 **원 DB 와 직접** 로그인·읽기·쓰기 (세션 저장 키를 원별로 분리).
- 원 DB 는 RLS 로 **`staff_members.user_id` 에 연결된 구성원만** 접근 가능 (anon key 가 공개돼도 데이터 보호).
  - 장부·관찰일지·카드뉴스는 구성원 누구나 쓰고, **원 정보(AI 키)·구성원 명단·서류 양식·로고/직인 파일은 원장·원감만** 바꿀 수 있습니다 (교사 권한 상승 방지, 원 DB v4).
  - v3 이하 원 DB 는 `/admin` › 전체 DB 점검 › **업데이트** 로 최신 SQL 을 다시 적용하세요 (데이터 유지, 여러 번 실행해도 안전).
- `/api/ai`·장부 분류는 요청에 원 키를 담으면 그 키로, 아니면 **원 로그인 구성원일 때만** 서버 키(env)·Ollama 를 씁니다. AI 제공자는 라이선스에 지정된 것만 사용.
- `/admin` 로그인: `ADMIN_PASSWORD` 12자 이상 필수, IP 당 10분에 5회 실패 시 10분 차단(인스턴스별 최선 노력). HWPX 양식은 풀었을 때 100MB 이하만 처리.
- `/api/hwpx`, `/api/ai` 는 유효 라이선스 slug 를 요구하며, 요청을 메모리에서만 처리하고 아무것도 기록하지 않습니다.

## HWPX 양식 만들기

한글에서 원 양식을 열고 채울 자리에 `{{아동명}}`, `{{관찰내용}}` 처럼 이중 중괄호로 입력 → **.hwpx** 로 저장 → 온보딩 5단계에서 등록. 직인 자리에는 임의의 그림을 넣어 두면 생성 시 원 직인으로 교체됩니다. 샘플: `GET /api/hwpx/sample`.

## 쿠팡 4대 장부 (Phase 2)

- **크롬 확장 설치**: chrome://extensions → 개발자 모드 → "압축해제된 확장 프로그램 로드" → `apps/chrome-extension` 폴더.
  처음 실행 시 라이선스 키(KM-…)와 앱 주소 입력 → 원 계정 로그인. 커스텀 도메인이면 그 주소 권한을 팝업이 요청합니다.
- **사용**: 쿠팡 › 마이쿠팡 › 주문목록 탭에서 확장 아이콘 → "현재 페이지 주문 가져오기" → 분류 확인 → "우리 원 DB에 저장".
- 확장은 사용자가 누를 때만 현재 탭에 주입되며(상시 콘텐츠 스크립트 없음), 주문 카드의 보이는 텍스트만 `/api/ledger/extract` 로 보내 해석·분류 후 결과를 **원 Supabase 에 직접** 저장합니다. 서버는 아무것도 저장하지 않습니다.
- 분류: 키워드 규칙 우선(무료·즉시) → 애매한 품목만 원장님 Gemini 키로 AI 분류 → AI 실패 시 키워드 추정 유지.
- 재가져오기 시 `(order_id, item_name)` 중복은 건너뛰어 웹에서 수정한 분류가 보존됩니다.
- 확장 없이도 `/{slug}/coupang` 에서 주문목록 화면 텍스트를 **붙여넣어** 같은 방식으로 가져올 수 있고, 월별·장부별 합계, 인쇄를 지원합니다.
- **장부 출력**: 엑셀(.xlsx — 전체 + 장부별 시트, 합계 행), CSV, 그리고 **원 HWPX 장부 양식**.
  - 초기 세팅 5단계에서 급간식비·비품·교구·도서 양식을 등록 → 장부 화면 **장부 HWPX** (전체 탭이면 4대 장부를 zip 으로).
  - 양식 규칙: 표의 각 행에 `{{번호1}} {{구입일1}} {{구분1}} {{품명1}} {{수량1}} {{단가1}} {{금액1}} {{구입처1}} {{주문번호1}} {{비고1}}`, 다음 행은 `…2`.
    머리·꼬리: `{{원명}} {{장부명}} {{기간}} {{작성일}} {{원장명}} {{합계}} {{쪽합계}} {{건수}} {{쪽}} {{총쪽}}`. 행 대신 `{{목록}}` 하나로 나열도 가능.
  - 품목이 양식 행 수보다 많으면 같은 양식으로 쪽을 나눠 여러 파일을 만듭니다. 양식에 그림이 1개뿐이면 그 자리를 원 직인으로 바꿉니다.
  - 샘플: `GET /api/hwpx/sample?type=ledger`

## 카드뉴스 · 인스타 (Phase 3)

- `/{slug}/social` › **새로 만들기**: 주제·대상·장수 입력 → 원장님 Gemini 무료 키로 AI 초안(표지 + 본문 2~9장, 캡션, 해시태그) → 직접 수정 → 1080×1080 미리보기 (원 로고·테마 색 적용).
- **승인 흐름**: 교사는 *승인 대기*로만 저장 → 원장·원감이 **승인·예약** (DB 트리거가 강제: 교사는 승인·반려·승인된 글 수정/삭제 불가).
  승인 시 브라우저가 카드를 JPEG 로 변환해 원 Supabase 의 **공개 버킷 `social-public`** 에 올립니다 (인스타가 이미지 URL 을 가져가야 하므로). 카드에 아동 사진·실명을 넣지 마세요.
- **PNG 모두 받기**: 카드 PNG + 캡션을 zip 으로 내려받아 직접 올릴 수도 있습니다.
- **인스타 설정** (원장·원감 전용): 프로페셔널 계정 ID + 장기 액세스 토큰(약 60일) 등록 → 연결 확인 → **자동 게시 켜기**.
  토큰은 원 DB `social_settings` 에만 저장되고 RLS 로 원장·원감만 읽을 수 있습니다.
- **밤 9시 자동 게시**: 크론이 활성 라이선스 원마다 `km_social_claim_due` RPC 를 호출해 예약 시각이 지난 승인 글을 *게시 중*으로 잡고(중복 게시 방지) 캐러셀로 게시 → `km_social_report` 로 *게시 완료/실패* 기록.
  RPC 인증키는 `HMAC(CRON_SECRET, slug)` 로 서버에서만 계산하며, 원 DB 에는 그 SHA-256 해시만 저장됩니다 (중앙 DB 에 원별 비밀·글 저장 없음).
- 다른 시각에 올리려면 승인·예약 목록의 **지금 게시** (원장 로그인 토큰으로 서버가 원 DB 에 접근, RLS 그대로 적용).
- 기존 원은 최신 `tenant_init.sql` 을 한 번 더 실행해야 합니다 (멱등, 기존 데이터 유지). 이전 스키마면 화면에 안내가 나옵니다.

## 월 과금 관리 · 원 DB 점검 (Phase 4)

- 라이선스마다 **월 요금 · 마지막 입금일 · 과금 메모**. 상단에 예상 월 매출, 7일 내 만료, 만료(입금 확인 필요) 목록.
- **입금 확인**: 받은 개월 수만큼 만료일 연장 + 입금일 기록 + 정지 상태면 활성화.
- **전체 DB 점검**: 모든 원의 DB 버전과 원장 가입 여부를 확인. 구버전이면 **DB 업데이트** (원장님 토큰으로 최신 `tenant_init.sql` 실행, 기존 데이터 유지).
- 이미 운영 중인 중앙 DB 는 `supabase/control_plane.sql` 을 한 번 더 실행해 과금 컬럼을 추가하세요 (멱등).
- 보안 보강: 원장 이메일이 사전 등록된 원은 그 이메일로 가입한 사람만 원장이 됩니다 (주소를 먼저 안 사람이 원장 자리를 가로챌 수 없음).

## 로드맵

- Phase 1 ✅ 모노레포, Control/Data Plane SQL, /admin, 동적 테넌트 클라이언트, 6단계 온보딩, HWPX 생성기
- Phase 2 ✅ 크롬 확장 + 쿠팡 4대 장부 (실제 쿠팡 화면으로 파서 검증 필요)
- Phase 3 ✅ 카드뉴스 PNG/JPEG + 원장 승인 + 인스타 밤 9시 자동 게시 (실제 Meta 계정으로 게시 검증 필요)
- Phase 4 ✅ 원클릭 원 DB 세팅 마법사(토큰 방식) + 월 과금 관리 + 원 DB 점검·업데이트 (실제 Supabase 계정으로 검증 필요)
- 보류: Supabase OAuth 로그인 방식, 영상 관찰 자동 리포트 (스펙 확정 후)
