// 팝업: ① 라이선스 키 등록 → ② 원 계정 로그인 → ③ 쿠팡 주문 추출·분류 → ④ 원 DB 직접 저장
import { collectCoupangOrders } from "./lib/collect.js";
import { TenantRest } from "./lib/tenantRest.js";
import { extractOrders, lookupLicense, normalizeAppUrl } from "./lib/appApi.js";
import { koError } from "./lib/koError.js";

const DEFAULT_APP = "https://kids-manager.vercel.app";
const LABEL = { meal: "급간식", equipment: "비품", teaching_aid: "교구", book: "도서", other: "기타" };
const SRC = { rule: "키워드", ai: "AI", guess: "추정" };

const $view = document.getElementById("view");
const $msg = document.getElementById("msg");
let cfg = {};
let rest = null;

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) el.append(c instanceof Node ? c : String(c));
  return el;
};
const msg = (kind, text) => { $msg.replaceChildren(text ? h("div", { class: kind }, text) : ""); };
const won = (n) => `${Number(n).toLocaleString("ko-KR")}원`;
const save = () => chrome.storage.local.set({ cfg });

async function busy(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { msg("error", koError(e)); } finally { btn.disabled = false; }
}

function makeRest() {
  rest = new TenantRest({
    url: cfg.tenant.url,
    anonKey: cfg.tenant.anonKey,
    session: cfg.session ?? null,
    onSession: (s) => { cfg.session = s; save(); },
  });
}

// ───────── ① 라이선스 키 ─────────
function viewSetup() {
  const app = h("input", { type: "url", value: cfg.appUrl || DEFAULT_APP });
  const key = h("input", { type: "text", placeholder: "KM-HANUL-2026-XXXX", value: cfg.licenseKey || "" });
  const btn = h("button", {}, "확인");
  btn.addEventListener("click", () => busy(btn, async () => {
    const appUrl = normalizeAppUrl(app.value);
    const origin = `${appUrl}/*`;
    if (!(await chrome.permissions.contains({ origins: [origin] }))) {
      if (!(await chrome.permissions.request({ origins: [origin] }))) throw new Error("앱 주소 접근 권한이 필요합니다.");
    }
    const lic = await lookupLicense(appUrl, key.value);
    const tenantOrigin = `${new URL(lic.tenant.url).origin}/*`;
    if (!(await chrome.permissions.contains({ origins: [tenantOrigin] }))) {
      if (!(await chrome.permissions.request({ origins: [tenantOrigin] }))) throw new Error("원 데이터베이스 접근 권한이 필요합니다.");
    }
    const sameTenant = cfg.tenant?.url === lic.tenant.url;
    cfg = { appUrl, licenseKey: key.value.trim(), slug: lic.slug, daycareName: lic.daycareName, tenant: lic.tenant, session: sameTenant ? cfg.session : null };
    await save();
    msg("ok", `${lic.daycareName} 연결 완료`);
    route();
  }));
  $view.replaceChildren(
    h("p", { class: "small muted" }, "관리자에게 받은 라이선스 키를 입력하세요. 확인되면 우리 원 데이터베이스와 직접 연결됩니다."),
    h("label", {}, "라이선스 키"), key,
    h("label", {}, "앱 주소"), app,
    h("div", { class: "row" }, btn),
  );
}

// ───────── ② 로그인 ─────────
function viewLogin() {
  const email = h("input", { type: "email", autocomplete: "email" });
  const pw = h("input", { type: "password", autocomplete: "current-password" });
  const btn = h("button", {}, "로그인");
  btn.addEventListener("click", () => busy(btn, async () => {
    await rest.signIn(email.value.trim(), pw.value);
    const memberId = await rest.rpc("km_link_my_staff");
    if (!memberId) {
      await rest.signOut();
      throw new Error("이 원의 구성원으로 등록되지 않은 계정입니다. 원장님께 교사 등록을 요청하세요.");
    }
    msg("ok", "로그인되었습니다.");
    route();
  }));
  $view.replaceChildren(
    h("p", { class: "small muted" }, `${cfg.daycareName} 웹에서 쓰는 계정으로 로그인하세요.`),
    h("label", {}, "이메일"), email,
    h("label", {}, "비밀번호"), pw,
    h("div", { class: "row" }, btn, h("button", { class: "ghost", onclick: resetLicense }, "라이선스 변경")),
  );
}

async function resetLicense() {
  if (rest) await rest.signOut();
  cfg = { appUrl: cfg.appUrl };
  await save();
  msg("", "");
  route();
}

// ───────── ③④ 추출 · 저장 ─────────
function viewMain() {
  const go = h("button", {}, "현재 페이지 주문 가져오기");
  go.addEventListener("click", () => busy(go, extract));
  $view.replaceChildren(
    h("p", { class: "small" }, "쿠팡 › 마이쿠팡 › ", h("b", {}, "주문목록"), " 화면을 연 상태에서 누르세요. (스크롤로 더 불러온 주문까지 함께 가져옵니다)"),
    h("div", { class: "row" },
      go,
      h("button", { class: "ghost", onclick: () => chrome.tabs.create({ url: `${cfg.appUrl}/${cfg.slug}/coupang` }) }, "장부 열기"),
      h("button", { class: "ghost", onclick: async () => { await rest.signOut(); route(); } }, "로그아웃"),
    ),
  );
}

