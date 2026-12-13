import { describe, expect, it, vi } from "vitest";
import {
  buildCardNewsPrompt, composeCaption, fromStored, normalizeHashtags, parseCardNews, toStored, CardNewsParseError, LIMITS,
} from "@/lib/social/cardNews";
import { defaultPostDate, formatKst, isoToKst, kstToIso } from "@/lib/social/schedule";
import { graphBase, publicImageUrl, publishToInstagram, InstagramError } from "@/lib/social/instagram";
import { cronKeyFor, sha256Hex } from "@/lib/social/cronKey";
import { publishNow, runTenantAutoPublish, setAutoPublish } from "@/lib/social/publisher";

const json = (status: number, body: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("카드뉴스 프롬프트·파싱", () => {
  it("프롬프트: 주제·대상·장수(2~9 제한)", () => {
    const p = buildCardNewsPrompt({ topic: "겨울 감기 예방", audience: "infant", slideCount: 20 });
    expect(p).toContain("겨울 감기 예방");
    expect(p).toContain("영아(0~2세) 부모");
    expect(p).toContain(`본문 카드 ${LIMITS.maxSlides}장`);
  });

  it("코드블록 JSON 파싱 + 길이 제한 + 해시태그 정리 + 캡션 속 해시태그 제거", () => {
    const c = parseCardNews("```json\n" + JSON.stringify({
      title: "**감기**를 이기는 5가지 습관",
      subtitle: "집에서 바로",
      slides: [{ heading: "손 씻기", body: "x".repeat(500) }, { heading: "", body: "" }, { title: "환기", text: "하루 3번" }],
      caption: "따뜻한 겨울 보내세요 #감기 #예방",
      hashtags: ["#부모교육", "부모교육", "어린이집!", "  ", 3],
    }) + "\n```");
    expect(c.title).toBe("감기를 이기는 5가지 습관");
    expect(c.slides).toHaveLength(2);
    expect(c.slides[0].body).toHaveLength(LIMITS.body);
    expect(c.slides[1]).toEqual({ heading: "환기", body: "하루 3번" });
    expect(c.caption).toBe("따뜻한 겨울 보내세요");
    expect(c.hashtags).toEqual(["부모교육", "어린이집"]);
  });

  it("앞뒤 잡담 섞인 응답도 JSON 추출, 내용 없으면 오류", () => {
    expect(parseCardNews('네! {"title":"t","slides":[{"heading":"h","body":"b"}]} 끝').title).toBe("t");
    expect(() => parseCardNews("죄송합니다")).toThrow(CardNewsParseError);
    expect(() => parseCardNews('{"title":"t","slides":[]}')).toThrow(CardNewsParseError);
  });

  it("캡션 조립: 본문 + 해시태그, 2200자 제한", () => {
    expect(composeCaption("안녕하세요", ["육아", "#어린이집"])).toBe("안녕하세요\n\n#육아 #어린이집");
    expect(composeCaption("본문", [])).toBe("본문");
    expect(composeCaption("가".repeat(3000), ["a"]).length).toBe(2200);
    expect(normalizeHashtags("#a, b  #c #a")).toEqual(["a", "b", "c"]);
  });

  it("저장 형식 왕복", () => {
    const c = parseCardNews(JSON.stringify({ title: "제목", subtitle: "부제", slides: [{ heading: "h", body: "b" }], caption: "캡션", hashtags: ["태그"] }));
    const back = fromStored({ title: c.title, caption: c.caption, slides_json: toStored(c) });
    expect(back).toEqual(c);
    expect(fromStored({ title: "구버전", caption: null, slides_json: [{ heading: "h", body: "b" }] }).slides).toHaveLength(1);
  });
});

describe("예약 시각 (KST)", () => {
  it("KST 21시 ↔ UTC 12시", () => {
    expect(kstToIso("2026-12-15")).toBe("2026-12-15T12:00:00.000Z");
    expect(kstToIso("2026-12-15", 8)).toBe("2026-12-14T23:00:00.000Z");
    expect(isoToKst("2026-12-14T23:00:00.000Z")).toEqual({ date: "2026-12-15", hour: 8 });
    expect(() => kstToIso("12/15")).toThrow();
  });
  it("기본 예약일: 밤 9시 전이면 오늘, 이후면 내일", () => {
    expect(defaultPostDate(new Date("2026-12-14T11:59:00Z"))).toBe("2026-12-14"); // 20:59 KST
    expect(defaultPostDate(new Date("2026-12-14T12:00:00Z"))).toBe("2026-12-15"); // 21:00 KST
    expect(defaultPostDate(new Date("2026-12-14T16:00:00Z"))).toBe("2026-12-15"); // 01:00 KST 다음날
  });
  it("표시 형식", () => {
    expect(formatKst("2026-12-14T12:00:00.000Z")).toBe("12월 14일(월) 밤 9시");
    expect(formatKst(null)).toBe("-");
  });
});

describe("인스타 게시 (Graph API)", () => {
  it("토큰 종류별 호스트", () => {
    expect(graphBase("IGAAxyz")).toMatch(/^https:\/\/graph\.instagram\.com\/v\d/);
    expect(graphBase("EAAxyz")).toMatch(/^https:\/\/graph\.facebook\.com\/v\d/);
  });

  it("공개 URL: 경로 인코딩", () => {
    expect(publicImageUrl("https://a.supabase.co/", "social-public", "id/1 2.jpg"))
      .toBe("https://a.supabase.co/storage/v1/object/public/social-public/id/1%202.jpg");
  });

  it("캐러셀: 자식 컨테이너 → 상태 확인 → 캐러셀 → 게시, 토큰은 헤더로만", async () => {
    let n = 0;
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (init?.method === "GET") return json(200, { status_code: "FINISHED" });
      if (u.endsWith("/media_publish")) return json(200, { id: "MEDIA9" });
      return json(200, { id: `C${++n}` });
    });
    const r = await publishToInstagram(
      { igUserId: "1784", accessToken: "IGAAtoken", imageUrls: ["https://x/1.jpg", "https://x/2.jpg"], caption: "캡션 #태그" },
      f as unknown as typeof fetch, async () => {},
    );
    expect(r.mediaId).toBe("MEDIA9");
    const posts = f.mock.calls.filter(([, i]) => i?.method === "POST").map(([u, i]) => [String(u), new URLSearchParams(String(i!.body))] as const);
    expect(posts[0][1].get("is_carousel_item")).toBe("true");
    expect(posts[0][1].get("image_url")).toBe("https://x/1.jpg");
    expect(posts[2][1].get("media_type")).toBe("CAROUSEL");
    expect(posts[2][1].get("children")).toBe("C1,C2");
    expect(posts[2][1].get("caption")).toBe("캡션 #태그");
    expect(posts[3][0]).toMatch(/\/1784\/media_publish$/);
    expect(posts[3][1].get("creation_id")).toBe("C3");
    for (const [u, i] of f.mock.calls) {
      expect(String(u)).not.toContain("IGAAtoken");
      expect((i!.headers as Record<string, string>).authorization).toBe("Bearer IGAAtoken");
    }
  });

  it("1장은 캐러셀 없이 바로, 처리 중이면 대기 후 게시", async () => {
    let polls = 0;
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "GET") return json(200, { status_code: ++polls < 3 ? "IN_PROGRESS" : "FINISHED" });
      return json(200, { id: String(url).endsWith("media_publish") ? "M1" : "C1" });
    });
    const sleep = vi.fn(async () => {});
    expect((await publishToInstagram({ igUserId: "1", accessToken: "EAA", imageUrls: ["u"], caption: "c" }, f as unknown as typeof fetch, sleep)).mediaId).toBe("M1");
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("토큰 만료(code 190) → 안내 메시지, 이미지 없으면 400", async () => {
    const f = vi.fn(async () => json(400, { error: { message: "Session has expired", code: 190 } }));
    const e = await publishToInstagram({ igUserId: "1", accessToken: "IG", imageUrls: ["u"], caption: "" }, f as unknown as typeof fetch).catch((x) => x);
    expect(e).toBeInstanceOf(InstagramError);
    expect(e.status).toBe(401);
    expect(e.message).toContain("토큰");
    await expect(publishToInstagram({ igUserId: "1", accessToken: "IG", imageUrls: [], caption: "" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("자동 게시 키", () => {
  it("원마다 다르고, 같은 비밀이면 항상 같음", () => {
    const a = cronKeyFor("hanul", "s".repeat(32));
    expect(a).toBe(cronKeyFor("hanul", "s".repeat(32)));
    expect(a).not.toBe(cronKeyFor("sky", "s".repeat(32)));
    expect(a).not.toBe(cronKeyFor("hanul", "t".repeat(32)));
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

const TENANT = { slug: "hanul", tenant_supabase_url: "https://t.supabase.co", tenant_supabase_anon_key: "ANON" };
const SECRET = "x".repeat(32);

describe("원 DB 연동 (REST)", () => {
  it("크론: 키로 RPC 호출 → 공개 URL·캡션으로 게시 → 결과 기록", async () => {
    const f = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("rpc/km_social_claim_due")) {
        return json(200, { ig_user_id: "1784", ig_access_token: "IGT", posts: [
          { id: "p1", title: "a", caption: "본문", image_paths: ["p1/1.jpg", "p1/2.jpg"], hashtags: ["육아"] },
          { id: "p2", title: "b", caption: "x", image_paths: [], hashtags: [] },
        ] });
      }
      return json(200, true);
    });
    const publish = vi.fn(async (i: { imageUrls: string[]; caption: string }) => {
      if (!i.imageUrls.length) throw new InstagramError("게시할 이미지가 없습니다.", 400);
      return { mediaId: "M1" };
    });
    const r = await runTenantAutoPublish(TENANT, SECRET, f as unknown as typeof fetch, publish as never);
    expect(r).toEqual({ slug: "hanul", posted: 1, failed: 1 });

    const claimBody = JSON.parse(String(f.mock.calls[0][1]!.body));
    expect(claimBody).toEqual({ p_key: cronKeyFor("hanul", SECRET) });
    expect((f.mock.calls[0][1]!.headers as Record<string, string>).authorization).toBe("Bearer ANON");
    expect(publish.mock.calls[0][0]).toMatchObject({
      igUserId: "1784", accessToken: "IGT", caption: "본문\n\n#육아",
      imageUrls: ["https://t.supabase.co/storage/v1/object/public/social-public/p1/1.jpg", "https://t.supabase.co/storage/v1/object/public/social-public/p1/2.jpg"],
    });
    const reports = f.mock.calls.slice(1).map(([, i]) => JSON.parse(String(i!.body)));
    expect(reports[0]).toMatchObject({ p_id: "p1", p_ok: true, p_media_id: "M1", p_error: null });
    expect(reports[1]).toMatchObject({ p_id: "p2", p_ok: false, p_media_id: null });
    expect(reports[1].p_error).toContain("이미지");
  });

  it("크론: 자동 게시 꺼짐(null) / 구버전 DB 는 건너뜀", async () => {
    expect(await runTenantAutoPublish(TENANT, SECRET, (async () => json(200, null)) as unknown as typeof fetch))
      .toEqual({ slug: "hanul", posted: 0, failed: 0, skipped: "not_enabled" });
    expect(await runTenantAutoPublish(TENANT, SECRET, (async () => json(404, { code: "PGRST202", message: "no fn" })) as unknown as typeof fetch))
      .toEqual({ slug: "hanul", posted: 0, failed: 0, skipped: "old_schema" });
  });

  it("지금 게시: 원장 JWT 로 설정 조회 → 승인 건 잡기 → 게시 → posted 기록", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push([init!.method!, u, init!.body ? JSON.parse(String(init!.body)) : null]);
      expect((init!.headers as Record<string, string>).authorization).toBe("Bearer USERJWT");
      if (u.includes("/rest/v1/social_settings")) return json(200, [{ ig_user_id: "1784", ig_access_token: "EAAT" }]);
      if (u.includes("approval_status=in.(approved,failed)")) {
        return json(200, [{ id: "p1", caption: "본문", image_paths: ["p1/1.jpg"], slides_json: { hashtags: ["태그"] } }]);
      }
      if (u.includes("rest/v1/content_queue")) return json(204, undefined);
      if (u.endsWith("/media_publish")) return json(200, { id: "M7" });
      if (init!.method === "GET") return json(200, { status_code: "FINISHED" });
      return json(200, { id: "C1" });
    });
    // 지금 게시는 실제 Graph 호출 경로를 쓰므로 인스타 요청도 같은 fetch 로 흉내냄 (헤더만 토큰 다름)
    const g = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).startsWith("https://graph.")) {
        calls.push([init!.method!, String(url), null]);
        if (String(url).endsWith("/media_publish")) return json(200, { id: "M7" });
        if (init!.method === "GET") return json(200, { status_code: "FINISHED" });
        return json(200, { id: "C1" });
      }
      return f(url, init);
    });
    const r = await publishNow(TENANT, "USERJWT", "p1", g as unknown as typeof fetch);
    expect(r.mediaId).toBe("M7");
    const last = calls.filter(([, u]) => u.includes("content_queue")).pop()!;
    expect(last[0]).toBe("PATCH");
    expect(last[2]).toMatchObject({ approval_status: "posted", ig_media_id: "M7" });
  });

  it("지금 게시: 설정을 못 읽으면(교사) 403, 잡을 글이 없으면 409", async () => {
    const teacher = vi.fn(async () => json(200, []));
    await expect(publishNow(TENANT, "JWT", "p1", teacher as unknown as typeof fetch)).rejects.toMatchObject({ status: 403 });
    const none = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("social_settings") ? json(200, [{ ig_user_id: "1", ig_access_token: "t" }]) : json(200, []));
    await expect(publishNow(TENANT, "JWT", "p1", none as unknown as typeof fetch)).rejects.toMatchObject({ status: 409 });
  });

  it("지금 게시 실패 시 failed + 오류 기록", async () => {
    const bodies: unknown[] = [];
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("social_settings")) return json(200, [{ ig_user_id: "1", ig_access_token: "IGT" }]);
      if (u.includes("approval_status=in.")) return json(200, [{ id: "p1", caption: "c", image_paths: ["a.jpg"], slides_json: null }]);
      if (u.includes("content_queue")) { bodies.push(JSON.parse(String(init!.body))); return json(204, undefined); }
      return json(400, { error: { message: "Invalid image", code: 9004 } });
    });
    await expect(publishNow(TENANT, "JWT", "p1", f as unknown as typeof fetch)).rejects.toBeInstanceOf(InstagramError);
    expect(bodies.pop()).toMatchObject({ approval_status: "failed", publish_error: "인스타그램 오류: Invalid image" });
  });

  it("자동 게시 켜기: 키 원문이 아닌 해시만 전송, 권한 없으면 403", async () => {
    const f = vi.fn(async (_u: string | URL | Request, _i?: RequestInit) => json(201, [{ id: 1 }]));
    await setAutoPublish(TENANT, "JWT", true, SECRET, f as unknown as typeof fetch);
    const [url, init] = f.mock.calls[0];
    expect(String(url)).toBe("https://t.supabase.co/rest/v1/social_settings?on_conflict=id");
    const body = JSON.parse(String(init!.body));
    expect(body.cron_key_hash).toBe(sha256Hex(cronKeyFor("hanul", SECRET)));
    expect(JSON.stringify(body)).not.toContain(cronKeyFor("hanul", SECRET));
    expect((init!.headers as Record<string, string>).prefer).toContain("merge-duplicates");
    await expect(setAutoPublish(TENANT, "JWT", true, SECRET, (async () => json(201, [])) as unknown as typeof fetch))
      .rejects.toMatchObject({ status: 403 });
  });
});
