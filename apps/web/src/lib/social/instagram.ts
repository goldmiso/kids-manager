// 인스타그램 콘텐츠 게시 (Instagram Graph API) — 서버 전용, 무상태
// 흐름: 이미지마다 컨테이너 생성 → (2장 이상이면) 캐러셀 컨테이너 → 처리 완료 대기 → media_publish
// 이미지는 인스타 서버가 가져갈 수 있는 공개 URL(JPEG)이어야 합니다.

export interface PublishInput {
  igUserId: string;
  accessToken: string;
  imageUrls: string[];
  caption: string;
}

export class InstagramError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

type FetchLike = typeof fetch;
type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const graphVersion = () => process.env.META_GRAPH_VERSION || "v23.0";

/** 'IG' 로 시작하는 토큰 = Instagram 로그인 방식 → graph.instagram.com, 그 외(페이스북 로그인) → graph.facebook.com */
export function graphBase(accessToken: string): string {
  const host = accessToken.startsWith("IG") ? "graph.instagram.com" : "graph.facebook.com";
  return `https://${host}/${graphVersion()}`;
}

async function call(
  f: FetchLike,
  method: "GET" | "POST",
  url: string,
  params: Record<string, string>,
  token: string,
): Promise<Record<string, unknown>> {
  const body = new URLSearchParams(params);
  const target = method === "GET" ? `${url}?${body.toString()}` : url;
  let res: Response;
  try {
    res = await f(target, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      body: method === "POST" ? body.toString() : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new InstagramError("인스타그램 서버에 연결할 수 없습니다.", 503);
  }
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || j.error) {
    const err = (j.error ?? {}) as { message?: string; code?: number };
    const msg = err.message ?? `HTTP ${res.status}`;
    if (err.code === 190) throw new InstagramError(`인스타 액세스 토큰이 만료되었거나 올바르지 않습니다. 설정에서 토큰을 다시 등록하세요. (${msg})`, 401);
    throw new InstagramError(`인스타그램 오류: ${msg}`, res.status >= 400 && res.status < 500 ? 400 : 502);
  }
  return j;
}

/** 컨테이너가 FINISHED 될 때까지 대기 (이미지는 보통 즉시) */
async function waitReady(f: FetchLike, base: string, id: string, token: string, sleep: Sleep, tries = 10) {
  for (let i = 0; i < tries; i++) {
    const j = await call(f, "GET", `${base}/${id}`, { fields: "status_code" }, token);
    const s = String(j.status_code ?? "FINISHED");
    if (s === "FINISHED" || s === "PUBLISHED") return;
    if (s === "ERROR" || s === "EXPIRED") throw new InstagramError(`인스타가 이미지를 처리하지 못했습니다 (${s}). 이미지 URL 이 공개(JPEG)인지 확인하세요.`);
    await sleep(1500);
  }
  throw new InstagramError("인스타 이미지 처리 대기 시간이 초과되었습니다. 잠시 후 다시 시도하세요.", 504);
}

export async function publishToInstagram(
  input: PublishInput,
  f: FetchLike = fetch,
  sleep: Sleep = realSleep,
): Promise<{ mediaId: string }> {
  const { igUserId, accessToken, caption } = input;
  const urls = input.imageUrls.slice(0, 10);
  if (!igUserId || !accessToken) throw new InstagramError("인스타 계정 ID 와 액세스 토큰을 먼저 등록하세요.", 400);
  if (urls.length === 0) throw new InstagramError("게시할 이미지가 없습니다. 원장 승인 시 이미지가 생성됩니다.", 400);
  const base = graphBase(accessToken);
  const media = `${base}/${encodeURIComponent(igUserId)}/media`;

  let creationId: string;
  if (urls.length === 1) {
    const j = await call(f, "POST", media, { image_url: urls[0], caption }, accessToken);
    creationId = String(j.id);
  } else {
    const children: string[] = [];
    for (const u of urls) {
      const j = await call(f, "POST", media, { image_url: u, is_carousel_item: "true" }, accessToken);
      children.push(String(j.id));
    }
    for (const c of children) await waitReady(f, base, c, accessToken, sleep);
    const j = await call(f, "POST", media, { media_type: "CAROUSEL", children: children.join(","), caption }, accessToken);
    creationId = String(j.id);
  }
  await waitReady(f, base, creationId, accessToken, sleep);
  const p = await call(f, "POST", `${base}/${encodeURIComponent(igUserId)}/media_publish`, { creation_id: creationId }, accessToken);
  return { mediaId: String(p.id) };
}

/** 연결 확인: 계정 사용자명 조회 */
export async function checkInstagram(igUserId: string, accessToken: string, f: FetchLike = fetch): Promise<{ username: string }> {
  if (!igUserId || !accessToken) throw new InstagramError("인스타 계정 ID 와 액세스 토큰을 입력하세요.", 400);
  const j = await call(f, "GET", `${graphBase(accessToken)}/${encodeURIComponent(igUserId)}`, { fields: "username" }, accessToken);
  return { username: String(j.username ?? "") };
}

/** 원 Supabase 공개 버킷 경로 → 공개 URL */
export function publicImageUrl(tenantUrl: string, bucket: string, p: string): string {
  const path = p.split("/").map(encodeURIComponent).join("/");
  return `${tenantUrl.replace(/\/+$/, "")}/storage/v1/object/public/${bucket}/${path}`;
}
