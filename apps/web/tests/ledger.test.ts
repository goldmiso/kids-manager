import { describe, expect, it, vi } from "vitest";
import { classifyByRules } from "@/lib/ledger/categories";
import { parseCoupangBlocks, parseCoupangText } from "@/lib/ledger/coupangParser";
import { parseClassifyResponse } from "@/lib/ledger/aiClassify";
import { classifyItems } from "@/lib/ledger/pipeline";
import { ledgerToCsv, monthRange } from "@/lib/ledger/export";

// 쿠팡 주문목록 화면을 복사(Ctrl+A, Ctrl+C)했을 때의 텍스트 형태를 본뜬 예시
const PAGE = `마이쿠팡
주문목록
2026. 12. 3 주문
주문 상세보기
배송완료 · 12/4(목) 도착
서울우유 나100% 우유, 1000ml, 2개
5,980 원 · 2 개
장바구니 담기
곰곰 무농약 바나나, 1.2kg, 1개
4,490 원 · 1 개
장바구니 담기
배송조회
교환, 반품 신청
리뷰 작성하기
2026. 11. 28 주문
주문 상세보기
배송완료
코멧 물티슈 캡형 100매, 10개
9,900원
2 개
아이코닉 원목 자석 블록 교구 60pcs
32,000 원 · 1 개
`;

describe("키워드 분류", () => {
  it.each([
    ["서울우유 나100% 우유, 1000ml", "meal"],
    ["곰곰 무농약 바나나 1.2kg", "meal"],
    ["코멧 물티슈 캡형 100매", "equipment"],
    ["원목 자석 블록 교구 60pcs", "teaching_aid"],
    ["사계절 그림책 전집 10권", "book"],
    ["유아 원목 책상 의자 세트", "equipment"],
  ])("%s → %s", (name, cat) => {
    const r = classifyByRules(name);
    expect(r.category).toBe(cat);
    expect(r.confident).toBe(true);
  });
  it("단서 없음 → other, 미확정", () => expect(classifyByRules("ABC-123 멀티 어댑터")).toMatchObject({ category: "other", confident: false }));
  it("약한 단서만 → 미확정(AI 대상)", () => expect(classifyByRules("휴대용 책 받침대").confident).toBe(false));
});

describe("쿠팡 텍스트 파서", () => {
  it("붙여넣은 주문목록 전체 → 주문별 상품·수량·금액", () => {
    const r = parseCoupangText(PAGE);
    expect(r.warnings).toEqual([]);
    expect(r.items.map(({ order_date, item_name, quantity, amount }) => [order_date, item_name, quantity, amount])).toEqual([
      ["2026-12-03", "서울우유 나100% 우유, 1000ml, 2개", 2, 5980],
      ["2026-12-03", "곰곰 무농약 바나나, 1.2kg, 1개", 1, 4490],
      ["2026-11-28", "코멧 물티슈 캡형 100매, 10개", 2, 9900],
      ["2026-11-28", "아이코닉 원목 자석 블록 교구 60pcs", 1, 32000],
    ]);
    // 주문번호가 없으면 날짜+내용 해시로 결정적 ID → 다시 붙여넣어도 동일 (중복 저장 방지)
    expect(r.items[0].order_id).toMatch(/^CP-20261203-[0-9A-Z]+$/);
    expect(parseCoupangText(PAGE).items[0].order_id).toBe(r.items[0].order_id);
    expect(r.items[0].order_id).not.toBe(r.items[2].order_id);
  });

  it("확장 프로그램 블록: 실제 주문번호 사용", () => {
    const block = PAGE.split("2026. 11. 28 주문")[0].replace("마이쿠팡\n주문목록\n", "");
    const r = parseCoupangBlocks([{ orderId: "31000123456789", text: block }]);
    expect(r.items).toHaveLength(2);
    expect(new Set(r.items.map((i) => i.order_id))).toEqual(new Set(["31000123456789"]));
  });

  it("같은 주문 내 동일 상품은 합산 (unique(order_id,item_name))", () => {
    const r = parseCoupangText("2026. 1. 5 주문\n우유 1L\n2,000 원 · 1 개\n우유 1L\n2,000 원 · 2 개\n");
    expect(r.items).toEqual([expect.objectContaining({ item_name: "우유 1L", quantity: 3, amount: 4000 })]);
  });

  it("날짜 헤더가 없으면 경고", () => {
    expect(parseCoupangText("그냥 텍스트\n1,000원").warnings[0]).toContain("주문 날짜");
  });
});

describe("AI 분류 응답 파싱", () => {
  it("코드펜스·잘못된 값 처리", () => {
    expect(parseClassifyResponse('```json\n{"results":[{"i":0,"c":"book"},{"i":1,"c":"toy"},{"i":5,"c":"meal"}]}\n```', 2)).toEqual(["book", null]);
    expect(parseClassifyResponse("not json", 1)).toEqual([null]);
    expect(parseClassifyResponse('[{"i":0,"c":"equipment"}]', 1)).toEqual(["equipment"]);
  });
});

describe("분류 파이프라인", () => {
  it("확정된 품목은 AI 호출 없이, 애매한 품목만 AI", async () => {
    const f = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
      const prompt = JSON.parse(String(init!.body)).contents[0].parts[0].text as string;
      expect(prompt).toContain("0. 멀티 어댑터");
      expect(prompt).not.toContain("우유");
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"results":[{"i":0,"c":"equipment"}]}' }] } }] }), { status: 200 });
    });
    const r = await classifyItems(["서울우유 1L", "멀티 어댑터"], { useAi: true, provider: "gemini_free", apiKey: "k" }, f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(1);
    expect(r.results).toEqual([{ category: "meal", source: "rule" }, { category: "equipment", source: "ai" }]);
    expect(r.aiUsed).toBe(1);
  });

  it("AI 실패(키 없음) → 경고와 함께 키워드 추정 결과 유지", async () => {
    delete process.env.GEMINI_API_KEY;
    const r = await classifyItems(["멀티 어댑터"], { useAi: true, provider: "gemini_free" });
    expect(r.results).toEqual([{ category: "other", source: "guess" }]);
    expect(r.warning).toContain("Gemini API 키");
  });
});

describe("장부 CSV", () => {
  it("BOM·합계·정렬·수식주입 방지", () => {
    const csv = ledgerToCsv([
      { order_date: "2026-12-03", order_id: "B", item_name: "=HYPERLINK(\"x\")", quantity: 2, amount: 5980, ledger_category: "meal" },
      { order_date: "2026-12-01", order_id: "A", item_name: "바나나, 1kg", quantity: 1, amount: 4490, ledger_category: "meal" },
    ], "초록나라어린이집 2026-12 급간식 장부");
    expect(csv.startsWith("﻿초록나라어린이집 2026-12 급간식 장부\r\n")).toBe(true);
    const lines = csv.trim().split("\r\n");
    expect(lines[2]).toBe('1,2026-12-01,급간식,"바나나, 1kg",1,4490,A');
    expect(lines[3]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(lines[4]).toBe(",,,합계,3,10470,");
  });
  it("monthRange", () => {
    expect(monthRange("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
});
