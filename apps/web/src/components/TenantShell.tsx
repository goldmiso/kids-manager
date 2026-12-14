"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTenant } from "./TenantProvider";

const NAV = [
  ["", "홈"],
  ["onboarding", "초기 세팅"],
  ["docs", "관찰일지 HWPX"],
  ["coupang", "쿠팡 4대 장부"],
  ["social", "카드뉴스·인스타"],
] as const;

export default function TenantShell({ children }: { children: React.ReactNode }) {
  const { info, profile, logoUrl, session, client, member } = useTenant();
  const pathname = usePathname();
  const base = `/${info.slug}`;
  const canSetup = member?.role === "director" || member?.role === "vice_director";
  const soon = info.expiresAt ? daysLeft(info.expiresAt) : null;

  return (
    <>
      {info.status === "trial" && (
        <div className="banner-dev">체험판 이용 중{info.expiresAt ? ` · ${info.expiresAt} 까지` : ""}</div>
      )}
      {info.status === "active" && soon !== null && soon <= 7 && (
        <div className="banner-dev">이용 기간이 {soon}일 남았습니다 ({info.expiresAt}).</div>
      )}
      <header className="topbar">
        <Link href={base} className="brand">
          {logoUrl ? <img src={logoUrl} alt="" /> : <span className="dot" />}
          {profile?.name ?? info.daycareName}
        </Link>
        <nav className="row" style={{ gap: 4 }}>
          {NAV.filter(([p]) => p !== "onboarding" || canSetup).map(([p, label]) => {
            const href = p ? `${base}/${p}` : base;
            const on = pathname === href;
            return (
              <Link key={p} href={href} className={`btn sm ${on ? "" : "ghost"}`}>{label}</Link>
            );
          })}
        </nav>
        <div className="row small">
          {session && (
            <>
              <span className="muted">{member?.name ?? session.user.email}</span>
              <button className="btn ghost sm" onClick={() => client.auth.signOut()}>로그아웃</button>
            </>
          )}
        </div>
      </header>
      <main className="container">{children}</main>
    </>
  );
}

function daysLeft(date: string): number {
  const ms = new Date(`${date}T23:59:59+09:00`).getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / 86_400_000));
}
