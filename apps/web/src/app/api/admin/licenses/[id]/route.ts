import { NextResponse, type NextRequest } from "next/server";
import { DuplicateError, NotFoundError, getLicenseStore } from "@/lib/controlPlane/store";
import { parseLicensePatch } from "@/lib/controlPlane/adminInput";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ ok: false, error: "JSON 본문이 필요합니다." }, { status: 400 });
  const parsed = parseLicensePatch(body, false);
  if (parsed.error) return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  if (Object.keys(parsed.value!).length === 0) return NextResponse.json({ ok: false, error: "변경할 항목이 없습니다." }, { status: 400 });
  try {
    const license = await getLicenseStore().update(id, parsed.value!);
    return NextResponse.json({ ok: true, license });
  } catch (e) {
    if (e instanceof NotFoundError) return NextResponse.json({ ok: false, error: e.message }, { status: 404 });
    if (e instanceof DuplicateError) return NextResponse.json({ ok: false, error: e.message }, { status: 409 });
    console.error("[admin/licenses PATCH]", e);
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  await getLicenseStore().remove(id);
  return NextResponse.json({ ok: true });
}
