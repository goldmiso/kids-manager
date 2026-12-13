// supabase/tenant_init.sql → src/generated/tenantInitSql.ts
// /admin 의 "tenant_init.sql 원클릭 복사" 기능이 Vercel 배포에서도 동작하도록
// 빌드 시점에 SQL 원본을 번들에 포함시킵니다. (원본은 supabase/ 폴더 1곳)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, "../../../supabase/tenant_init.sql");
const out = resolve(here, "../src/generated/tenantInitSql.ts");
const sql = readFileSync(src, "utf8").replace(/\r\n/g, "\n");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  "// 자동 생성 파일 — 직접 수정하지 마세요. 원본: supabase/tenant_init.sql (npm run sync-sql)\n" +
    `export const TENANT_INIT_SQL = ${JSON.stringify(sql)};\n`,
);
console.log(`[sync-sql] ${src} → ${out}`);
