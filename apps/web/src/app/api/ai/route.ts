// POST /api/ai  { slug, task: "observation" | "card_news" | "raw", provider?, apiKey?, model?, input }
// 원별 무료 AI 키(요청마다 전달)로 호출만 중계하고 어떤 기록도 남기지 않습니다.
import { NextResponse, type NextRequest } from "next/server";
import { requireActiveLicense, NO_STORE } from "@/lib/controlPlane/apiGuard";
import { AiError, generateText } from "@/lib/ai/router";
import { SERVER_AI_DENIED, bearerToken, isTenantMember, usesServerAi } from "@/lib/controlPlane/tenantMember";
import { OBSERVATION_SYSTEM, buildObservationPrompt } from "@/lib/ai/prompts";
import { AUDIENCES, CARD_NEWS_SYSTEM, CardNewsParseError, buildCardNewsPrompt, parseCardNews, type Audience } from "@/lib/social/cardNews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "JSON 본문이 필요합니다." }, { status: 400, headers: NO_STORE });
  }
  const gate = await requireActiveLicense(typeof body.slug === "string" ? body.slug : null);
  if ("response" in gate) return gate.response;

  // 제공자는 원 라이선스에 지정된 것만 (요청으로 바꾸면 서버의 다른 키를 쓰게 되므로)
  const provider = gate.license.tenant_ai_provider;
  const input = (body.input ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max = 4000) => (typeof v === "string" ? v.slice(0, max) : "");

  let prompt: string;
  let system: string | undefined;
  if (body.task === "observation") {
    const childName = str(input.childName, 50);
    const keywords = str(input.keywords, 2000);
    if (!childName || !keywords) {
      return NextResponse.json({ ok: false, error: "아동 이름과 키워드를 입력하세요." }, { status: 400, headers: NO_STORE });
    }
    prompt = buildObservationPrompt({ childName, keywords, className: str(input.className, 50), date: str(input.date, 20) });
    system = OBSERVATION_SYSTEM;
  } else if (body.task === "card_news") {
    const topic = str(input.topic, 200).trim();
    if (!topic) {
      return NextResponse.json({ ok: false, error: "카드뉴스 주제를 입력하세요." }, { status: 400, headers: NO_STORE });
    }
    const audience = (Object.keys(AUDIENCES) as Audience[]).find((a) => a === input.audience) ?? "all";
    prompt = buildCardNewsPrompt({ topic, audience, slideCount: Number(input.slideCount) || 5, notes: str(input.notes, 500) });
    system = CARD_NEWS_SYSTEM;
  } else if (body.task === "raw") {
    prompt = str(input.prompt);
    system = str(input.system) || undefined;
  } else {
    return NextResponse.json({ ok: false, error: "task 는 observation | card_news | raw" }, { status: 400, headers: NO_STORE });
  }

  const apiKey = str(body.apiKey, 200).trim() || undefined;
  if (usesServerAi(provider, apiKey) && !(await isTenantMember(gate.license, bearerToken(req.headers.get("authorization"))))) {
    return NextResponse.json({ ok: false, error: SERVER_AI_DENIED }, { status: 401, headers: NO_STORE });
  }

  try {
    const r = await generateText({
      provider,
      prompt,
      system,
      apiKey,
      ...(body.task === "card_news" ? { json: true, temperature: 0.8 } : {}),
    });
    if (body.task === "card_news") {
      return NextResponse.json({ ok: true, ...r, cardNews: parseCardNews(r.text) }, { headers: NO_STORE });
    }
    return NextResponse.json({ ok: true, ...r }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof CardNewsParseError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: 502, headers: NO_STORE });
    }
    if (e instanceof AiError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status, headers: NO_STORE });
    }
    const msg = e instanceof Error && e.name === "TimeoutError" ? "AI 응답 시간이 초과되었습니다." : "AI 호출 중 오류가 발생했습니다.";
    console.error("[api/ai]", e);
    return NextResponse.json({ ok: false, error: msg }, { status: 502, headers: NO_STORE });
  }
}
