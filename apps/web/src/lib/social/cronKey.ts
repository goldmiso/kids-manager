// 자동 게시 서버 인증키 — 서버 전용
// 키 = HMAC(CRON_SECRET, slug). 원 DB 에는 SHA-256 해시만 저장되며 키 원문은 어디에도 저장되지 않습니다.
// 중앙 DB 에 원별 비밀을 둘 필요가 없고, CRON_SECRET 을 바꾸면 모든 원의 키가 함께 무효화됩니다.
import { createHash, createHmac } from "node:crypto";

export function cronSecret(): string | null {
  const s = process.env.CRON_SECRET;
  return s && s.length >= 16 ? s : null;
}

export function cronKeyFor(slug: string, secret: string): string {
  return createHmac("sha256", secret).update(`kids-manager/social/${slug}`).digest("hex");
}

export function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}
