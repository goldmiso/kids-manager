import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "kids-manager · 어린이집 AI 업무자동화",
  description: "어린이집별 독립 DB 기반 업무자동화 (관찰일지 HWPX, 쿠팡 4대 장부, 카드뉴스)",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
