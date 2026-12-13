// GET /api/social/cron — Vercel Cron (vercel.json: 매일 12:00 UTC = 21:00 KST)
// 활성 라이선스 원마다 원 DB 의 km_social_claim_due RPC 로 게시 시각이 지난 승인 건을 잡아 인스타에 게시합니다.
// 응답·로그에는 원 slug 와 건수만 남기며, 글·토큰·이미지는 저장하지 않습니다.
import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getLicenseStore } from "@/lib/controlPlane/store";
import { evaluateLicense } from "@/lib/license";
import { cronSecret } from "@/lib/social/cronKey";
import { runTenantAutoPublish, type TenantRunResult } from "@/lib/social/publisher";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const CONCURRENCY = 4;

function authorized(header: string | null, secret: string): boolean {
  const a = Buffer.from(header ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: NextRequest) {
  const secret = cronSecret();
  if (!secret) return NextResponse.json({ ok: false, error: "CRON_SECRET 미설정" }, { status: 503 });
  if (!authorized(req.headers.get("authorization"), secret)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const now = new Date();
  const tenants = (await getLicenseStore().list()).filter((l) => evaluateLicense(l, now).ok);
  const results: TenantRunResult[] = [];
  let next = 0;
  async function worker() {
    while (next < tenants.length) {
      const t = tenants[next++];
      try {
        results.push(await runTenantAutoPublish(t, secret!));
      } catch (e) {
        results.push({ slug: t.slug, posted: 0, failed: 0, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tenants.length) }, worker));

  const summary = {
    tenants: tenants.length,
    posted: results.reduce((s, r) => s + r.posted, 0),
    failed: results.reduce((s, r) => s + r.failed, 0),
  };
  const active = results.filter((r) => r.posted || r.failed || r.error);
  console.log("[social/cron]", JSON.stringify({ ...summary, details: active }));
  return NextResponse.json({ ok: true, ...summary, details: active }, { headers: { "cache-control": "no-store" } });
}
