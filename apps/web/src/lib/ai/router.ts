// AI 라우터 — Gemini 무료 티어(기본) / Groq / Ollama
// 무상태: 프롬프트를 받아 결과 텍스트만 돌려주며 어떤 기록도 남기지 않습니다.
import type { AiProvider } from "@/lib/license";

export interface AiRequest {
  provider: AiProvider;
  prompt: string;
  system?: string;
  apiKey?: string; // 원장님 키 (요청마다 전달, 서버 저장 없음)
  model?: string;
  temperature?: number;
  json?: boolean; // JSON 응답 강제 (분류 등)
}

export interface AiResult {
  text: string;
  provider: AiProvider;
  model: string;
}

export class AiError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

type FetchLike = typeof fetch;

const env = (k: string) => (typeof process !== "undefined" ? process.env[k] : undefined) || undefined;

export function defaultModel(provider: AiProvider): string {
  switch (provider) {
    case "gemini_free":
      return env("GEMINI_MODEL") ?? "gemini-2.5-flash";
    case "groq":
      return env("GROQ_MODEL") ?? "llama-3.3-70b-versatile";
    case "ollama":
      return env("OLLAMA_MODEL") ?? "llama3.2";
  }
}

async function readError(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  try {
    const j = JSON.parse(body);
    return j?.error?.message ?? j?.error ?? body.slice(0, 300);
  } catch {
    return body.slice(0, 300);
  }
}

/** Gemini 오류를 원장님이 알아들을 수 있는 말로 (키 문제는 401 → 화면에서 저장 차단) */
export function geminiError(status: number, msg: string): AiError {
  if (status === 429) return new AiError(`Gemini 무료 한도를 초과했습니다. 잠시 후 다시 시도하세요. (${msg})`, 429);
  if (/API[_ ]?KEY[_ ]?INVALID|API key not valid|API key expired/i.test(msg)) {
    return new AiError("Gemini API 키가 올바르지 않거나 만료되었습니다. Google AI Studio 에서 키를 다시 복사해 붙여넣으세요.", 401);
  }
  if (status === 403) {
    return new AiError(`이 키로는 Gemini 를 쓸 수 없습니다(권한 없음). AI Studio 에서 새 키를 만들어 보세요. (${msg})`, 401);
  }
  if (status === 404) return new AiError(`Gemini 모델을 찾을 수 없습니다. GEMINI_MODEL 설정을 확인하세요. (${msg})`, 502);
  return new AiError(`Gemini 오류(${status}): ${msg}`, 502);
}

/** 형식만 대략 확인 (AI Studio 키는 'AIza' + 35자) — 확인 요청 전에 오타를 거르는 용도 */
export function looksLikeGeminiKey(key: string): boolean {
  return /^AIza[0-9A-Za-z_-]{35}$/.test(key.trim());
}

export async function generateText(req: AiRequest, fetchImpl: FetchLike = fetch): Promise<AiResult> {
  const prompt = req.prompt?.trim();
  if (!prompt) throw new AiError("프롬프트가 비어 있습니다.", 400);
  const model = req.model || defaultModel(req.provider);
  const temperature = req.temperature ?? 0.7;
  const signal = AbortSignal.timeout(60_000);

  if (req.provider === "gemini_free") {
    const key = req.apiKey || env("GEMINI_API_KEY");
    if (!key) throw new AiError("Gemini API 키가 없습니다. 온보딩 6단계에서 원장님 무료 키를 등록하세요.", 400);
    const res = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        signal,
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { temperature, ...(req.json ? { responseMimeType: "application/json" } : {}) },
        }),
      },
    );
    if (!res.ok) throw geminiError(res.status, await readError(res));
    const j = await res.json();
    const text = (j?.candidates?.[0]?.content?.parts ?? [])
      .map((p: { text?: string }) => p.text ?? "")
      .join("")
      .trim();
    if (!text) throw new AiError("Gemini 응답이 비어 있습니다 (안전 필터 차단 가능).");
    return { text, provider: req.provider, model };
  }

  if (req.provider === "groq") {
    const key = req.apiKey || env("GROQ_API_KEY");
    if (!key) throw new AiError("Groq API 키가 없습니다.", 400);
    const res = await fetchImpl("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature,
        ...(req.json ? { response_format: { type: "json_object" } } : {}),
        messages: [
          ...(req.system ? [{ role: "system", content: req.system }] : []),
          { role: "user", content: prompt },
        ],
      }),
    });
    if (!res.ok) throw new AiError(`Groq 오류(${res.status}): ${await readError(res)}`, res.status === 429 ? 429 : 502);
    const j = await res.json();
    const text = String(j?.choices?.[0]?.message?.content ?? "").trim();
    if (!text) throw new AiError("Groq 응답이 비어 있습니다.");
    return { text, provider: req.provider, model };
  }

  if (req.provider === "ollama") {
    const base = (env("OLLAMA_BASE_URL") ?? "http://localhost:11434").replace(/\/+$/, "");
    let res: Response;
    try {
      res = await fetchImpl(`${base}/api/chat`, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          stream: false,
          ...(req.json ? { format: "json" } : {}),
          options: { temperature },
          messages: [
            ...(req.system ? [{ role: "system", content: req.system }] : []),
            { role: "user", content: prompt },
          ],
        }),
      });
    } catch {
      throw new AiError(`Ollama(${base})에 연결할 수 없습니다. 로컬 PC에서 'ollama serve' 실행 여부를 확인하세요.`, 503);
    }
    if (!res.ok) throw new AiError(`Ollama 오류(${res.status}): ${await readError(res)}`);
    const j = await res.json();
    const text = String(j?.message?.content ?? "").trim();
    if (!text) throw new AiError("Ollama 응답이 비어 있습니다.");
    return { text, provider: req.provider, model };
  }

  throw new AiError(`지원하지 않는 AI 제공자입니다: ${String((req as AiRequest).provider)}`, 400);
}
