// 서버 자원(대표님 env AI 키 · Ollama)을 쓰는 요청은 '그 원의 로그인 구성원'일 때만 허용
// — slug 는 공개 주소라서 slug 확인만으로는 아무나 서버 키를 소모할 수 있기 때문입니다.
// 원 DB 의 km_is_member() 를 호출자 JWT 로 실행해 확인합니다 (서버는 토큰을 저장하지 않음).
import type { DaycareLicense } from "@/lib/license";

type FetchLike = typeof fetch;

export function bearerToken(header: string | null | undefined): string | null {
  const t = (header ?? "").replace(/^Bearer\s+/i, "").trim();
  return t && t.length <= 4096 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(t) ? t : null;
}

export async function isTenantMember(
  l: Pick<DaycareLicense, "tenant_supabase_url" | "tenant_supabase_anon_key">,
  jwt: string | null,
  f: FetchLike = fetch,
): Promise<boolean> {
  if (!jwt) return false;
  try {
    const res = await f(`${l.tenant_supabase_url.replace(/\/+$/, "")}/rest/v1/rpc/km_is_member`, {
      method: "POST",
      headers: { apikey: l.tenant_supabase_anon_key, authorization: `Bearer ${jwt}`, "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok && (await res.json().catch(() => null)) === true;
  } catch {
    return false;
  }
}

/** 이 요청이 서버 자원을 쓰는가: 원 키를 함께 보내지 않았거나(env 대체 키), 서버의 Ollama 를 쓰는 경우 */
export function usesServerAi(provider: DaycareLicense["tenant_ai_provider"], apiKey: string | undefined): boolean {
  return provider === "ollama" || !apiKey;
}

export const SERVER_AI_DENIED = "원 계정으로 로그인한 뒤 이용하거나, 초기 세팅 6단계에서 원 Gemini 키를 등록하세요.";
