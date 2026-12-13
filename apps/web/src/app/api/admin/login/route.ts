import { NextResponse, type NextRequest } from "next/server";
import {
  ADMIN_COOKIE, ADMIN_SESSION_SECONDS, createAdminToken, isAdminConfigured, verifyAdminPassword,
} from "@/lib/adminAuth";

export async function POST(req: NextRequest) {
  if (!isAdminConfigured()) {
    return NextResponse.json({ ok: false, error: "서버에 ADMIN_PASSWORD 환경변수가 설정되지 않았습니다." }, { status: 503 });
  }
  const { password } = (await req.json().catch(() => ({}))) as { password?: string };
  if (!password || !(await verifyAdminPassword(password))) {
    await new Promise((r) => setTimeout(r, 400)); // 무차별 대입 완화
    return NextResponse.json({ ok: false, error: "비밀번호가 올바르지 않습니다." }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE, await createAdminToken(), {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ADMIN_SESSION_SECONDS,
  });
  return res;
}
