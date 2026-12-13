// GET /api/license?slug=hanul   (웹 앱)
// GET /api/license?key=KM-...   (Phase 2 크롬 확장)
// Control Plane 에서 상태를 확인하고, 활성 상태일 때만 그 원의 Supabase URL/anon key 를 반환합니다.
import { NextResponse, type NextRequest } from "next/server";
import { checkLicenseByKey, checkLicenseBySlug } from "@/lib/controlPlane/check";
import { NO_STORE } from "@/lib/controlPlane/apiGuard";
import { BLOCKED_MESSAGE, toPublicTenantInfo } from "@/lib/license";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const slug = req.nextUrl.searchParams.get("slug");
  const key = req.nextUrl.searchParams.get("key");
  if (!slug && !key) {
    return NextResponse.json({ ok: false, error: "slug 또는 key 파라미터가 필요합니다." }, { status: 400, headers: NO_STORE });
  }
  try {
    const d = slug ? await checkLicenseBySlug(slug) : await checkLicenseByKey(key!);
    if (!d.ok) {
      const notFound = d.reason === "not_found";
      return NextResponse.json(
        {
          ok: false,
          reason: d.reason,
          message: notFound ? "등록되지 않은 어린이집 주소(또는 라이선스 키)입니다." : BLOCKED_MESSAGE,
        },
        { status: notFound ? 404 : 403, headers: NO_STORE },
      );
    }
    return NextResponse.json({ ok: true, ...toPublicTenantInfo(d.license) }, { headers: NO_STORE });
  } catch (e) {
    console.error("[api/license]", e);
    return NextResponse.json({ ok: false, error: "라이선스 서버 오류" }, { status: 500, headers: NO_STORE });
  }
}
