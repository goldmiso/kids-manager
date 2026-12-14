// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { collectCoupangOrders } from "../lib/collect.js";
import { TenantRest } from "../lib/tenantRest.js";
import { normalizeAppUrl, lookupLicense } from "../lib/appApi.js";
import { koError } from "../lib/koError.js";

// 쿠팡 주문목록 구조를 단순화한 예시 (실제 클래스명은 수시로 바뀌므로 사용하지 않음)
const ORDER_PAGE = `
<nav><a href="/ssr/desktop/order/list">주문목록</a></nav>
<div class="list">
  <div class="card">
    <div>2026. 12. 3 주문</div>
    <a href="https://mc.coupang.com/ssr/desktop/order/detail?orderId=31000111111111">주문 상세보기</a>
    <div><span>배송완료</span></div>
    <div><a href="https://www.coupang.com/vp/products/1">서울우유 1000ml, 2개</a></div>
    <div><span>5,980 원</span> · <span>2 개</span></div>
  </div>
  <div class="card">
    <div>2026. 11. 28 주문</div>
    <a href="/ssr/desktop/order/31000222222222">주문 상세보기</a>
    <div>코멧 물티슈 100매</div>
    <div>9,900 원 · 1 개</div>
  </div>
</div>`;

describe("collectCoupangOrders (페이지 주입 함수)", () => {
  it("주문 카드별 주문번호·텍스트 수집", () => {
    document.body.innerHTML = ORDER_PAGE;
    const r = collectCoupangOrders();
    expect(r.mode).toBe("cards");
    expect(r.blocks.map((b) => b.orderId)).toEqual(["31000111111111", "31000222222222"]);
    expect(r.blocks[0].text).toContain("2026. 12. 3 주문");
    expect(r.blocks[0].text).toContain("서울우유 1000ml, 2개");
    expect(r.blocks[0].text).not.toContain("물티슈");
    expect(r.blocks[0].text.split("\n").length).toBeGreaterThan(3);
  });

  it("카드 구조가 없으면 페이지 전체 텍스트", () => {
    document.body.innerHTML = "<div>2026. 1. 2 주문</div><div>우유</div><div>1,000 원</div>";
    const r = collectCoupangOrders();
    expect(r.mode).toBe("page");
    expect(r.blocks[0].text).toContain("우유");
  });

  it("외부 변수에 의존하지 않는 자기완결 함수 (executeScript 주입 조건)", () => {
    const src = collectCoupangOrders.toString();
    const fn = new Function(`return (${src})`)();
    document.body.innerHTML = ORDER_PAGE;
    expect(fn().blocks).toHaveLength(2);
  });
});

