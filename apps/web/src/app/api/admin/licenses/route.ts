import { NextResponse, type NextRequest } from "next/server";
import { DuplicateError, getLicenseStore } from "@/lib/controlPlane/store";
import { parseLicenseInput } from "@/lib/controlPlane/adminInput";
import { NO_STORE } from "@/lib/controlPlane/apiGuard";

export const dynamic = "force-dynamic";

export async function GET() {
  const store = getLicenseStore();
  return NextResponse.json({ ok: true, storeKind: store.kind, licenses: await store.list() }, { headers: NO_STORE });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ ok: false, error: "JSON 본문이 필요합니다." }, { status: 400 });
  const parsed = parseLicenseInput(body);
  if (parsed.error) return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  try {
    const license = await getLicenseStore().create(parsed.value!);
    return NextResponse.json({ ok: true, license }, { status: 201 });
  } catch (e) {
    if (e instanceof DuplicateError) return NextResponse.json({ ok: false, error: e.message }, { status: 409 });
    console.error("[admin/licenses POST]", e);
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}
