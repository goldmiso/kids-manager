// 4대 장부 → 원 HWPX 양식 채우기 값 (순수 함수 — 브라우저/테스트 공용)
//
// 양식 작성 규칙 (한글에서 원 장부 양식의 표 각 행에 번호를 붙여 입력):
//   행:   {{번호1}} {{구입일1}} {{구분1}} {{품명1}} {{수량1}} {{단가1}} {{금액1}} {{구입처1}} {{주문번호1}} {{비고1}}
//         {{번호2}} … 처럼 양식의 행 수만큼. 품목이 더 많으면 같은 양식으로 쪽을 나눠 여러 파일을 만듭니다.
//   머리/꼬리: {{원명}} {{장부명}} {{기간}} {{작성일}} {{원장명}} {{합계}} {{쪽합계}} {{건수}} {{쪽}} {{총쪽}}
//   행 번호 없이 {{목록}} 하나만 두면 모든 품목을 줄바꿈으로 나열합니다.
import { LEDGER_LABEL, type LedgerCategory } from "./categories";
import type { LedgerRow } from "./export";

export type MainLedger = Exclude<LedgerCategory, "other">;

/** 장부 → 온보딩 5단계 양식 종류(doc_templates.doc_type) */
export const LEDGER_DOC_TYPE: Record<MainLedger, string> = {
  meal: "meal_expense",
  equipment: "equipment",
  teaching_aid: "teaching_aid",
  book: "book",
};

export const ROW_FIELDS = ["번호", "구입일", "구분", "품명", "수량", "단가", "금액", "구입처", "주문번호", "비고"] as const;
export const HEAD_FIELDS = ["원명", "장부명", "기간", "작성일", "원장명", "합계", "쪽합계", "건수", "쪽", "총쪽", "목록"] as const;

export const comma = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** 양식의 행 수 = 번호가 붙은 행 자리표시자 중 가장 큰 번호 */
export function rowCapacity(placeholders: string[]): number {
  const re = new RegExp(`^(${ROW_FIELDS.join("|")})(\\d{1,3})$`);
  let max = 0;
  for (const p of placeholders) {
    const m = re.exec(p.trim());
    if (m) max = Math.max(max, Number(m[2]));
  }
  return max;
}

export class LedgerTemplateError extends Error {}

export interface LedgerMeta {
  daycareName: string;
  directorName: string;
  category: MainLedger;
  period: string; // '2026-12'
  today: string; // 'YYYY-MM-DD'
  vendor?: string; // 구입처 (기본: 쿠팡)
}

export function periodLabel(ym: string): string {
  const [y, m] = ym.split("-");
  return `${y}년 ${Number(m)}월`;
}

/** 쪽별 치환 값. 양식에 있는 키만 넣어 '문서에 없는 키' 경고를 만들지 않습니다. */
export function buildLedgerPages(rows: LedgerRow[], meta: LedgerMeta, placeholders: string[]): Array<Record<string, string>> {
  const keys = new Set(placeholders.map((p) => p.trim()));
  const cap = rowCapacity(placeholders);
  if (cap === 0 && !keys.has("목록")) {
    throw new LedgerTemplateError("장부 양식에 행 자리표시자가 없습니다. 표의 각 행에 {{품명1}}, {{금액1}} … 처럼 번호를 붙이거나 {{목록}} 을 넣어 주세요.");
  }
  const sorted = [...rows].sort((a, b) => a.order_date.localeCompare(b.order_date) || a.order_id.localeCompare(b.order_id));
  const total = sorted.reduce((s, r) => s + (r.amount || 0), 0);
  const per = cap || Math.max(sorted.length, 1);
  const pageCount = Math.max(1, Math.ceil(sorted.length / per));

  const pages: Array<Record<string, string>> = [];
  for (let p = 0; p < pageCount; p++) {
    const slice = sorted.slice(p * per, (p + 1) * per);
    const head: Record<string, string> = {
      원명: meta.daycareName,
      장부명: LEDGER_LABEL[meta.category],
      기간: periodLabel(meta.period),
      작성일: meta.today,
      원장명: meta.directorName,
      합계: comma(total),
      쪽합계: comma(slice.reduce((s, r) => s + (r.amount || 0), 0)),
      건수: String(sorted.length),
      쪽: String(p + 1),
      총쪽: String(pageCount),
      목록: slice
        .map((r, i) => `${p * per + i + 1}. ${r.order_date}  ${r.item_name}  ${r.quantity ?? 1}개  ${comma(r.amount)}원`)
        .join("\n"),
    };
    const v: Record<string, string> = {};
    for (const [k, val] of Object.entries(head)) if (keys.has(k)) v[k] = val;
    for (let i = 0; i < cap; i++) {
      const r = slice[i];
      const qty = r ? r.quantity || 1 : 0;
      const row: Record<(typeof ROW_FIELDS)[number], string> = r
        ? {
            번호: String(p * per + i + 1),
            구입일: r.order_date,
            구분: LEDGER_LABEL[r.ledger_category ?? meta.category],
            품명: r.item_name,
            수량: String(qty),
            단가: comma(r.amount / qty),
            금액: comma(r.amount),
            구입처: meta.vendor ?? "쿠팡",
            주문번호: r.order_id,
            비고: "",
          }
        : { 번호: "", 구입일: "", 구분: "", 품명: "", 수량: "", 단가: "", 금액: "", 구입처: "", 주문번호: "", 비고: "" };
      for (const f of ROW_FIELDS) if (keys.has(`${f}${i + 1}`)) v[`${f}${i + 1}`] = row[f];
    }
    pages.push(v);
  }
  return pages;
}
