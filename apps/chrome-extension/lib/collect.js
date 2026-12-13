// 쿠팡 주문목록 페이지에 주입되어 "주문 카드별 보이는 텍스트 + 주문번호"를 모읍니다.
// chrome.scripting.executeScript({ func }) 로 주입되므로 외부 변수/import 없이 자기완결적이어야 합니다.
// 개인정보 최소화: 가격·상품명이 있는 주문 카드 텍스트만 보내며, 배송지·결제정보 화면은 읽지 않습니다.
export function collectCoupangOrders() {
  const DATE_RE = /20\d{2}\s*[.\-/년]\s*\d{1,2}\s*[.\-/월]\s*\d{1,2}\s*[.일]?\s*주문/;
  const ID_RE = /(?:orderId=|\/order\/(?:detail\/)?)(\d{8,})/;
  const BLOCK_TAGS = new Set(["DIV", "P", "LI", "UL", "OL", "TR", "TABLE", "SECTION", "ARTICLE", "HEADER", "FOOTER",
    "H1", "H2", "H3", "H4", "H5", "H6", "DT", "DD", "DL", "BR", "TD", "TH", "BUTTON"]);

  function textOf(el) {
    // 실제 크롬에서는 innerText 가 CSS 레이아웃 기준 줄바꿈을 제공
    if (typeof el.innerText === "string" && el.innerText.includes("\n")) return el.innerText;
    let out = "";
    (function walk(n) {
      if (n.nodeType === 3) { out += n.nodeValue; return; }
      if (n.nodeType !== 1) return;
      const tag = n.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") return;
      const block = BLOCK_TAGS.has(tag);
      if (block) out += "\n";
      for (const c of n.childNodes) walk(c);
      if (block) out += "\n";
    })(el);
    return out.replace(/[ \t]+\n/g, "\n").replace(/\n{2,}/g, "\n").trim();
  }

  function idOf(a) {
    const m = (a.getAttribute("href") || "").match(ID_RE);
    return m ? m[1] : null;
  }

  const anchors = Array.from(document.querySelectorAll("a[href]")).filter((a) => idOf(a));
  const blocks = new Map();
  for (const a of anchors) {
    const id = idOf(a);
    if (blocks.has(id)) continue;
    let el = a.parentElement;
    let best = null;
    while (el && el !== document.body) {
      const ids = new Set(Array.from(el.querySelectorAll("a[href]")).map(idOf).filter(Boolean));
      if (ids.size > 1) break; // 다른 주문까지 포함하면 중단
      if (DATE_RE.test(el.textContent || "")) best = el;
      el = el.parentElement;
    }
    if (best) blocks.set(id, textOf(best));
  }

  if (blocks.size > 0) {
    return { url: location.href, mode: "cards", blocks: Array.from(blocks, ([orderId, text]) => ({ orderId, text })) };
  }
  // 카드 구조를 못 찾으면 페이지 전체 텍스트 (서버 파서가 날짜 헤더 기준으로 분리)
  return { url: location.href, mode: "page", blocks: [{ orderId: null, text: textOf(document.body) }] };
}
