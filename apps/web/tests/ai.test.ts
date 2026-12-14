import { describe, expect, it, vi } from "vitest";
import { AiError, generateText, geminiError, looksLikeGeminiKey } from "@/lib/ai/router";
import { buildObservationPrompt } from "@/lib/ai/prompts";

function mockFetch(status: number, body: unknown) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

describe("AI 라우터", () => {
  it("Gemini: 키는 헤더로, system/contents 형식, 응답 파싱", async () => {
    const f = mockFetch(200, { candidates: [{ content: { parts: [{ text: "초안" }, { text: "입니다" }] } }] });
    const r = await generateText({ provider: "gemini_free", prompt: "p", system: "s", apiKey: "AIzaTEST" }, f as unknown as typeof fetch);
    expect(r).toEqual({ text: "초안입니다", provider: "gemini_free", model: "gemini-2.5-flash" });
    const [url, init] = f.mock.calls[0];
    expect(String(url)).toContain("/models/gemini-2.5-flash:generateContent");
    expect(String(url)).not.toContain("AIzaTEST");
    expect((init!.headers as Record<string, string>)["x-goog-api-key"]).toBe("AIzaTEST");
    const body = JSON.parse(String(init!.body));
    expect(body.systemInstruction.parts[0].text).toBe("s");
    expect(body.contents[0].parts[0].text).toBe("p");
  });

  it("Gemini 키 없으면 400", async () => {
    delete process.env.GEMINI_API_KEY;
    await expect(generateText({ provider: "gemini_free", prompt: "p" }, mockFetch(200, {}) as unknown as typeof fetch))
      .rejects.toMatchObject({ status: 400 });
  });

  it("Gemini 429 → 무료 한도 안내", async () => {
    const e = await generateText({ provider: "gemini_free", prompt: "p", apiKey: "k" }, mockFetch(429, { error: { message: "quota" } }) as unknown as typeof fetch).catch((x) => x);
    expect(e).toBeInstanceOf(AiError);
    expect(e.status).toBe(429);
    expect(e.message).toContain("무료 한도");
  });

  it("Groq: OpenAI 호환 형식", async () => {
    const f = mockFetch(200, { choices: [{ message: { content: "groq 결과" } }] });
    const r = await generateText({ provider: "groq", prompt: "p", apiKey: "gsk" }, f as unknown as typeof fetch);
    expect(r.text).toBe("groq 결과");
    const [url, init] = f.mock.calls[0];
    expect(String(url)).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer gsk");
  });

  it("Ollama: 로컬 /api/chat, 연결 실패 시 안내", async () => {
    const f = mockFetch(200, { message: { content: "로컬 결과" } });
    const r = await generateText({ provider: "ollama", prompt: "p" }, f as unknown as typeof fetch);
    expect(r.text).toBe("로컬 결과");
    expect(String(f.mock.calls[0][0])).toBe("http://localhost:11434/api/chat");
    const down = vi.fn(async () => { throw new TypeError("fetch failed"); });
    await expect(generateText({ provider: "ollama", prompt: "p" }, down as unknown as typeof fetch)).rejects.toMatchObject({ status: 503 });
  });

  it("관찰일지 프롬프트", () => {
    const p = buildObservationPrompt({ childName: "김하늘", className: "햇살반", keywords: "블록, 양보" });
    expect(p).toContain("아동: 김하늘");
    expect(p).toContain("반: 햇살반");
    expect(p).toContain("블록, 양보");
  });
});

describe("Gemini 연동 도우미", () => {
  it("잘못된 키 → 401 + 알아듣기 쉬운 안내, 한도 초과 → 429", async () => {
    const bad = mockFetch(400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } });
    await expect(generateText({ provider: "gemini_free", prompt: "p", apiKey: "AIzaX" }, bad as unknown as typeof fetch))
      .rejects.toMatchObject({ status: 401, message: expect.stringContaining("키가 올바르지 않거나") });
    expect(geminiError(429, "quota").status).toBe(429);
    expect(geminiError(403, "PERMISSION_DENIED").status).toBe(401);
    expect(geminiError(500, "boom")).toMatchObject({ status: 502, message: "Gemini 오류(500): boom" });
  });

  it("키 형식 확인", () => {
    expect(looksLikeGeminiKey("AIza" + "a".repeat(35))).toBe(true);
    expect(looksLikeGeminiKey(" AIza" + "B_-9".repeat(8) + "abc ")).toBe(true);
    expect(looksLikeGeminiKey("AIza123")).toBe(false);
    expect(looksLikeGeminiKey("sk-" + "a".repeat(36))).toBe(false);
  });
});
