"use client";
// 카드뉴스 1080×1080 카드 렌더링 + 이미지 변환 (브라우저 html-to-image)
import { forwardRef } from "react";
import type { CardNews } from "@/lib/social/cardNews";
import type { Theme } from "@/lib/themes";

export const CARD_SIZE = 1080;
const FONT = '"Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif';

export interface Brand {
  theme: Theme;
  daycareName: string;
  logoUrl: string | null;
}

/** 표지 1장 + 본문 카드 → 총 장수 */
export const deckLength = (c: CardNews) => 1 + c.slides.length;

export const Card = forwardRef<HTMLDivElement, { card: CardNews; index: number; brand: Brand }>(function Card(
  { card, index, brand },
  ref,
) {
  const { theme } = brand;
  const total = deckLength(card);
  const base: React.CSSProperties = {
    width: CARD_SIZE, height: CARD_SIZE, position: "relative", overflow: "hidden", boxSizing: "border-box",
    fontFamily: FONT, letterSpacing: "-0.02em", wordBreak: "keep-all", overflowWrap: "anywhere",
  };

  if (index === 0) {
    return (
      <div ref={ref} style={{ ...base, background: `linear-gradient(150deg, ${theme.primary} 0%, ${theme.accent} 100%)`, color: "#fff", padding: 96 }}>
        <div style={{ position: "absolute", right: -160, top: -160, width: 560, height: 560, borderRadius: "50%", background: "rgba(255,255,255,.14)" }} />
        <div style={{ position: "absolute", left: -120, bottom: -200, width: 420, height: 420, borderRadius: "50%", background: "rgba(255,255,255,.10)" }} />
        <div style={{ display: "inline-block", padding: "12px 30px", borderRadius: 999, background: "rgba(255,255,255,.22)", fontSize: 34, fontWeight: 700 }}>
          부모교육
        </div>
        <div style={{ position: "absolute", left: 96, right: 96, top: 300 }}>
          <div style={{ fontSize: 88, fontWeight: 800, lineHeight: 1.22 }}>{card.title || "제목을 입력하세요"}</div>
          {card.subtitle && <div style={{ marginTop: 36, fontSize: 42, lineHeight: 1.5, opacity: 0.92 }}>{card.subtitle}</div>}
        </div>
        <div style={{ position: "absolute", left: 96, right: 96, bottom: 84, display: "flex", alignItems: "center", gap: 24 }}>
          {brand.logoUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={brand.logoUrl} alt="" crossOrigin="anonymous" style={{ width: 96, height: 96, objectFit: "contain", borderRadius: 22, background: "#fff", padding: 10 }} />
          )}
          <div style={{ fontSize: 36, fontWeight: 700 }}>{brand.daycareName}</div>
          <div style={{ flex: 1 }} />
          <div style={{ fontSize: 30, opacity: 0.85 }}>넘겨 보세요 →</div>
        </div>
      </div>
    );
  }

  const s = card.slides[index - 1] ?? { heading: "", body: "" };
  return (
    <div ref={ref} style={{ ...base, background: theme.soft, color: "#1d2230", padding: "100px 96px" }}>
      <div style={{ position: "absolute", right: -120, bottom: -120, width: 380, height: 380, borderRadius: "50%", background: theme.accent, opacity: 0.18 }} />
      <div style={{ display: "flex", alignItems: "center", gap: 24 }}>
        <div style={{ width: 92, height: 92, borderRadius: "50%", background: theme.primary, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 40, fontWeight: 800 }}>
          {String(index).padStart(2, "0")}
        </div>
        <div style={{ height: 8, width: 120, borderRadius: 4, background: theme.accent }} />
      </div>
      <div style={{ marginTop: 64, fontSize: 68, fontWeight: 800, lineHeight: 1.3, color: theme.primary }}>{s.heading}</div>
      <div style={{ marginTop: 48, fontSize: s.body.length > 90 ? 40 : 44, lineHeight: 1.65, whiteSpace: "pre-wrap" }}>{s.body}</div>
      <div style={{ position: "absolute", left: 96, right: 96, bottom: 70, display: "flex", alignItems: "center", fontSize: 30, color: "#667085" }}>
        <span style={{ fontWeight: 700 }}>{brand.daycareName}</span>
        <span style={{ flex: 1 }} />
        <span>{index + 1} / {total}</span>
      </div>
    </div>
  );
});

/** 축소 미리보기 (원본 크기로 그린 뒤 CSS 축소) */
export function CardPreview({ card, index, brand, size = 300 }: { card: CardNews; index: number; brand: Brand; size?: number }) {
  return (
    <div style={{ width: size, height: size, overflow: "hidden", borderRadius: 12, border: "1px solid var(--line)", flex: "0 0 auto" }}>
      <div style={{ transform: `scale(${size / CARD_SIZE})`, transformOrigin: "top left", width: CARD_SIZE, height: CARD_SIZE }}>
        <Card card={card} index={index} brand={brand} />
      </div>
    </div>
  );
}

const PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** 화면 밖에 원본 크기로 그려 둔 카드 노드들을 이미지로 변환 */
export async function captureCards(nodes: HTMLElement[], format: "png" | "jpeg"): Promise<Blob[]> {
  const { toPng, toJpeg } = await import("html-to-image");
  const opts = { width: CARD_SIZE, height: CARD_SIZE, pixelRatio: 1, skipFonts: true, imagePlaceholder: PIXEL, cacheBust: true };
  const out: Blob[] = [];
  for (const n of nodes) {
    // 카드는 불투명 배경이라 backgroundColor 를 주지 않음 (주면 카드 배경색을 덮어씀)
    const url = format === "png" ? await toPng(n, opts) : await toJpeg(n, { ...opts, quality: 0.92 });
    out.push(await (await fetch(url)).blob());
  }
  return out;
}
