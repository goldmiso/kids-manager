// 원 Supabase(REST) ↔ 인스타 게시 연결 — 서버 전용, 무상태
// - 지금 게시 / 연결 확인 / 자동 게시 설정: 로그인한 원장의 JWT 로 원 DB 에 접근 (RLS·승인 가드 그대로 적용)
// - 매일 밤 자동 게시(크론): 원별 파생 키로 km_social_claim_due / km_social_report RPC 만 호출
import { koError } from "@/lib/koError";
import type { DaycareLicense } from "@/lib/license";
import { InstagramError, checkInstagram, publicImageUrl, publishToInstagram } from "./instagram";
import { cronKeyFor, sha256Hex } from "./cronKey";
import { composeCaption } from "./cardNews";

export const SOCIAL_BUCKET = "social-public";

type FetchLike = typeof fetch;
type Tenant = Pick<DaycareLicense, "slug" | "tenant_supabase_url" | "tenant_supabase_anon_key">;

export class TenantRestError extends Error {
  constructor(message: string, public status = 502, public code?: string) {
    super(message);
  }
}

function rest(t: Tenant, bearer: string | null, f: FetchLike) {
  const base = t.tenant_supabase_url.replace(/\/+$/, "");
  return async <T = unknown>(method: string, path: string, body?: unknown, prefer?: string): Promise<T> => {
    let res: Response;
    try {
      res = await f(`${base}/rest/v1/${path}`, {
        method,
        headers: {
          apikey: t.tenant_supabase_anon_key,
          authorization: `Bearer ${bearer ?? t.tenant_supabase_anon_key}`,
          "content-type": "application/json",
          ...(prefer ? { prefer } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new TenantRestError("원 데이터베이스에 연결할 수 없습니다.", 503);
    }
    const text = await res.text();
    const j = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const e = (j ?? {}) as { message?: string; code?: string };
      if (res.status === 401) throw new TenantRestError("로그인이 만료되었습니다. 다시 로그인하세요.", 401, e.code);
      throw new TenantRestError(koError(e, `원 DB 오류 (HTTP ${res.status})`), res.status >= 500 ? 502 : 400, e.code);
    }
    return j as T;
  };
}

const isMissing = (e: unknown) =>
  e instanceof TenantRestError && ["PGRST202", "PGRST205", "42P01", "42883"].includes(e.code ?? "");

interface Settings { ig_user_id: string | null; ig_access_token: string | null }

async function readSettings(call: ReturnType<typeof rest>): Promise<Settings> {
  let rows: Settings[];
  try {
    rows = await call<Settings[]>("GET", "social_settings?id=eq.1&select=ig_user_id,ig_access_token");
  } catch (e) {
    if (isMissing(e)) throw new TenantRestError("원 DB 가 Phase 3 이전 버전입니다. 관리자에게 tenant_init.sql 재실행을 요청하세요.", 409);
    throw e;
  }
  const s = rows[0];
  if (!s?.ig_user_id || !s?.ig_access_token) {
    throw new TenantRestError("인스타 연결 정보가 없거나 원장·원감 계정이 아닙니다. 설정 탭에서 먼저 등록하세요.", 403);
  }
  return s;
}

// ───────── 로그인한 원장 권한으로 실행 ─────────

export async function checkConnection(t: Tenant, userJwt: string, f: FetchLike = fetch) {
  const s = await readSettings(rest(t, userJwt, f));
  return checkInstagram(s.ig_user_id!, s.ig_access_token!, f);
}

interface QueueRow { id: string; caption: string | null; image_paths: string[] | null; hashtags?: string[] | null }

const captionOf = (r: QueueRow) => composeCaption(r.caption ?? "", Array.isArray(r.hashtags) ? r.hashtags : []);

/** 지금 게시: 승인(또는 실패) 건을 'publishing' 으로 잡은 뒤 게시 → posted / failed 기록 */
export async function publishNow(
  t: Tenant,
  userJwt: string,
  id: string,
  f: FetchLike = fetch,
): Promise<{ mediaId: string }> {
  const call = rest(t, userJwt, f);
  const s = await readSettings(call);
  const q = `content_queue?id=eq.${encodeURIComponent(id)}`;
  const claimed = await call<Array<QueueRow & { slides_json: { hashtags?: string[] } | null }>>(
    "PATCH",
    `${q}&approval_status=in.(approved,failed)&select=id,caption,image_paths,slides_json`,
    { approval_status: "publishing", publish_error: null },
    "return=representation",
  );
  const row = claimed[0] ? { ...claimed[0], hashtags: claimed[0].slides_json?.hashtags ?? [] } : null;
  if (!row) throw new TenantRestError("승인된 글만 게시할 수 있습니다 (이미 게시 중이거나 게시됨).", 409);
  try {
    const r = await publishToInstagram(
      {
        igUserId: s.ig_user_id!,
        accessToken: s.ig_access_token!,
        imageUrls: (row.image_paths ?? []).map((p) => publicImageUrl(t.tenant_supabase_url, SOCIAL_BUCKET, p)),
        caption: captionOf(row),
      },
      f,
    );
    await call("PATCH", q, { approval_status: "posted", posted_at: new Date().toISOString(), ig_media_id: r.mediaId, publish_error: null });
    return r;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await call("PATCH", q, { approval_status: "failed", publish_error: msg.slice(0, 500) }).catch(() => null);
    throw e;
  }
}

/** 자동 게시 켜기/끄기: 서버 파생 키의 해시만 원 DB 에 저장 */
export async function setAutoPublish(t: Tenant, userJwt: string, enable: boolean, secret: string, f: FetchLike = fetch) {
  const call = rest(t, userJwt, f);
  const body = enable
    ? { id: 1, auto_publish: true, cron_key_hash: sha256Hex(cronKeyFor(t.slug, secret)), updated_at: new Date().toISOString() }
    : { id: 1, auto_publish: false, updated_at: new Date().toISOString() };
  const rows = await call<unknown[]>("POST", "social_settings?on_conflict=id", body, "resolution=merge-duplicates,return=representation");
  if (!rows?.length) throw new TenantRestError("원장·원감만 자동 게시를 설정할 수 있습니다.", 403);
}

// ───────── 크론 (매일 밤 9시) ─────────

export interface TenantRunResult {
  slug: string;
  posted: number;
  failed: number;
  skipped?: "not_enabled" | "old_schema";
  error?: string;
}

interface ClaimResult {
  ig_user_id: string;
  ig_access_token: string;
  posts: Array<QueueRow & { title: string }>; // hashtags 포함
}

export async function runTenantAutoPublish(
  t: Tenant,
  secret: string,
  f: FetchLike = fetch,
  publish: typeof publishToInstagram = publishToInstagram,
): Promise<TenantRunResult> {
  const out: TenantRunResult = { slug: t.slug, posted: 0, failed: 0 };
  const call = rest(t, null, f);
  const key = cronKeyFor(t.slug, secret);
  let claim: ClaimResult | null;
  try {
    claim = await call<ClaimResult | null>("POST", "rpc/km_social_claim_due", { p_key: key });
  } catch (e) {
    if (isMissing(e)) return { ...out, skipped: "old_schema" };
    return { ...out, error: e instanceof Error ? e.message : String(e) };
  }
  if (!claim) return { ...out, skipped: "not_enabled" };

  for (const p of claim.posts ?? []) {
    let ok = false;
    let mediaId: string | null = null;
    let err: string | null = null;
    try {
      const r = await publish(
        {
          igUserId: claim.ig_user_id,
          accessToken: claim.ig_access_token,
          imageUrls: (p.image_paths ?? []).map((x) => publicImageUrl(t.tenant_supabase_url, SOCIAL_BUCKET, x)),
          caption: captionOf(p),
        },
        f,
      );
      ok = true;
      mediaId = r.mediaId;
    } catch (e) {
      err = e instanceof InstagramError || e instanceof Error ? e.message : String(e);
    }
    await call("POST", "rpc/km_social_report", { p_key: key, p_id: p.id, p_ok: ok, p_media_id: mediaId, p_error: err }).catch(() => null);
    if (ok) out.posted++;
    else out.failed++;
  }
  return out;
}
