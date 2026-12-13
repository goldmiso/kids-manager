"use client";
// 브라우저 → /api/hwpx 호출 헬퍼 (서버는 메모리에서만 처리 후 즉시 응답)

export interface InspectResponse {
  placeholders: string[];
  images: { path: string; size: number }[];
}

export async function inspectTemplate(slug: string, template: Blob): Promise<InspectResponse> {
  const fd = new FormData();
  fd.set("slug", slug);
  fd.set("mode", "inspect");
  fd.set("template", template, "template.hwpx");
  const res = await fetch("/api/hwpx", { method: "POST", body: fd });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) throw new Error(j.error ?? `양식 검사 실패 (${res.status})`);
  return j as InspectResponse;
}

export interface FillResponse {
  blob: Blob;
  replaced: number;
  missing: string[];
}

export async function fillTemplate(opts: {
  slug: string;
  template: Blob;
  values: Record<string, string>;
  filename: string;
  seal?: { target: string; image: Blob } | null;
}): Promise<FillResponse> {
  const fd = new FormData();
  fd.set("slug", opts.slug);
  fd.set("mode", "fill");
  fd.set("template", opts.template, "template.hwpx");
  fd.set("values", JSON.stringify(opts.values));
  fd.set("filename", opts.filename);
  if (opts.seal) {
    fd.set("sealTarget", opts.seal.target);
    fd.set("seal", opts.seal.image, "seal");
  }
  const res = await fetch("/api/hwpx", { method: "POST", body: fd });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error ?? `HWPX 생성 실패 (${res.status})`);
  }
  let missing: string[] = [];
  try {
    missing = JSON.parse(decodeURIComponent(res.headers.get("x-hwpx-missing") ?? "%5B%5D"));
  } catch { /* ignore */ }
  return { blob: await res.blob(), replaced: Number(res.headers.get("x-hwpx-replaced") ?? 0), missing };
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
