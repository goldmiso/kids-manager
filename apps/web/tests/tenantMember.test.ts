import { describe, expect, it, vi } from "vitest";
import { bearerToken, isTenantMember, usesServerAi } from "@/lib/controlPlane/tenantMember";

const L = { tenant_supabase_url: "https://abc.supabase.co/", tenant_supabase_anon_key: "ANON" };
const JWT = "eyJhbGciOi.eyJzdWIiOi.c2ln";
const reply = (status: number, body: unknown) => vi.fn(async (_u: string | URL | Request, _i?: RequestInit) => new Response(JSON.stringify(body), { status }));

describe("원 구성원 확인 (서버 AI 자원 보호)", () => {
  it("Bearer 토큰 형식만 통과", () => {
    expect(bearerToken(`Bearer ${JWT}`)).toBe(JWT);
    expect(bearerToken("Bearer ANON")).toBeNull();
    expect(bearerToken(null)).toBeNull();
    expect(bearerToken("Bearer " + "a.b.c".padEnd(5000, "x"))).toBeNull();
  });

  it("km_is_member 를 호출자 토큰으로 실행, true 일 때만 구성원", async () => {
    const f = reply(200, true);
    expect(await isTenantMember(L, JWT, f as unknown as typeof fetch)).toBe(true);
    const [url, init] = f.mock.calls[0];
    expect(String(url)).toBe("https://abc.supabase.co/rest/v1/rpc/km_is_member");
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bearer ${JWT}`);
    expect((init!.headers as Record<string, string>).apikey).toBe("ANON");
    expect(await isTenantMember(L, JWT, reply(200, false) as unknown as typeof fetch)).toBe(false);
    expect(await isTenantMember(L, JWT, reply(401, { message: "JWT expired" }) as unknown as typeof fetch)).toBe(false);
    const boom = vi.fn(async () => { throw new Error("net"); });
    expect(await isTenantMember(L, JWT, boom as unknown as typeof fetch)).toBe(false);
    const none = vi.fn();
    expect(await isTenantMember(L, null, none as unknown as typeof fetch)).toBe(false);
    expect(none).not.toHaveBeenCalled();
  });

  it("서버 자원 사용 판단: 원 키 없음 또는 Ollama", () => {
    expect(usesServerAi("gemini_free", undefined)).toBe(true);
    expect(usesServerAi("gemini_free", "AIza…")).toBe(false);
    expect(usesServerAi("groq", "gsk")).toBe(false);
    expect(usesServerAi("ollama", "x")).toBe(true);
  });
});
