// 부모교육 카드뉴스: AI 프롬프트 · 응답 파싱 · 캡션 조립 (순수 함수 — 서버/브라우저/테스트 공용)

export interface CardSlide {
  heading: string;
  body: string;
}

export interface CardNews {
  title: string;
  subtitle: string;
  slides: CardSlide[]; // 표지 다음에 오는 본문 카드 (표지는 title/subtitle 로 자동 생성)
  caption: string;
  hashtags: string[];
}

export const AUDIENCES = {
  infant: "영아(0~2세) 부모",
  toddler: "유아(3~5세) 부모",
  all: "어린이집 전체 부모",
} as const;
export type Audience = keyof typeof AUDIENCES;

export const LIMITS = {
  title: 40,
  subtitle: 60,
  heading: 26,
  body: 130,
  caption: 1500,
  hashtag: 30,
  hashtags: 15,
  minSlides: 2,
  maxSlides: 9, // 인스타 캐러셀 최대 10장 = 표지 1 + 본문 9
} as const;

export const CARD_NEWS_SYSTEM =
  "당신은 대한민국 어린이집의 부모교육 콘텐츠 에디터입니다. " +
  "보건복지부 표준보육과정·누리과정과 일반적으로 인정되는 육아 상식에 근거해, 부모가 집에서 바로 실천할 수 있는 내용을 씁니다. " +
  "따뜻하고 쉬운 존댓말(~해요)을 쓰고, 의학적 진단·치료 단정, 특정 상품 홍보, 공포 조장, 출처 없는 통계 수치를 쓰지 않습니다. " +
  "실제 아동의 이름이나 사례를 지어내지 않습니다. 반드시 JSON 으로만 답하세요.";

export function buildCardNewsPrompt(i: { topic: string; audience?: Audience; slideCount?: number; notes?: string }): string {
  const n = clampInt(i.slideCount ?? 5, LIMITS.minSlides, LIMITS.maxSlides);
  return [
    `주제: ${i.topic}`,
    `대상: ${AUDIENCES[i.audience ?? "all"]}`,
    i.notes ? `원에서 꼭 넣고 싶은 내용: ${i.notes}` : null,
    "",
    `인스타그램 정사각형 카드뉴스를 만듭니다. 표지 1장 + 본문 카드 ${n}장입니다.`,
    `- title: 표지 제목 (${LIMITS.title}자 이내, 궁금증을 주는 한 문장)`,
    `- subtitle: 표지 부제 (${LIMITS.subtitle}자 이내)`,
    `- slides: 본문 카드 ${n}개. 각 카드 heading(${LIMITS.heading}자 이내), body(${LIMITS.body}자 이내, 2~3문장).`,
    "  마지막 카드는 핵심 요약 또는 '오늘 집에서 해 보세요' 실천 팁으로 마무리합니다.",
    `- caption: 인스타 본문 (3~6문장, ${LIMITS.caption}자 이내, 이모지 1~3개 허용, 해시태그는 넣지 마세요)`,
    "- hashtags: 관련 해시태그 5~10개 (# 없이 단어만)",
    "",
    '형식: {"title":"","subtitle":"","slides":[{"heading":"","body":""}],"caption":"","hashtags":[""]}',
  ]
    .filter((l) => l !== null)
    .join("\n");
}

function clampInt(n: number, min: number, max: number): number {
  const v = Math.round(Number.isFinite(n) ? n : min);
  return Math.min(max, Math.max(min, v));
}

const clean = (v: unknown, max: number) =>
  (typeof v === "string" ? v : "")
    .replace(/\*\*|__|^#+\s*/gm, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim()
    .slice(0, max);

export function normalizeHashtags(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[\s,]+/) : [];
  const out: string[] = [];
  for (const h of raw) {
    if (typeof h !== "string") continue;
    const tag = h.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "").slice(0, LIMITS.hashtag);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= LIMITS.hashtags) break;
  }
  return out;
}

/** 편집기·AI 응답을 저장 가능한 형태로 정규화 (길이 제한·빈 카드 제거) */
export function normalizeCardNews(d: Partial<Record<keyof CardNews, unknown>>): CardNews {
  const slides = (Array.isArray(d.slides) ? d.slides : [])
    .map((s: unknown) => {
      const o = (s ?? {}) as Record<string, unknown>;
      return { heading: clean(o.heading ?? o.title, LIMITS.heading), body: clean(o.body ?? o.text, LIMITS.body) };
    })
    .filter((s) => s.heading || s.body)
    .slice(0, LIMITS.maxSlides);
  return {
    title: clean(d.title, LIMITS.title),
    subtitle: clean(d.subtitle, LIMITS.subtitle),
    slides,
    caption: clean(d.caption, LIMITS.caption).replace(/(^|\s)#[\p{L}\p{N}_]+/gu, "").trim(),
    hashtags: normalizeHashtags(d.hashtags),
  };
}

export class CardNewsParseError extends Error {}

/** AI 응답(JSON, 코드블록 감쌈 허용) → CardNews */
export function parseCardNews(text: string): CardNews {
  const cleaned = text.replace(/^\s*```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  let data: unknown;
  try {
    data = JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (!m) throw new CardNewsParseError("AI 응답에서 카드뉴스 JSON 을 찾지 못했습니다. 다시 생성해 주세요.");
    try {
      data = JSON.parse(m[0]);
    } catch {
      throw new CardNewsParseError("AI 응답 JSON 형식이 올바르지 않습니다. 다시 생성해 주세요.");
    }
  }
  const c = normalizeCardNews((data ?? {}) as Record<string, unknown>);
  if (!c.title || c.slides.length < 1) {
    throw new CardNewsParseError("AI 응답에 제목 또는 카드 내용이 없습니다. 다시 생성해 주세요.");
  }
  return c;
}

/** 인스타 캡션 = 본문 + 해시태그 (인스타 한도 2,200자 · 해시태그 30개) */
export function composeCaption(caption: string, hashtags: string[]): string {
  const tags = normalizeHashtags(hashtags).map((h) => `#${h}`).join(" ");
  const body = caption.trim();
  return (tags ? `${body}\n\n${tags}` : body).slice(0, 2200);
}

/** content_queue.slides_json 에 저장하는 형태 */
export interface StoredCardNews {
  version: 1;
  subtitle: string;
  slides: CardSlide[];
  hashtags: string[];
}

export function toStored(c: CardNews): StoredCardNews {
  return { version: 1, subtitle: c.subtitle, slides: c.slides, hashtags: c.hashtags };
}

export function fromStored(row: { title: string; caption: string | null; slides_json: unknown }): CardNews {
  const s = row.slides_json;
  // 구버전/외부 입력: 배열만 저장된 경우도 허용
  const obj = (Array.isArray(s) ? { slides: s } : (s ?? {})) as Record<string, unknown>;
  return normalizeCardNews({ ...obj, title: row.title, caption: row.caption ?? "" });
}
