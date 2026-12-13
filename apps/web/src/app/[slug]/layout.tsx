// [App Plane] /{slug} — 접속 시 Control Plane 에서 라이선스 확인 후
// 활성 원이면 그 원의 Supabase URL/anon key 를 TenantProvider 로 넘겨 동적 클라이언트를 생성합니다.
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { checkLicenseBySlug } from "@/lib/controlPlane/check";
import { BLOCKED_MESSAGE, toPublicTenantInfo } from "@/lib/license";
import { TenantProvider } from "@/components/TenantProvider";
import TenantShell from "@/components/TenantShell";

export const dynamic = "force-dynamic";

type Props = { children: React.ReactNode; params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const d = await checkLicenseBySlug(decodeURIComponent(slug));
  return { title: d.ok ? `${d.license.daycare_name} · kids-manager` : "kids-manager" };
}

export default async function SlugLayout({ children, params }: Props) {
  const { slug: raw } = await params;
  const slug = decodeURIComponent(raw).toLowerCase();
  const d = await checkLicenseBySlug(slug);

  if (!d.ok && d.reason === "not_found") notFound();
  if (!d.ok) {
    return (
      <main className="blocked">
        <div className="card" style={{ maxWidth: 440 }}>
          <h1 style={{ fontSize: "1.3rem" }}>{d.license?.daycare_name ?? slug}</h1>
          <p className="alert error" role="alert">{BLOCKED_MESSAGE}</p>
          <p className="small muted">
            {d.reason === "suspended" ? "이용이 일시 정지된 상태입니다." : `이용 기간: ~ ${d.license?.expires_at}`}
          </p>
        </div>
      </main>
    );
  }

  return (
    <TenantProvider info={toPublicTenantInfo(d.license)}>
      <TenantShell>{children}</TenantShell>
    </TenantProvider>
  );
}
