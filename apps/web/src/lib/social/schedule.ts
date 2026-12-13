// 게시 예약 시각 (한국 시간 기준) — 순수 함수

export const DEFAULT_POST_HOUR = 21; // 밤 9시 (Vercel 크론: 매일 12:00 UTC = 21:00 KST)
const KST_MS = 9 * 60 * 60 * 1000;

/** 'YYYY-MM-DD' + 시(KST) → ISO 문자열 */
export function kstToIso(date: string, hour = DEFAULT_POST_HOUR): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("날짜 형식은 YYYY-MM-DD 입니다.");
  const h = Math.min(23, Math.max(0, Math.trunc(hour)));
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, h) - KST_MS).toISOString();
}

/** ISO → { date: 'YYYY-MM-DD', hour } (KST) */
export function isoToKst(iso: string): { date: string; hour: number } {
  const k = new Date(new Date(iso).getTime() + KST_MS);
  return { date: k.toISOString().slice(0, 10), hour: k.getUTCHours() };
}

/** 기본 예약일: 오늘 밤 9시가 아직 안 지났으면 오늘, 지났으면 내일 (KST) */
export function defaultPostDate(now: Date = new Date(), hour = DEFAULT_POST_HOUR): string {
  const k = new Date(now.getTime() + KST_MS);
  if (k.getUTCHours() >= hour) k.setUTCDate(k.getUTCDate() + 1);
  return k.toISOString().slice(0, 10);
}

/** 화면 표시용: '12월 14일(월) 밤 9시' */
export function formatKst(iso: string | null): string {
  if (!iso) return "-";
  const { date, hour } = isoToKst(iso);
  const [, m, d] = date.split("-").map(Number);
  const dow = "일월화수목금토"[new Date(`${date}T00:00:00Z`).getUTCDay()];
  const part = hour < 12 ? "오전" : hour >= 18 ? "밤" : "오후";
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${m}월 ${d}일(${dow}) ${part} ${h12}시`;
}
