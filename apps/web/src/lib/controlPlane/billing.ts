// 월 과금 요약 (순수 함수 — /admin 대시보드·테스트 공용)
import { evaluateLicense, todayKst, type DaycareLicense } from "@/lib/license";

export interface BillingSummary {
  monthlyRevenue: number; // 접속 가능한 유료 원의 월 요금 합계
  payingCount: number;
  expiringSoon: DaycareLicense[]; // 오늘~7일 내 만료 (접속 가능 상태)
  overdue: DaycareLicense[]; // 만료됐지만 정지되지 않은 원 (입금 확인 필요)
}

export function daysUntil(date: string, today: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export function summarizeBilling(licenses: DaycareLicense[], now: Date = new Date(), soonDays = 7): BillingSummary {
  const today = todayKst(now);
  const out: BillingSummary = { monthlyRevenue: 0, payingCount: 0, expiringSoon: [], overdue: [] };
  for (const l of licenses) {
    const ok = evaluateLicense(l, now).ok;
    if (ok && l.status === "active" && (l.monthly_fee ?? 0) > 0) {
      out.monthlyRevenue += l.monthly_fee ?? 0;
      out.payingCount++;
    }
    if (!l.expires_at || l.status === "suspended") continue;
    const d = daysUntil(l.expires_at, today);
    if (d < 0) out.overdue.push(l);
    else if (d <= soonDays) out.expiringSoon.push(l);
  }
  const byExp = (a: DaycareLicense, b: DaycareLicense) => (a.expires_at ?? "").localeCompare(b.expires_at ?? "");
  out.expiringSoon.sort(byExp);
  out.overdue.sort(byExp);
  return out;
}
