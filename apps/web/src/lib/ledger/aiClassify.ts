// 애매한 품목을 AI 로 분류 (JSON 응답)
import { generateText, type AiRequest } from "@/lib/ai/router";
import { isLedgerCategory, type LedgerCategory } from "./categories";

export const CLASSIFY_SYSTEM =
  "당신은 대한민국 어린이집 회계 담당자입니다. 구매 품목을 어린이집 4대 장부로 분류합니다.\n" +
  "meal=급간식(식재료·간식·음료), equipment=비품(소모품·위생·청소·사무·가구·주방용품), " +
  "teaching_aid=교구(놀잇감·교재·미술재료·악기·체육교구), book=도서(그림책·동화·전집 등 책), other=그 외.\n" +
  "반드시 JSON 으로만 답하세요.";

export function buildClassifyPrompt(names: string[]): string {
  return (
    "다음 품목들을 분류해 {\"results\":[{\"i\":번호,\"c\":\"meal|equipment|teaching_aid|book|other\"}]} 형식으로만 답하세요.\n" +
    names.map((n, i) => `${i}. ${n}`).join("\n")
  );
}

export function parseClassifyResponse(text: string, count: number): (LedgerCategory | null)[] {
  const out: (LedgerCategory | null)[] = Array(count).fill(null);
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  let data: unknown;
  try {
    data = JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (!m) return out;
    try { data = JSON.parse(m[0]); } catch { return out; }
  }
  const results = Array.isArray(data) ? data : (data as { results?: unknown })?.results;
  if (!Array.isArray(results)) return out;
  for (const r of results as Array<{ i?: unknown; c?: unknown }>) {
    const i = Number(r?.i);
    if (Number.isInteger(i) && i >= 0 && i < count && isLedgerCategory(r?.c)) out[i] = r.c;
  }
  return out;
}

export async function classifyWithAi(
  names: string[],
  ai: Pick<AiRequest, "provider" | "apiKey">,
  fetchImpl?: typeof fetch,
): Promise<(LedgerCategory | null)[]> {
  const out: (LedgerCategory | null)[] = [];
  for (let start = 0; start < names.length; start += 40) {
    const chunk = names.slice(start, start + 40);
    const r = await generateText(
      { ...ai, prompt: buildClassifyPrompt(chunk), system: CLASSIFY_SYSTEM, temperature: 0, json: true },
      fetchImpl,
    );
    out.push(...parseClassifyResponse(r.text, chunk.length));
  }
  return out;
}
