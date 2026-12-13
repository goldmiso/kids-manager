// POST /api/admin/tenant-ping { url, anonKey }
// 원 Supabase 에 tenant_init.sql 이 적용됐는지 확인 (업무 데이터는 조회하지 않음)
import { NextResponse, type NextRequest } from "next/server";
import { validateTenantUrl } from "@/lib/license";

export async function POST(req: NextRequest) {
  const { url, anonKey } = (await req.json().catch(() => ({}))) as { url?: string; anonKey?: string };
  const base = String(url ?? "").replace(/\/+$/, "");
  const urlErr = validateTenantUrl(base);
  if (urlErr || !anonKey) return NextResponse.json({ ok: false, error: urlErr ?? "anon key 가 필요합니다." }, { status: 400 });
  try {
    const res = await fetch(`${base}/rest/v1/rpc/km_setup_state`, {
      method: "POST",
      headers: { apikey: anonKey, authorization: `Bearer ${anonKey}`, "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const state = await res.json();
      return NextResponse.json({ ok: true, schemaInstalled: true, state });
    }
    if (res.status === 401 || res.status === 403) {
      return NextResponse.json({ ok: false, error: "anon key 가 올바르지 않습니다 (401)." });
    }
    if (res.status === 404) {
      return NextResponse.json({ ok: false, schemaInstalled: false, error: "연결은 되지만 tenant_init.sql 이 아직 실행되지 않았습니다." });
    }
    return NextResponse.json({ ok: false, error: `응답 코드 ${res.status}` });
  } catch {
    return NextResponse.json({ ok: false, error: "원 Supabase 에 연결할 수 없습니다 (URL 확인)." });
  }
}
