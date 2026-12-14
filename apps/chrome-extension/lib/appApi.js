// kids-manager 앱(Control Plane / 무상태 API) 호출

export function normalizeAppUrl(u) {
  const url = new URL(String(u).trim());
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("앱 주소는 https:// 로 시작해야 합니다.");
  }
  return url.origin;
}

async function readJson(res) {
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false) {
    const err = new Error(j.message || j.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.reason = j.reason;
    throw err;
  }
  return j;
}

/** 라이선스 키 → 활성 여부 확인 + 원 Supabase 접속정보 */
export async function lookupLicense(appUrl, licenseKey, fetchImpl = fetch) {
  const res = await fetchImpl(`${appUrl}/api/license?key=${encodeURIComponent(licenseKey.trim())}`, { cache: "no-store" });
  return readJson(res);
}

/** accessToken: 원 로그인 토큰 — 원 키가 없을 때 서버 AI 를 쓰려면 구성원 확인에 필요 */
export async function extractOrders(appUrl, { slug, blocks, apiKey, accessToken }, fetchImpl = fetch) {
  const res = await fetchImpl(`${appUrl}/api/ledger/extract`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify({ slug, blocks, apiKey: apiKey || undefined }),
  });
  return readJson(res);
}
