// 최소 XLSX(Office Open XML) 작성기 — 의존성 없이 JSZip 으로 생성 (브라우저/테스트 공용)
// 문자열은 inlineStr 로 넣어 수식으로 해석되지 않습니다 (CSV 와 달리 수식 주입 걱정 없음).
import JSZip from "jszip";
import { LEDGER_CATEGORIES, LEDGER_LABEL } from "./categories";
import type { LedgerRow } from "./export";

export type Cell = string | number | null | undefined;
export type CellStyle = "normal" | "title" | "header" | "money" | "totalLabel" | "totalMoney" | "cell";

export interface Sheet {
  name: string;
  rows: Array<Array<Cell | { v: Cell; s: CellStyle }>>;
  widths?: number[];
  freezeRows?: number;
}

const STYLE_ID: Record<CellStyle, number> = { normal: 0, title: 1, header: 2, money: 3, totalLabel: 4, totalMoney: 5, cell: 6 };

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
    // XML 1.0 에서 허용되지 않는 제어문자 제거
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

export function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export function safeSheetName(name: string, used: Set<string>): string {
  const base = name.replace(/[\[\]:*?/\\]/g, " ").trim().slice(0, 31) || "Sheet";
  let n = base, i = 2;
  while (used.has(n.toLowerCase())) n = `${base.slice(0, 28)} (${i++})`;
  used.add(n.toLowerCase());
  return n;
}

function sheetXml(sh: Sheet): string {
  const rows = sh.rows.map((row, ri) => {
    const cells = row.map((raw, ci) => {
      const { v, s } = raw !== null && typeof raw === "object" ? raw : { v: raw, s: typeof raw === "number" ? "cell" as CellStyle : "normal" as CellStyle };
      if (v === null || v === undefined || v === "") return STYLE_ID[s] ? `<c r="${colName(ci)}${ri + 1}" s="${STYLE_ID[s]}"/>` : "";
      const ref = `${colName(ci)}${ri + 1}`;
      const st = STYLE_ID[s] ? ` s="${STYLE_ID[s]}"` : "";
      if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"${st}><v>${v}</v></c>`;
      return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
    }).join("");
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join("");
  const cols = sh.widths?.length
    ? `<cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`
    : "";
  const fr = sh.freezeRows ?? 0;
  const view = fr
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${fr}" topLeftCell="A${fr + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${view}${cols}<sheetData>${rows}</sheetData>` +
    `<pageMargins left="0.5" right="0.5" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="맑은 고딕"/></font><font><b/><sz val="11"/><name val="맑은 고딕"/></font><font><b/><sz val="14"/><name val="맑은 고딕"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF2F7"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFB0B7C3"/></left><right style="thin"><color rgb="FFB0B7C3"/></right><top style="thin"><color rgb="FFB0B7C3"/></top><bottom style="thin"><color rgb="FFB0B7C3"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="164" fontId="1" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

export async function buildXlsx(sheets: Sheet[]): Promise<Uint8Array> {
  if (!sheets.length) throw new Error("시트가 없습니다.");
  const used = new Set<string>();
  const named = sheets.map((s) => ({ ...s, name: safeSheetName(s.name, used) }));
  const zip = new JSZip();
  zip.file("[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    named.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
    `</Types>`);
  zip.file("_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file("xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    named.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
    `</sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    named.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
    `<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  zip.file("xl/styles.xml", STYLES);
  named.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)));
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/** 장부 → 시트 (제목 · 머리글 · 품목 · 합계) */
export function ledgerSheet(name: string, title: string, rows: LedgerRow[]): Sheet {
  const sorted = [...rows].sort((a, b) => a.order_date.localeCompare(b.order_date) || a.order_id.localeCompare(b.order_id));
  const header = ["번호", "구입일", "구분", "품명", "수량", "단가(원)", "금액(원)", "구입처", "주문번호"].map((v) => ({ v, s: "header" as const }));
  const body = sorted.map((r, i) => {
    const q = r.quantity || 1;
    return [
      { v: i + 1, s: "cell" as const }, { v: r.order_date, s: "cell" as const }, { v: LEDGER_LABEL[r.ledger_category ?? "other"], s: "cell" as const },
      { v: r.item_name, s: "cell" as const }, { v: q, s: "cell" as const }, { v: Math.round(r.amount / q), s: "money" as const },
      { v: r.amount, s: "money" as const }, { v: "쿠팡", s: "cell" as const }, { v: r.order_id, s: "cell" as const },
    ];
  });
  const totalLabel = { v: "", s: "totalLabel" as const };
  const total = [
    totalLabel, totalLabel, totalLabel, { v: "합계", s: "totalLabel" as const },
    { v: sorted.reduce((s, r) => s + (r.quantity || 1), 0), s: "totalLabel" as const }, totalLabel,
    { v: sorted.reduce((s, r) => s + r.amount, 0), s: "totalMoney" as const }, totalLabel, totalLabel,
  ];
  return {
    name,
    rows: [[{ v: title, s: "title" }], [], header, ...body, total],
    widths: [6, 12, 9, 48, 7, 12, 13, 9, 20],
    freezeRows: 3,
  };
}

/** 전체 탭: '전체' 시트 + 품목이 있는 장부별 시트, 장부 탭: 그 장부 1개 시트 */
export function ledgerWorkbook(rows: LedgerRow[], titlePrefix: string, only?: LedgerRow["ledger_category"]): Sheet[] {
  if (only) return [ledgerSheet(LEDGER_LABEL[only], `${titlePrefix} ${LEDGER_LABEL[only]} 장부`, rows)];
  const sheets = [ledgerSheet("전체", `${titlePrefix} 구매 전체`, rows)];
  for (const c of LEDGER_CATEGORIES) {
    const list = rows.filter((r) => (r.ledger_category ?? "other") === c);
    if (list.length) sheets.push(ledgerSheet(LEDGER_LABEL[c], `${titlePrefix} ${LEDGER_LABEL[c]} 장부`, list));
  }
  return sheets;
}
