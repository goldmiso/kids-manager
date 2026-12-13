// API Route 공용: slug 의 라이선스가 유효한지 확인 (무상태 API 남용 방지)
import { NextResponse } from "next/server";
import { checkLicenseBySlug } from "./check";
import { BLOCKED_MESSAGE, type DaycareLicense } from "@/lib/license";

export async function requireActiveLicense(
  slug: string | null | undefined,
): Promise<{ license: DaycareLicense } | { response: NextResponse }> {
  if (!slug) {
    return { response: NextResponse.json({ ok: false, error: "slug 가 필요합니다." }, { status: 400 }) };
  }
  const d = await checkLicenseBySlug(slug);
  if (!d.ok) {
    const status = d.reason === "not_found" ? 404 : 403;
    const error = d.reason === "not_found" ? "등록되지 않은 어린이집입니다." : BLOCKED_MESSAGE;
    return { response: NextResponse.json({ ok: false, reason: d.reason, error }, { status }) };
  }
  return { license: d.license };
}

export const NO_STORE = { "cache-control": "no-store" };
