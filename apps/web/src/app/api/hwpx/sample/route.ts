// GET /api/hwpx/sample            — 관찰일지 샘플 양식 (.hwpx)
// GET /api/hwpx/sample?type=ledger — 4대 장부 샘플 양식 ({{품명1}} … 행 자리표시자)
// 개인정보 없는 데모 양식입니다.
import { NextResponse, type NextRequest } from "next/server";
import { buildSampleHwpx, buildSampleLedgerHwpx } from "@/lib/hwpx/sample";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const ledger = req.nextUrl.searchParams.get("type") === "ledger";
  const data = ledger ? await buildSampleLedgerHwpx() : await buildSampleHwpx();
  const name = ledger ? "장부_샘플양식.hwpx" : "관찰일지_샘플양식.hwpx";
  const ascii = ledger ? "ledger_sample.hwpx" : "observation_sample.hwpx";
  return new NextResponse(Buffer.from(data), {
    headers: {
      "content-type": "application/hwp+zip",
      "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "public, max-age=3600",
    },
  });
}
