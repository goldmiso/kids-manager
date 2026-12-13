// POST /api/social/instagram  { slug, action: "check" | "publish" | "auto", id?, enable? }
// Authorization: Bearer <원 Supabase 로그인 토큰>
// 원장의 JWT 로 원 DB 에 직접 접근(RLS 적용)하며, 서버는 토큰·글·이미지를 저장하지 않습니다.
import { NextResponse, type NextRequest } from "next/server";
import { requireActiveLicense, NO_STORE } from "@/lib/controlPlane/apiGuard";
import { InstagramError } from "@/lib/social/instagram";
import { TenantRestError, checkConnection, publishNow, setAutoPublish } from "@/lib/social/publisher";
import { cronSecret } from "@/lib/social/cronKey";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status, headers: NO_STORE });

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("JSON 본문이 필요합니다.", 400);
  const gate = await requireActiveLicense(typeof body.slug === "string" ? body.slug : null);
  if ("response" in gate) return gate.response;

  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!jwt || jwt.length > 4096) return fail("로그인이 필요합니다.", 401);
  const t = gate.license;

  try {
    if (body.action === "check") {
      const r = await checkConnection(t, jwt);
      return NextResponse.json({ ok: true, ...r }, { headers: NO_STORE });
    }
    if (body.action === "publish") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!UUID.test(id)) return fail("게시할 글 id 가 올바르지 않습니다.", 400);
      const r = await publishNow(t, jwt, id);
      return NextResponse.json({ ok: true, ...r }, { headers: NO_STORE });
    }
    if (body.action === "auto") {
      const enable = body.enable === true;
      const secret = cronSecret();
      if (enable && !secret) return fail("서버에 CRON_SECRET(16자 이상)이 설정되지 않아 자동 게시를 켤 수 없습니다. 관리자에게 문의하세요.", 503);
      await setAutoPublish(t, jwt, enable, secret ?? "");
      return NextResponse.json({ ok: true, enabled: enable }, { headers: NO_STORE });
    }
    return fail("action 은 check | publish | auto", 400);
  } catch (e) {
    if (e instanceof InstagramError || e instanceof TenantRestError) return fail(e.message, e.status);
    console.error("[api/social/instagram]", e);
    return fail("인스타 처리 중 오류가 발생했습니다.", 502);
  }
}
