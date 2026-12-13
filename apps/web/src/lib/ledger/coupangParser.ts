// 쿠팡 주문목록 텍스트 → 주문 레코드
// 입력: (1) 크롬 확장이 주문 카드별로 모은 {orderId, text}  (2) 웹에 붙여넣은 주문목록 전체 텍스트
// 쿠팡 화면 구조/클래스명은 수시로 바뀌므로 DOM 이 아닌 "보이는 텍스트" 기준으로 해석합니다.

export interface ParsedItem {
  order_id: string;
  order_date: string; // YYYY-MM-DD
  item_name: string;
  quantity: number;
  amount: number; // 화면에 표시된 금액(원)
}

export interface OrderBlock {
  orderId?: string | null;
  text: string;
}

export interface ParseResult {
  items: ParsedItem[];
  warnings: string[];
}

const DATE_HEADER = /(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*[.일]?\s*주문/;
const PRICE = /([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\s*원/;
const QTY = /(\d{1,4})\s*개(?![월년])/;

const NOISE = [
  "주문 상세보기", "주문상세보기", "배송완료", "배송중", "배송 준비", "배송준비중", "결제완료", "상품준비중",
  "도착", "장바구니 담기", "장바구니", "배송조회", "교환", "반품", "취소", "리뷰", "구매확정", "판매자 문의",
  "문의하기", "재구매", "로켓배송", "로켓프레시", "로켓와우", "판매자로켓", "새벽", "오늘(", "내일(",
  "주문목록", "주문 목록", "더보기", "선물하기", "구매후기", "삭제", "영수증", "택배", "출고", "다시 담기",
  "판매자", "무료배송", "할인", "쿠폰", "적립", "와우회원", "전체", "기간", "검색", "주문내역",
];

function normDate(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

function isNoise(line: string): boolean {
  if (line.length < 2) return true;
  if (/^[\d\s,.:/()~\-·원개]+$/.test(line)) return true; // 숫자·기호만
  if (/^\d{1,2}\/\d{1,2}\s*\(.\)/.test(line)) return true; // 5/13(월) 도착
  return NOISE.some((n) => line === n || (line.length <= n.length + 12 && line.includes(n)));
}

/** 결정적 해시 (주문번호를 못 찾았을 때 재가져오기 중복 방지용 합성 ID) */
function shortHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36).toUpperCase();
}

function parseAmount(s: string): number {
  return parseInt(s.replace(/,/g, ""), 10);
}

/** 주문 1건(한 날짜 헤더 아래)의 텍스트에서 상품 줄 추출 */
function parseOrderText(lines: string[], orderId: string, orderDate: string): ParsedItem[] {
  const items: ParsedItem[] = [];
  let lastName: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const price = line.match(PRICE);
    if (price && lastName) {
      // 같은 줄 또는 다음 줄의 "N 개"
      const after = line.slice((price.index ?? 0) + price[0].length);
      const q = after.match(QTY) ?? (lines[i + 1] && !PRICE.test(lines[i + 1]) ? lines[i + 1].match(new RegExp(`^${QTY.source}$`)) : null);
      const amount = parseAmount(price[1]);
      if (amount > 0) {
        items.push({ order_id: orderId, order_date: orderDate, item_name: lastName, quantity: q ? parseInt(q[1], 10) : 1, amount });
      }
      lastName = null;
      continue;
    }
    if (!price && !isNoise(line) && !DATE_HEADER.test(line)) lastName = line.replace(/\s+/g, " ").slice(0, 200);
  }
  return items;
}

/** 텍스트를 날짜 헤더("2026. 12. 1 주문") 단위로 잘라 주문별로 해석 */
export function parseCoupangText(text: string, orderIdHint?: string | null): ParseResult {
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const groups: Array<{ date: string; lines: string[] }> = [];
  for (const line of lines) {
    const m = line.match(DATE_HEADER);
    if (m) groups.push({ date: normDate(m[1], m[2], m[3]), lines: [] });
    else if (groups.length) groups[groups.length - 1].lines.push(line);
  }
  if (groups.length === 0) {
    return { items: [], warnings: ["'YYYY. M. D 주문' 형식의 주문 날짜를 찾지 못했습니다. 쿠팡 주문목록 화면인지 확인하세요."] };
  }
  if (orderIdHint && groups.length > 1) warnings.push("주문번호 1개에 여러 주문 날짜가 있어 첫 날짜 기준으로 묶었습니다.");

  const items: ParsedItem[] = [];
  groups.forEach((g, idx) => {
    const orderId = orderIdHint && idx === 0 ? orderIdHint
      : orderIdHint ? `${orderIdHint}-${idx}`
      : `CP-${g.date.replace(/-/g, "")}-${shortHash(g.lines.join("\n"))}`;
    const parsed = parseOrderText(g.lines, orderId, g.date);
    if (parsed.length === 0) warnings.push(`${g.date} 주문에서 상품·금액을 찾지 못했습니다.`);
    items.push(...parsed);
  });
  return { items: dedupe(items), warnings };
}

/** 같은 주문 안의 동일 상품명은 (order_id, item_name) 유니크 제약 때문에 수량·금액 합산 */
function dedupe(items: ParsedItem[]): ParsedItem[] {
  const map = new Map<string, ParsedItem>();
  for (const it of items) {
    const k = `${it.order_id}|${it.item_name}`;
    const prev = map.get(k);
    if (prev) { prev.quantity += it.quantity; prev.amount += it.amount; }
    else map.set(k, { ...it });
  }
  return [...map.values()];
}

export function parseCoupangBlocks(blocks: OrderBlock[]): ParseResult {
  const all: ParsedItem[] = [];
  const warnings: string[] = [];
  for (const b of blocks) {
    const id = b.orderId ? String(b.orderId).replace(/[^0-9A-Za-z-]/g, "").slice(0, 40) || null : null;
    const r = parseCoupangText(b.text ?? "", id);
    all.push(...r.items);
    warnings.push(...r.warnings);
  }
  return { items: dedupe(all), warnings: [...new Set(warnings)] };
}
