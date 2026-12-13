// GET /api/hwpx/sample — 테스트용 관찰일지 샘플 양식 (.hwpx) 다운로드 (개인정보 없음)
import { NextResponse } from "next/server";
import { buildSampleHwpx } from "@/lib/hwpx/sample";

export const runtime = "nodejs";

export async function GET() {
  const data = await buildSampleHwpx();
  const name = "관찰일지_샘플양식.hwpx";
  return new NextResponse(Buffer.from(data), {
    headers: {
      "content-type": "application/hwp+zip",
      "content-disposition": `attachment; filename="observation_sample.hwpx"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "public, max-age=3600",
    },
  });
}
