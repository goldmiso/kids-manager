// 분류 파이프라인: 규칙 → (애매한 것만) AI → 실패 시 규칙 결과로 폴백
import type { AiProvider } from "@/lib/license";
import { AiError } from "@/lib/ai/router";
import { classifyByRules, type LedgerCategory } from "./categories";
import { classifyWithAi } from "./aiClassify";

export type ClassifySource = "rule" | "ai" | "guess";

export interface Classified {
  category: LedgerCategory;
  source: ClassifySource;
}

export async function classifyItems(
  names: string[],
  opts: { useAi: boolean; provider: AiProvider; apiKey?: string },
  fetchImpl?: typeof fetch,
): Promise<{ results: Classified[]; aiUsed: number; warning?: string }> {
  const results: Classified[] = names.map((n) => {
    const r = classifyByRules(n);
    return { category: r.category, source: r.confident ? "rule" : "guess" };
  });
  const pending = results.map((r, i) => (r.source === "guess" ? i : -1)).filter((i) => i >= 0);
  if (!opts.useAi || pending.length === 0) return { results, aiUsed: 0 };

  try {
    const ai = await classifyWithAi(pending.map((i) => names[i]), { provider: opts.provider, apiKey: opts.apiKey }, fetchImpl);
    let used = 0;
    pending.forEach((idx, k) => {
      const c = ai[k];
      if (c) { results[idx] = { category: c, source: "ai" }; used++; }
    });
    return { results, aiUsed: used };
  } catch (e) {
    const msg = e instanceof AiError ? e.message : "AI 분류 호출 실패";
    return { results, aiUsed: 0, warning: `AI 분류를 건너뛰고 키워드 추정으로 분류했습니다: ${msg}` };
  }
}
