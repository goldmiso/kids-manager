// [설치 마법사] Supabase Management API 클라이언트 — 서버 전용, 무상태
// 원장님 계정의 개인 액세스 토큰(sbp_…)을 요청마다 받아 쓰고, 어디에도 저장하지 않습니다.
// 비밀(service_role / secret) 키는 조회하지 않습니다 (api-keys 를 reveal 없이 호출).
import { randomBytes } from "node:crypto";

const API = "https://api.supabase.com/v1";

export const REGIONS = [
  { code: "ap-northeast-2", label: "서울 (권장)" },
  { code: "ap-northeast-1", label: "도쿄" },
  { code: "ap-southeast-1", label: "싱가포르" },
  { code: "us-east-1", label: "미국 동부" },
] as const;
export type RegionCode = (typeof REGIONS)[number]["code"];

export class MgmtError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

type FetchLike = typeof fetch;

export function validatePat(pat: unknown): string {
  const v = typeof pat === "string" ? pat.trim() : "";
  if (!/^sbp_[A-Za-z0-9_]{20,200}$/.test(v)) {
    throw new MgmtError("Supabase 개인 액세스 토큰(sbp_… 로 시작)을 입력하세요. Supabase › Account › Access Tokens 에서 발급합니다.", 400);
  }
  return v;
}

export const validRef = (ref: unknown): string => {
  const v = typeof ref === "string" ? ref.trim() : "";
  if (!/^[a-z]{20}$/.test(v)) throw new MgmtError("프로젝트 ref 형식이 올바르지 않습니다.", 400);
  return v;
};

export const projectUrl = (ref: string) => `https://${ref}.supabase.co`;

/** https://<ref>.supabase.co → ref */
export function refFromUrl(url: string): string | null {
  const m = /^https:\/\/([a-z]{20})\.supabase\.co\/?$/.exec(url.trim());
  return m ? m[1] : null;
}

/** DB 비밀번호 (원장님이 직접 DB 에 접속할 때만 필요 — 한 번만 보여주고 저장하지 않음) */
export function generateDbPassword(): string {
  return randomBytes(18).toString("base64url");
}

export function mgmt(pat: string, f: FetchLike = fetch) {
  return async <T = unknown>(method: string, path: string, body?: unknown): Promise<T> => {
    let res: Response;
    try {
      res = await f(`${API}${path}`, {
        method,
        headers: { authorization: `Bearer ${pat}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new MgmtError("Supabase 관리 서버에 연결할 수 없습니다.", 503);
    }
    const text = await res.text();
    let j: unknown = null;
    try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (!res.ok) {
      const m = (j && typeof j === "object" ? (j as { message?: string; error?: string }).message ?? (j as { error?: string }).error : null) ?? (typeof j === "string" ? j.slice(0, 300) : "");
      if (res.status === 401) throw new MgmtError("액세스 토큰이 올바르지 않거나 만료되었습니다.", 401);
      if (res.status === 429) throw new MgmtError("Supabase 요청이 너무 많습니다. 잠시 후 다시 시도하세요.", 429);
      if (res.status === 402) throw new MgmtError(`요금제 제한으로 만들 수 없습니다: ${m}`, 402);
      throw new MgmtError(`Supabase 오류(${res.status}): ${m || "알 수 없는 오류"}`, res.status >= 500 ? 502 : 400);
    }
    return j as T;
  };
}

export async function listOrganizations(pat: string, f?: FetchLike) {
  const rows = await mgmt(pat, f)<Array<{ slug: string; name: string }>>("GET", "/organizations");
  return rows.map((o) => ({ slug: o.slug, name: o.name }));
}

export async function createProject(
  pat: string,
  o: { organizationSlug: string; name: string; region: RegionCode; dbPass: string; siteUrl?: string },
  f?: FetchLike,
): Promise<{ ref: string; status: string }> {
  if (!/^[\w-]+$/.test(o.organizationSlug)) throw new MgmtError("조직을 선택하세요.", 400);
  if (!REGIONS.some((r) => r.code === o.region)) throw new MgmtError("지원하지 않는 리전입니다.", 400);
  const p = await mgmt(pat, f)<{ ref: string; status: string }>("POST", "/projects", {
    name: o.name.slice(0, 256),
    organization_slug: o.organizationSlug,
    db_pass: o.dbPass,
    region_selection: { type: "specific", code: o.region },
    ...(o.siteUrl ? { auth_site_url: o.siteUrl } : {}),
  });
  return { ref: p.ref, status: p.status };
}

export async function getProjectStatus(pat: string, ref: string, f?: FetchLike): Promise<string> {
  const p = await mgmt(pat, f)<{ status: string }>("GET", `/projects/${ref}`);
  return p.status;
}

export const FAILED_STATUSES = ["INIT_FAILED", "REMOVED", "RESTORE_FAILED", "PAUSE_FAILED", "INACTIVE", "GOING_DOWN", "PAUSING"];

export async function runSql(pat: string, ref: string, query: string, parameters?: unknown[], f?: FetchLike) {
  return mgmt(pat, f)("POST", `/projects/${ref}/database/query`, { query, ...(parameters ? { parameters } : {}) });
}

/** 브라우저용 공개 키: 레거시 anon(JWT) 우선, 없으면 publishable. secret 은 절대 반환하지 않음 */
export async function getPublicKey(pat: string, ref: string, f?: FetchLike): Promise<string> {
  const keys = await mgmt(pat, f)<Array<{ name: string; type: string | null; api_key: string | null }>>("GET", `/projects/${ref}/api-keys`);
  const anon = keys.find((k) => k.name === "anon" && k.api_key && k.type !== "secret");
  const pub = keys.find((k) => k.type === "publishable" && k.api_key);
  const key = anon?.api_key ?? pub?.api_key;
  if (!key) throw new MgmtError("프로젝트의 공개(anon) 키를 찾지 못했습니다. 잠시 후 다시 시도하세요.");
  return key;
}

/** 로그인 메일 링크가 이 앱의 원 주소로 돌아오도록 설정 */
export async function configureAuth(pat: string, ref: string, siteUrl: string, origin: string, f?: FetchLike) {
  await mgmt(pat, f)("PATCH", `/projects/${ref}/config/auth`, {
    site_url: siteUrl,
    uri_allow_list: `${origin}/**`,
  });
}

/** 원장 이메일 사전 등록 (이미 연결된 원장이 있으면 건드리지 않음). 매개변수 바인딩으로 실행 */
export const DIRECTOR_SQL = `
with upd as (
  update public.staff_members set name = $1, email = lower($2)
   where role = 'director' and user_id is null
  returning id
)
insert into public.staff_members (name, role, email)
select $1, 'director', lower($2)
 where not exists (select 1 from upd)
   and not exists (select 1 from public.staff_members where role = 'director');`;

export function validateDirector(name: unknown, email: unknown): { name: string; email: string } | null {
  const e = typeof email === "string" ? email.trim() : "";
  if (!e) return null;
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e)) throw new MgmtError("원장 이메일 형식이 올바르지 않습니다.", 400);
  const n = (typeof name === "string" ? name.trim() : "").slice(0, 50) || "원장";
  return { name: n, email: e };
}
