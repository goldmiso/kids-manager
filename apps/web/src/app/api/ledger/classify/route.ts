// POST /api/ledger/classify  { slug, names: string[], useAi?, apiKey? } → 분류 결과 (무상태)
import { NextResponse, type NextRequest } from "next/server";
import { requireActiveLicense, NO_STORE } from "@/lib/controlPlane/apiGuard";
import { classifyItems } from "@/lib/ledger/pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ ok: false, error: "JSON 본문이 필요합니다." }, { status: 400, headers: NO_STORE });
  const gate = await requireActiveLicense(typeof body.slug === "string" ? body.slug : null);
  if ("response" in gate) return gate.response;

  const names = (Array.isArray(body.names) ? body.names : [])
    .filter((n): n is string => typeof n === "string" && n.trim() !== "")
    .slice(0, 200)
    .map((n) => n.slice(0, 200));
  if (names.length === 0) return NextResponse.json({ ok: false, error: "names 가 비어 있습니다." }, { status: 400, headers: NO_STORE });

  const r = await classifyItems(names, {
    useAi: body.useAi !== false,
    provider: gate.license.tenant_ai_provider,
    apiKey: typeof body.apiKey === "string" ? body.apiKey.slice(0, 200) : undefined,
  });
  return NextResponse.json({ ok: true, ...r }, { headers: NO_STORE });
}
