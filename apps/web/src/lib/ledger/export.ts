// 장부 CSV 출력 (엑셀에서 바로 열리도록 UTF-8 BOM)
import { LEDGER_LABEL, type LedgerCategory } from "./categories";

export interface LedgerRow {
  order_date: string;
  order_id: string;
  item_name: string;
  quantity: number | null;
  amount: number;
  ledger_category: LedgerCategory | null;
}

function cell(v: string | number | null | undefined): string {
  const s = v == null ? "" : String(v);
  // 수식 주입 방지 (=, +, -, @ 로 시작하는 값)
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function ledgerToCsv(rows: LedgerRow[], title: string): string {
  const sorted = [...rows].sort((a, b) => a.order_date.localeCompare(b.order_date) || a.order_id.localeCompare(b.order_id));
  const total = sorted.reduce((s, r) => s + (r.amount || 0), 0);
  const lines = [
    [title],
    ["번호", "구입일", "구분", "품명", "수량", "금액(원)", "주문번호"],
    ...sorted.map((r, i) => [
      i + 1, r.order_date, LEDGER_LABEL[r.ledger_category ?? "other"], r.item_name, r.quantity ?? 1, r.amount, r.order_id,
    ]),
    ["", "", "", "합계", sorted.reduce((s, r) => s + (r.quantity ?? 1), 0), total, ""],
  ];
  return "﻿" + lines.map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
}

export function monthRange(ym: string): { from: string; to: string } {
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, "0")}` };
}