async function extract() {
  msg("info", "주문을 읽는 중…");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https:\/\/([a-z0-9-]+\.)*coupang\.com\//.test(tab.url || "")) {
    throw new Error("쿠팡 주문목록 탭에서 실행하세요.");
  }
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: collectCoupangOrders });
  if (!result?.blocks?.length) throw new Error("페이지에서 주문을 찾지 못했습니다.");

  // 원장님 Gemini 키는 원 DB 에서 읽어 이번 요청에만 전달 (서버 저장 없음)
  let apiKey;
  try {
    const p = await rest.select("daycare_profile", "select=gemini_api_key&order=updated_at.desc&limit=1");
    apiKey = p?.[0]?.gemini_api_key || undefined;
  } catch { /* 키 없이 키워드 분류만 */ }

  let accessToken;
  try { await rest.ensureFresh(); accessToken = rest.session?.access_token; } catch { /* 토큰 없이 진행 */ }
  const r = await extractOrders(cfg.appUrl, { slug: cfg.slug, blocks: result.blocks, apiKey, accessToken });
  if (!r.records.length) throw new Error(r.warnings?.[0] || "인식된 상품이 없습니다.");
  msg(r.warnings?.length ? "info" : "ok", `${r.records.length}개 품목 인식 (${result.mode === "cards" ? "주문 카드" : "페이지 전체"} 기준)${r.warnings?.length ? " · " + r.warnings.join(" / ") : ""}`);
  viewPreview(r.records.map((x) => ({ ...x, checked: true })));
}

function viewPreview(records) {
  const rows = records.map((rec) => {
    const cb = h("input", { type: "checkbox", checked: true, onchange: (e) => { rec.checked = e.target.checked; } });
    const sel = h("select", { onchange: (e) => { rec.ledger_category = e.target.value; rec.classified_by = null; } },
      Object.entries(LABEL).map(([v, l]) => h("option", { value: v, selected: v === rec.ledger_category }, l)));
    return h("tr", {},
      h("td", {}, cb), h("td", {}, rec.order_date.slice(5)), h("td", {}, rec.item_name),
      h("td", { class: "num" }, `${won(rec.amount)} · ${rec.quantity}개`), h("td", {}, sel),
      h("td", { class: "muted" }, SRC[rec.classified_by] ?? "수정"));
  });
  const saveBtn = h("button", {}, "우리 원 DB에 저장");
  saveBtn.addEventListener("click", () => busy(saveBtn, async () => {
    const picked = records.filter((r) => r.checked);
    if (!picked.length) throw new Error("저장할 항목을 선택하세요.");
    const me = cfg.session?.email ?? null;
    const payload = picked.map((r) => ({
      order_id: r.order_id, order_date: r.order_date, item_name: r.item_name, quantity: r.quantity, amount: r.amount,
      ledger_category: r.ledger_category, updated_by: me, receipt_data: { source: "chrome_extension" },
    }));
    const inserted = await rest.insertIgnoreDuplicates("purchase_records", payload, "order_id,item_name");
    msg("ok", `${inserted.length}건 저장 완료 · 이미 저장된 ${payload.length - inserted.length}건은 건너뜀`);
    viewMain();
  }));
  $view.replaceChildren(
    h("div", { class: "list" }, h("table", {},
      h("thead", {}, h("tr", {}, h("th", {}), h("th", {}, "날짜"), h("th", {}, "품명"), h("th", {}, "금액"), h("th", {}, "장부"), h("th", {}, "분류"))),
      h("tbody", {}, rows))),
    h("div", { class: "row" }, saveBtn, h("button", { class: "ghost", onclick: viewMain }, "취소")),
  );
}

// ───────── 라우팅 ─────────
async function route() {
  document.getElementById("title").textContent = cfg.daycareName || "kids-manager";
  document.getElementById("who").textContent = cfg.session?.email ?? "";
  if (!cfg.tenant) return viewSetup();
  makeRest();
  if (!cfg.session) return viewLogin();
  return viewMain();
}

(async () => {
  cfg = (await chrome.storage.local.get("cfg")).cfg ?? {};
  // 팝업을 열 때마다 라이선스 재확인 → 정지·만료 시 즉시 차단
  if (cfg.licenseKey && cfg.appUrl) {
    try {
      const lic = await lookupLicense(cfg.appUrl, cfg.licenseKey);
      cfg.tenant = lic.tenant;
      cfg.daycareName = lic.daycareName;
      cfg.slug = lic.slug;
      await save();
    } catch (e) {
      if (e.status === 403 || e.status === 404) {
        document.getElementById("title").textContent = cfg.daycareName || "kids-manager";
        msg("error", e.message);
        $view.replaceChildren(h("div", { class: "row" }, h("button", { class: "ghost", onclick: resetLicense }, "라이선스 다시 입력")));
        return;
      }
      msg("error", `라이선스 서버에 연결할 수 없습니다. (${koError(e)})`);
    }
  }
  route();
})();
