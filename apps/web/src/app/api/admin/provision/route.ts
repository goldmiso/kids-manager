// POST /api/admin/provision  (관리자 로그인 필요 — middleware)
// 설치 마법사: 원장님 Supabase 계정에 원 DB 를 만들고 tenant_init.sql 을 실행합니다.
// { action: "orgs", pat }
// { action: "create", pat, orgSlug, slug, region }            → { ref, dbPass }
// { action: "status", pat, ref }                              → { status, ready }
// { action: "init", pat, ref, slug, directorName?, directorEmail? } → { url, anonKey, state }
// { action: "upgrade", pat, url }                              → 기존 원 DB 를 최신 tenant_init.sql 로 갱신
// 토큰(pat)은 요청 처리에만 쓰고 저장·로그하지 않습니다.
import { NextResponse, type NextRequest } from "next/server";
import { NO_STORE } from "@/lib/controlPlane/apiGuard";
import { validateSlug } from "@/lib/license";
import { TENANT_INIT_SQL } from "@/generated/tenantInitSql";
import {
  DIRECTOR_SQL, FAILED_STATUSES, MgmtError, REGIONS, configureAuth, createProject, generateDbPassword,
  getProjectStatus, getPublicKey, listOrganizations, projectUrl, refFromUrl, runSql, validRef, validateDirector, validatePat,
  type RegionCode,
} from "@/lib/provision/supabaseMgmt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ok = (body: Record<string, unknown>) => NextResponse.json({ ok: true, ...body }, { headers: NO_STORE });
const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status, headers: NO_STORE });

function appOrigin(req: NextRequest): string {
  return (process.env.APP_ORIGIN || req.nextUrl.origin).replace(/\/+$/, "");
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("JSON 본문이 필요합니다.", 400);
  try {
    const pat = validatePat(body.pat);
    const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string).trim() : "");

    switch (body.action) {
      case "orgs":
        return ok({ orgs: await listOrganizations(pat), regions: REGIONS });

      case "create": {
        const slug = str("slug").toLowerCase();
        const slugErr = validateSlug(slug);
        if (slugErr) return fail(slugErr, 400);
        const region = (str("region") || "ap-northeast-2") as RegionCode;
        const dbPass = generateDbPassword();
        const p = await createProject(pat, {
          organizationSlug: str("orgSlug"),
          name: `kids-manager-${slug}`,
          region,
          dbPass,
          siteUrl: `${appOrigin(req)}/${slug}`,
        });
        return ok({ ref: p.ref, status: p.status, url: projectUrl(p.ref), dbPass });
      }

      case "status": {
        const status = await getProjectStatus(pat, validRef(body.ref));
        return ok({ status, ready: status === "ACTIVE_HEALTHY", failed: FAILED_STATUSES.includes(status) });
      }

      case "init": {
        const ref = validRef(body.ref);
        const slug = str("slug").toLowerCase();
        const slugErr = validateSlug(slug);
        if (slugErr) return fail(slugErr, 400);
        const director = validateDirector(body.directorName, body.directorEmail);
        await runSql(pat, ref, TENANT_INIT_SQL);
        if (director) await runSql(pat, ref, DIRECTOR_SQL, [director.name, director.email]);
        const origin = appOrigin(req);
        await configureAuth(pat, ref, `${origin}/${slug}`, origin);
        const anonKey = await getPublicKey(pat, ref);
        return ok({ url: projectUrl(ref), anonKey, directorRegistered: !!director });
      }

      case "upgrade": {
        const ref = refFromUrl(str("url"));
        if (!ref) return fail("supabase.co 프로젝트 주소가 아닙니다. (직접 SQL Editor 에서 tenant_init.sql 을 실행하세요)", 400);
        await runSql(pat, ref, TENANT_INIT_SQL);
        return ok({ ref });
      }

      default:
        return fail("action 은 orgs | create | status | init | upgrade", 400);
    }
  } catch (e) {
    if (e instanceof MgmtError) return fail(e.message, e.status);
    console.error("[admin/provision]", (e as Error)?.message);
    return fail("설치 처리 중 오류가 발생했습니다.", 500);
  }
}
