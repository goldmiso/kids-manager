// POST /api/ledger/extract  { slug, blocks: [{orderId?, text}], useAi?, apiKey? }
// 쿠팡 주문목록 텍스트를 해석·분류해 purchase_records 형태로 돌려줍니다.
// 저장은 하지 않습니다 — 호출한 쪽(크롬 확장/웹)이 원 DB 에 직접 저장합니다.
import { NextResponse, type NextRequest } from "next/server";
import { requireActiveLicense, NO_STORE } from "@/lib/controlPlane/apiGuard";
import { parseCoupangBlocks, type OrderBlock } from "@/lib/ledger/coupangParser";
import { classifyItems } from "@/lib/ledger/pipeline";
import { AI_PROVIDERS, type AiProvider } from "@/lib/license";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_TEXT = 400_000;

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ ok: false, error: "JSON 본문이 필요합니다." }, { status: 400, headers: NO_STORE });
  const gate = await requireActiveLicense(typeof body.slug === "string" ? body.slug : null);
  if ("response" in gate) return gate.response;

  const raw = Array.isArray(body.blocks) ? body.blocks : [];
  let total = 0;
  const blocks: OrderBlock[] = [];
  for (const b of raw.slice(0, 500) as Array<Record<string, unknown>>) {
    const text = typeof b?.text === "string" ? b.text : "";
    total += text.length;
    if (total > MAX_TEXT) {
      return NextResponse.json({ ok: false, error: "한 번에 보낼 수 있는 주문 텍스트 양을 초과했습니다." }, { status: 413, headers: NO_STORE });
    }
    blocks.push({ text, orderId: typeof b?.orderId === "string" ? b.orderId : null });
  }
  if (blocks.length === 0) return NextResponse.json({ ok: false, error: "blocks 가 비어 있습니다." }, { status: 400, headers: NO_STORE });

  const parsed = parseCoupangBlocks(blocks);
  const provider = (AI_PROVIDERS as string[]).includes(String(body.provider)) ? (body.provider as AiProvider) : gate.license.tenant_ai_provider;
  const cls = await classifyItems(parsed.items.map((i) => i.item_name), {
    useAi: body.useAi !== false,
    provider,
    apiKey: typeof body.apiKey === "string" ? body.apiKey.slice(0, 200) : undefined,
  });

  const records = parsed.items.map((it, i) => ({
    ...it,
    ledger_category: cls.results[i].category,
    classified_by: cls.results[i].source,
  }));
  const warnings = [...parsed.warnings, ...(cls.warning ? [cls.warning] : [])];
  return NextResponse.json({ ok: true, records, aiUsed: cls.aiUsed, warnings }, { headers: NO_STORE });
}
