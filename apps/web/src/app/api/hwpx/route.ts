// POST /api/hwpx  (multipart/form-data)
//   slug       : 원 slug (라이선스 확인)
//   mode       : "inspect" | "fill"
//   template   : .hwpx 파일
//   values     : JSON {"아동명":"김하늘", ...}            (fill)
//   sealTarget : 양식 내 직인 자리 이미지 경로 (BinData/..)  (fill, 선택)
//   seal       : 직인 이미지 파일                         (fill, 선택)
// 모든 처리는 메모리 안에서만 이루어지고 즉시 응답합니다 (저장소 0B).
import { NextResponse, type NextRequest } from "next/server";
import { requireActiveLicense, NO_STORE } from "@/lib/controlPlane/apiGuard";
import { HwpxError, fillHwpx, inspectHwpx, type ImageReplacement } from "@/lib/hwpx/hwpx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_TEMPLATE = 10 * 1024 * 1024;
const MAX_SEAL = 2 * 1024 * 1024;

function bad(error: string, status = 400) {
  return NextResponse.json({ ok: false, error }, { status, headers: NO_STORE });
}

function asciiFallback(name: string) {
  return name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
}

export async function POST(req: NextRequest) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return bad("multipart/form-data 형식이어야 합니다.");
  }
  const gate = await requireActiveLicense(String(form.get("slug") ?? ""));
  if ("response" in gate) return gate.response;

  const template = form.get("template");
  if (!(template instanceof Blob)) return bad("template(.hwpx) 파일이 필요합니다.");
  if (template.size > MAX_TEMPLATE) return bad("양식 파일은 10MB 이하여야 합니다.", 413);
  const buf = new Uint8Array(await template.arrayBuffer());
  const mode = String(form.get("mode") ?? "fill");

  try {
    if (mode === "inspect") {
      return NextResponse.json({ ok: true, ...(await inspectHwpx(buf)) }, { headers: NO_STORE });
    }

    let values: Record<string, string> = {};
    try {
      const parsed = JSON.parse(String(form.get("values") ?? "{}"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        values = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, v == null ? "" : String(v)]));
      }
    } catch {
      return bad("values 는 JSON 객체여야 합니다.");
    }

    const images: ImageReplacement[] = [];
    const seal = form.get("seal");
    const sealTarget = String(form.get("sealTarget") ?? "").trim();
    if (seal instanceof Blob && seal.size > 0 && sealTarget) {
      if (seal.size > MAX_SEAL) return bad("직인 이미지는 2MB 이하여야 합니다.", 413);
      images.push({ target: sealTarget, data: new Uint8Array(await seal.arrayBuffer()), mime: seal.type || "image/png" });
    }

    const result = await fillHwpx(buf, values, { images });
    const rawName = String(form.get("filename") ?? "") || (template instanceof File ? template.name : "document.hwpx");
    const filename = rawName.toLowerCase().endsWith(".hwpx") ? rawName : `${rawName}.hwpx`;
    return new NextResponse(Buffer.from(result.data), {
      headers: {
        ...NO_STORE,
        "content-type": "application/hwp+zip",
        "content-disposition": `attachment; filename="${asciiFallback(filename)}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "x-hwpx-replaced": String(result.replaced),
        "x-hwpx-missing": encodeURIComponent(JSON.stringify(result.missing)),
      },
    });
  } catch (e) {
    if (e instanceof HwpxError) return bad(e.message, 422);
    console.error("[api/hwpx]", e);
    return bad("HWPX 처리 중 오류가 발생했습니다.", 500);
  }
}
