import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { buildLedgerPages, rowCapacity, LedgerTemplateError, comma } from "@/lib/ledger/ledgerHwpx";
import { buildXlsx, colName, ledgerWorkbook, safeSheetName } from "@/lib/ledger/xlsx";
import { buildSampleLedgerHwpx, SAMPLE_LEDGER_ROWS } from "@/lib/hwpx/sample";
import { fillHwpx, inspectHwpx } from "@/lib/hwpx/hwpx";
import type { LedgerRow } from "@/lib/ledger/export";

const row = (i: number, o: Partial<LedgerRow> = {}): LedgerRow => ({
  order_date: `2026-12-${String((i % 28) + 1).padStart(2, "0")}`, order_id: `O${String(i).padStart(3, "0")}`,
  item_name: `우유 ${i}`, quantity: 2, amount: 3000 * i, ledger_category: "meal", ...o,
});
const META = { daycareName: "초록나라어린이집", directorName: "김원장", category: "meal" as const, period: "2026-12", today: "2026-12-31" };

describe("장부 HWPX 값 만들기", () => {
  it("행 수 = 가장 큰 행 번호, 머리 키 무시", () => {
    expect(rowCapacity(["원명", "품명1", "금액1", "품명12", "번호3", "합계", "품명x"])).toBe(12);
    expect(rowCapacity(["원명", "목록"])).toBe(0);
  });

  it("행 수보다 많으면 쪽 나눔: 번호 이어짐, 빈 행은 공백, 쪽합계/합계", () => {
    const ph = ["원명", "장부명", "기간", "합계", "쪽합계", "쪽", "총쪽", ...[1, 2, 3].flatMap((n) => [`번호${n}`, `품명${n}`, `수량${n}`, `단가${n}`, `금액${n}`])];
    const pages = buildLedgerPages([row(1), row(2), row(3), row(4)], META, ph);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toMatchObject({ 원명: "초록나라어린이집", 장부명: "급간식", 기간: "2026년 12월", 합계: "30,000", 쪽합계: "18,000", 쪽: "1", 총쪽: "2", 번호1: "1", 품명3: "우유 3", 단가1: "1,500" });
    expect(pages[1]).toMatchObject({ 번호1: "4", 품명1: "우유 4", 금액1: "12,000", 쪽합계: "12,000", 쪽: "2", 번호2: "", 품명3: "" });
    // 양식에 없는 키(작성일, 구입처1 …)는 넣지 않음
    expect(pages[0]).not.toHaveProperty("작성일");
    expect(pages[0]).not.toHaveProperty("구입처1");
  });

  it("날짜순 정렬, 품목 0건이어도 빈 장부 1쪽", () => {
    const p = buildLedgerPages([row(5, { order_date: "2026-12-20" }), row(6, { order_date: "2026-12-02" })], META, ["품명1", "품명2"]);
    expect([p[0].품명1, p[0].품명2]).toEqual(["우유 6", "우유 5"]);
    expect(buildLedgerPages([], META, ["품명1", "합계"])).toEqual([{ 품명1: "", 합계: "0" }]);
  });

  it("{{목록}} 만 있으면 한 쪽에 줄바꿈 나열, 아무것도 없으면 안내 오류", () => {
    const p = buildLedgerPages([row(1), row(2)], META, ["목록"]);
    expect(p).toEqual([{ 목록: "1. 2026-12-02  우유 1  2개  3,000원\n2. 2026-12-03  우유 2  2개  6,000원" }]);
    expect(() => buildLedgerPages([row(1)], META, ["원명"])).toThrow(LedgerTemplateError);
    expect(comma(1234567.4)).toBe("1,234,567");
  });

  it("샘플 장부 양식에 실제로 채우면 자리표시자가 남지 않음", async () => {
    const tpl = await buildSampleLedgerHwpx();
    const ins = await inspectHwpx(tpl);
    expect(rowCapacity(ins.placeholders)).toBe(SAMPLE_LEDGER_ROWS);
    const rows = Array.from({ length: 20 }, (_, i) => row(i + 1, { item_name: i === 0 ? "A&B <특가>" : `우유 ${i + 1}` }));
    const pages = buildLedgerPages(rows, META, ins.placeholders);
    expect(pages).toHaveLength(2);
    for (const v of pages) {
      const out = await fillHwpx(tpl, v);
      expect(out.missing).toEqual([]);
      const xml = await (await JSZip.loadAsync(out.data)).file("Contents/section0.xml")!.async("string");
      expect(xml).not.toMatch(/\{\{/);
    }
    const first = await (await JSZip.loadAsync((await fillHwpx(tpl, pages[0])).data)).file("Contents/section0.xml")!.async("string");
    expect(first).toContain("A&amp;B &lt;특가&gt;");
    expect(first).toContain("초록나라어린이집 급간식 대장 (2026년 12월)");
  });
});

describe("엑셀(.xlsx)", () => {
  it("열 이름·시트 이름 규칙", () => {
    expect([colName(0), colName(25), colName(26), colName(701)]).toEqual(["A", "Z", "AA", "ZZ"]);
    const used = new Set<string>();
    expect(safeSheetName("급간식/비품:[2026]", used)).toBe("급간식 비품  2026");
    expect(safeSheetName("전체", used)).toBe("전체");
    expect(safeSheetName("전체", used)).toBe("전체 (2)");
  });

  it("전체 탭: 전체 + 품목 있는 장부별 시트, 숫자는 숫자 셀, 문자열은 inlineStr(수식 아님)", async () => {
    const rows = [row(1), row(2, { ledger_category: "book", item_name: "=HYPERLINK(\"x\")" }), row(3, { ledger_category: null })];
    const sheets = ledgerWorkbook(rows, "초록나라 2026-12");
    expect(sheets.map((s) => s.name)).toEqual(["전체", "급간식", "도서", "기타"]);
    const zip = await JSZip.loadAsync(await buildXlsx(sheets));
    expect(zip.file("[Content_Types].xml")).toBeTruthy();
    const wb = await zip.file("xl/workbook.xml")!.async("string");
    expect(wb.match(/<sheet /g)).toHaveLength(4);
    const s1 = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(s1).toContain('<t xml:space="preserve">=HYPERLINK(&quot;x&quot;)</t>');
    expect(s1).not.toContain("<f>");
    expect(s1).toMatch(/<c r="G4" s="3"><v>3000<\/v><\/c>/); // 금액 = 숫자 + #,##0
    expect(s1).toMatch(/<c r="G7" s="5"><v>18000<\/v><\/c>/); // 합계 행
    expect(s1).toContain('ySplit="3"');
  });

  it("장부 탭: 그 장부 시트 1개", () => {
    expect(ledgerWorkbook([row(1)], "t", "meal").map((s) => s.name)).toEqual(["급간식"]);
  });
});