describe("TenantRest (원 Supabase REST)", () => {
  let now;
  const res = (status, body) => new Response(JSON.stringify(body), { status });
  beforeEach(() => { now = 1_800_000_000_000; });

  it("로그인 → 세션 저장 콜백, 삽입은 ignore-duplicates + 사용자 토큰", async () => {
    const onSession = vi.fn();
    const f = vi.fn()
      .mockResolvedValueOnce(res(200, { access_token: "AT", refresh_token: "RT", expires_in: 3600, user: { email: "t@x.com" } }))
      .mockResolvedValueOnce(res(201, [{ id: "1" }]));
    const r = new TenantRest({ url: "https://abc.supabase.co/", anonKey: "ANON", onSession, fetchImpl: f, now: () => now });
    await r.signIn("t@x.com", "pw");
    expect(onSession).toHaveBeenCalledWith(expect.objectContaining({ access_token: "AT", email: "t@x.com" }));
    const out = await r.insertIgnoreDuplicates("purchase_records", [{ order_id: "1" }], "order_id,item_name");
    expect(out).toEqual([{ id: "1" }]);
    const [url, init] = f.mock.calls[1];
    expect(url).toBe("https://abc.supabase.co/rest/v1/purchase_records?on_conflict=order_id%2Citem_name&select=id");
    expect(init.headers.authorization).toBe("Bearer AT");
    expect(init.headers.apikey).toBe("ANON");
    expect(init.headers.prefer).toContain("resolution=ignore-duplicates");
  });

  it("만료 임박 시 refresh_token 으로 갱신", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(res(200, { access_token: "AT2", refresh_token: "RT2", expires_in: 3600 }))
      .mockResolvedValueOnce(res(200, "uuid-1"));
    const r = new TenantRest({
      url: "https://abc.supabase.co", anonKey: "ANON", fetchImpl: f, now: () => now,
      session: { access_token: "AT", refresh_token: "RT", expires_at: now / 1000 + 10, email: "t@x.com" },
    });
    expect(await r.rpc("km_link_my_staff")).toBe("uuid-1");
    expect(f.mock.calls[0][0]).toContain("grant_type=refresh_token");
    expect(f.mock.calls[1][1].headers.authorization).toBe("Bearer AT2");
    expect(r.session.email).toBe("t@x.com");
  });

  it("갱신 실패 → 세션 삭제 + 다시 로그인 안내", async () => {
    const onSession = vi.fn();
    const f = vi.fn().mockResolvedValueOnce(res(400, { error_description: "Invalid Refresh Token" }));
    const r = new TenantRest({
      url: "https://abc.supabase.co", anonKey: "ANON", fetchImpl: f, now: () => now, onSession,
      session: { access_token: "AT", refresh_token: "RT", expires_at: 0 },
    });
    await expect(r.select("daycare_profile", "select=id")).rejects.toThrow("다시 로그인");
    expect(onSession).toHaveBeenLastCalledWith(null);
  });

  it("RLS 오류 메시지 전달", async () => {
    const f = vi.fn().mockResolvedValueOnce(res(403, { code: "42501", message: "new row violates row-level security policy" }));
    const r = new TenantRest({ url: "https://a.supabase.co", anonKey: "A", fetchImpl: f, now: () => now, session: { access_token: "x", refresh_token: "y", expires_at: now / 1000 + 3600 } });
    await expect(r.insertIgnoreDuplicates("purchase_records", [], "order_id,item_name")).rejects.toMatchObject({ status: 403, code: "42501" });
  });
});

describe("앱 API", () => {
  it("앱 주소 정규화 (https 강제, localhost 허용)", () => {
    expect(normalizeAppUrl("https://kids-manager.vercel.app/hanul")).toBe("https://kids-manager.vercel.app");
    expect(normalizeAppUrl("http://localhost:3000")).toBe("http://localhost:3000");
    expect(() => normalizeAppUrl("http://evil.com")).toThrow();
  });
  it("정지된 라이선스 → 403 + 차단 문구", async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false, reason: "suspended", message: "서비스 이용 기간이 만료되었습니다. 관리자에게 문의하세요." }), { status: 403 }));
    await expect(lookupLicense("https://app", "KM-X", f)).rejects.toMatchObject({ status: 403, message: expect.stringContaining("만료") });
  });
});

describe("manifest.json", () => {
  it("MV3 · 최소 권한", () => {
    const m = JSON.parse(readFileSync(join(import.meta.dirname, "../manifest.json"), "utf8"));
    expect(m.manifest_version).toBe(3);
    expect(m.permissions.sort()).toEqual(["activeTab", "scripting", "storage"]);
    expect(m.content_scripts).toBeUndefined(); // 상시 주입 없음 — 사용자가 누를 때만 실행
  });
});

describe("koError (확장 오류 한국어)", () => {
  it("인증·권한·네트워크·한국어", () => {
    expect(koError(new Error("Invalid login credentials"))).toBe("이메일 또는 비밀번호가 맞지 않습니다.");
    expect(koError(Object.assign(new Error("new row violates row-level security policy"), { code: "42501" }))).toContain("권한이 없습니다");
    expect(koError(new TypeError("Failed to fetch"))).toContain("인터넷 연결");
    expect(koError(new Error("쿠팡 주문목록 탭에서 실행하세요."))).toBe("쿠팡 주문목록 탭에서 실행하세요.");
    expect(koError(new Error("odd"))).toBe("처리 중 오류가 발생했습니다. (odd)");
  });
});
