// /api/ai · /api/ledger/classify 라우트: 서버 AI 키는 원 구성원만 쓰는지 (라이선스·AI 호출은 가짜)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const license = {
  slug: "hanul",
  tenant_supabase_url: "https://tenant.example.co",
  tenant_supabase_anon_key: "anon",
  tenant_ai_provider: "gemini" as const,
};

vi.mock("@/lib/controlPlane/apiGuard", () => ({
  NO_STORE: {},
  requireActiveLicense: vi.fn(async () => ({ license })),
}));
const generateText = vi.fn(async (_o: Record<string, unknown>) => ({ text: "관찰 결과", provider: "gemini", model: "m" }));
vi.mock("@/lib/ai/router", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/router")>()),
  generateText: (o: Record<string, unknown>) => generateText(o),
}));
const classifyItems = vi.fn(async (_n: string[], _o: Record<string, unknown>) => ({ items: [] as unknown[], warning: undefined as string | undefined }));
vi.mock("@/lib/ledger/pipeline", () => ({
  classifyItems: (n: string[], o: Record<string, unknown>) => classifyItems(n, o),
}));

const JWT = "aaa.bbb.ccc";
let memberAnswer: unknown = true;
const fetchMock = vi.fn(async (_u: string, _i?: RequestInit) =>
  new Response(JSON.stringify(memberAnswer), { status: 200, headers: { "content-type": "application/json" } }));

beforeEach(() => {
  memberAnswer = true;
  fetchMock.mockClear();
  generateText.mockClear();
  classifyItems.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const req = (url: string, body: unknown, token?: string) =>
  new NextRequest(url, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
const obs = { slug: "hanul", task: "observation", input: { childName: "민준", keywords: "블록 놀이" } };

describe("/api/ai 서버 키 보호", () => {
  it("로그인 없이 원 키도 없으면 401, AI 호출 안 함", async () => {
    const { POST } = await import("@/app/api/ai/route");
    const res = await POST(req("http://x/api/ai", obs));
    expect(res.status).toBe(401);
    expect(generateText).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("구성원 토큰이면 원 DB km_is_member 확인 후 허용", async () => {
    const { POST } = await import("@/app/api/ai/route");
    const res = await POST(req("http://x/api/ai", obs, JWT));
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://tenant.example.co/rest/v1/rpc/km_is_member");
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bearer ${JWT}`);
    expect(generateText).toHaveBeenCalledOnce();
  });

  it("다른 원 구성원(false 응답)이면 401", async () => {
    memberAnswer = false;
    const { POST } = await import("@/app/api/ai/route");
    expect((await POST(req("http://x/api/ai", obs, JWT))).status).toBe(401);
    expect(generateText).not.toHaveBeenCalled();
  });

  it("원 키를 직접 보내면 로그인 없이도 허용, 제공자는 라이선스 값으로 고정", async () => {
    const { POST } = await import("@/app/api/ai/route");
    const res = await POST(req("http://x/api/ai", { ...obs, apiKey: " my-key ", provider: "ollama" }));
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(generateText.mock.calls[0][0]).toMatchObject({ provider: "gemini", apiKey: "my-key" });
  });
});

describe("/api/ledger/classify 서버 키 보호", () => {
  it("비구성원은 키워드 분류로 낮추고 경고", async () => {
    const { POST } = await import("@/app/api/ledger/classify/route");
    const res = await POST(req("http://x/api/ledger/classify", { slug: "hanul", names: ["물티슈"] }));
    expect(res.status).toBe(200);
    expect(classifyItems.mock.calls[0][1]).toMatchObject({ useAi: false });
    expect((await res.json()).warning).toContain("키워드로만");
  });

  it("구성원은 AI 분류", async () => {
    const { POST } = await import("@/app/api/ledger/classify/route");
    const res = await POST(req("http://x/api/ledger/classify", { slug: "hanul", names: ["물티슈"] }, JWT));
    expect(classifyItems.mock.calls[0][1]).toMatchObject({ useAi: true });
    expect((await res.json()).warning).toBeUndefined();
  });
});
