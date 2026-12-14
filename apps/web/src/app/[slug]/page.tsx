"use client";
import Link from "next/link";
import { useTenant } from "@/components/TenantProvider";
import AuthGate from "@/components/AuthGate";

export default function TenantHome() {
  const { info, profile, member } = useTenant();
  const base = `/${info.slug}`;
  const canSetup = member?.role === "director" || member?.role === "vice_director";
  return (
    <AuthGate>
      <h1>{profile?.name ?? info.daycareName}</h1>
      <p className="muted">
        {member?.name}님 환영합니다 · 이용 기간 {info.expiresAt ? `~ ${info.expiresAt}` : "무기한"}
      </p>
      {!profile && (canSetup
        ? <div className="alert info">아직 초기 세팅이 되지 않았습니다. <Link href={`${base}/onboarding`}>6단계 초기 세팅 시작하기 →</Link></div>
        : <div className="alert info">원장님이 아직 초기 세팅을 마치지 않았습니다. 기본정보·양식이 등록되면 모든 기능을 쓸 수 있습니다.</div>
      )}
      <div className="grid cols-2">
        {canSetup && <Link className="tile" href={`${base}/onboarding`}><div className="t">초기 세팅 (6단계)</div><div className="small muted">기본정보·로고·직인·교사·양식·AI</div></Link>}
        <Link className="tile" href={`${base}/docs`}><div className="t">관찰일지 HWPX</div><div className="small muted">키워드 → AI 초안 → 원 양식 .hwpx 다운로드</div></Link>
        <Link className="tile" href={`${base}/coupang`}><div className="t">쿠팡 4대 장부</div><div className="small muted">주문 가져오기 → 급간식·비품·교구·도서 자동 분류 → 엑셀·HWPX·인쇄</div></Link>
        <Link className="tile" href={`${base}/social`}><div className="t">카드뉴스·인스타</div><div className="small muted">주제 → AI 카드뉴스 → 원장 승인 → 밤 9시 인스타 자동 게시</div></Link>
      </div>
    </AuthGate>
  );
}
