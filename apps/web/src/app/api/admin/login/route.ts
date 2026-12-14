import { NextResponse, type NextRequest } from "next/server";
import {
  ADMIN_COOKIE, ADMIN_SESSION_SECONDS, LoginLimiter, adminConfigError, createAdminToken, verifyAdminPassword,
} from "@/lib/adminAuth";

const limiter = new LoginLimiter();

function clientIp(req: NextRequest): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
}

export async function POST(req: NextRequest) {
  const cfgErr = adminConfigError();
  if (cfgErr) return NextResponse.json({ ok: false, error: cfgErr }, { status: 503 });
  const ip = clientIp(req);
  if (limiter.blocked(ip)) {
    return NextResponse.json({ ok: false, error: "로그인 실패가 너무 많습니다. 10분 뒤 다시 시도하세요." }, { status: 429 });
  }
  const { password } = (await req.json().catch(() => ({}))) as { password?: string };
  if (!password || password.length > 256 || !(await verifyAdminPassword(password))) {
    limiter.fail(ip);
    await new Promise((r) => setTimeout(r, 400)); // 무차별 대입 완화
    return NextResponse.json({ ok: false, error: "비밀번호가 올바르지 않습니다." }, { status: 401 });
  }
  limiter.reset(ip);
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
