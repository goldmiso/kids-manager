"use client";
// [Data Plane] 원별 Supabase 클라이언트 동적 생성
// Control Plane 이 반환한 그 원의 URL / anon key 로 원장님 DB 와 직접 통신합니다.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const clients = new Map<string, SupabaseClient>();

export const TENANT_BUCKET = "daycare-assets";

export function getTenantClient(slug: string, url: string, anonKey: string): SupabaseClient {
  const cacheKey = `${slug}|${url}|${anonKey}`;
  let client = clients.get(cacheKey);
  if (!client) {
    client = createClient(url, anonKey, {
      auth: {
        // 원마다 세션 저장 키를 분리 → 한 브라우저에서 여러 원 접속 시 세션 충돌 방지
        storageKey: `km-auth-${slug}`,
        persistSession: true,
        autoRefreshToken: true,
      },
    });
    clients.set(cacheKey, client);
  }
  return client;
}
