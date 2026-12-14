"use client";
// 모듈 D·E: 부모교육 카드뉴스 & 인스타 승인/예약 게시
// 글·이미지·인스타 토큰은 모두 이 원의 Supabase 에만 저장됩니다 (content_queue / social_settings / social-public 버킷).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AuthGate from "@/components/AuthGate";
import { useTenant } from "@/components/TenantProvider";
import { Card, CardPreview, captureCards, deckLength, type Brand } from "@/components/social/CardDeck";
import {
  AUDIENCES, LIMITS, composeCaption, fromStored, normalizeCardNews, normalizeHashtags, toStored,
  type Audience, type CardNews,
} from "@/lib/social/cardNews";
import { DEFAULT_POST_HOUR, defaultPostDate, formatKst, isoToKst, kstToIso } from "@/lib/social/schedule";
import { getTheme } from "@/lib/themes";
import { downloadBlob } from "@/lib/hwpx/client";

const BUCKET = "social-public";

type Status = "pending" | "approved" | "rejected" | "publishing" | "posted" | "failed";
interface QueueRow {
  id: string;
  content_type: "card_news" | "reels_post" | null;
  title: string;
  slides_json: unknown;
  caption: string | null;
  scheduled_at: string | null;
  approval_status: Status;
  image_paths: string[] | null;
  created_by: string | null;
  approved_by: string | null;
  posted_at: string | null;
  publish_error: string | null;
  created_at: string;
}

const STATUS_LABEL: Record<Status, string> = {
  pending: "승인 대기", approved: "예약됨", rejected: "반려", publishing: "게시 중", posted: "게시 완료", failed: "게시 실패",
};
const STATUS_BADGE: Record<Status, string> = {
  pending: "trial", approved: "active", rejected: "suspended", publishing: "trial", posted: "active", failed: "suspended",
};

type Msg = { kind: "ok" | "error" | "info"; text: string } | null;

const EMPTY: CardNews = { title: "", subtitle: "", slides: [{ heading: "", body: "" }], caption: "", hashtags: [] };

function friendly(e: unknown): string {
  const m = (e as { message?: string })?.message ?? String(e);
  if (/only directors can change approved/.test(m)) return "승인된 글은 원장·원감만 수정·삭제할 수 있습니다.";
  if (/only directors/.test(m)) return "승인·반려는 원장·원감만 할 수 있습니다.";
  if (/row-level security/.test(m)) return "권한이 없습니다 (원장·원감 전용).";
  return m;
}

export default function SocialPage() {
  return (
    <AuthGate>
      <Social />
    </AuthGate>
  );
}

function Social() {
  const t = useTenant();
  const isDirector = t.member?.role === "director" || t.member?.role === "vice_director";
  const [tab, setTab] = useState<"edit" | "queue" | "settings">("queue");
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [msg, setMsg] = useState<Msg>(null);
  const [schemaOld, setSchemaOld] = useState(false);
  const [editing, setEditing] = useState<{ id: string | null; card: CardNews; date: string; hour: number }>(
    { id: null, card: EMPTY, date: defaultPostDate(), hour: DEFAULT_POST_HOUR });

  const brand: Brand = useMemo(() => ({
    theme: getTheme(t.profile?.theme_config?.themeId),
    daycareName: t.profile?.name ?? t.info.daycareName,
    logoUrl: t.logoUrl,
  }), [t.profile, t.info.daycareName, t.logoUrl]);

  const load = useCallback(async () => {
    const r = await t.client.from("content_queue").select("*").order("created_at", { ascending: false }).limit(100);
    if (r.error) {
      if (["42703", "PGRST204"].includes(r.error.code ?? "") || /image_paths/.test(r.error.message)) setSchemaOld(true);
      else setMsg({ kind: "error", text: r.error.message });
      return;
    }
    const data = r.data as QueueRow[];
    if (data.length && !("image_paths" in data[0])) { setSchemaOld(true); return; }
    setRows(data);
  }, [t.client]);
  useEffect(() => { void load(); }, [load]);

  // ── 화면 밖 원본 크기 렌더러 (PNG/JPEG 변환용) ──
  const [renderCard, setRenderCard] = useState<CardNews | null>(null);
  const renderRefs = useRef<(HTMLDivElement | null)[]>([]);
  const renderWaiter = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (renderCard && renderWaiter.current) {
      const done = renderWaiter.current;
      renderWaiter.current = null;
      requestAnimationFrame(() => requestAnimationFrame(done));
    }
  }, [renderCard]);
  const renderImages = useCallback(async (card: CardNews, format: "png" | "jpeg") => {
    await new Promise<void>((resolve) => { renderWaiter.current = resolve; setRenderCard({ ...card }); });
    try {
      await document.fonts?.ready;
      const nodes = renderRefs.current.slice(0, deckLength(card)).filter((n): n is HTMLDivElement => !!n);
      return await captureCards(nodes, format);
    } finally {
      setRenderCard(null);
    }
  }, []);

  async function downloadZip(card: CardNews) {
    const blobs = await renderImages(card, "png");
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    blobs.forEach((b, i) => zip.file(`${String(i + 1).padStart(2, "0")}.png`, b));
    zip.file("caption.txt", composeCaption(card.caption, card.hashtags));
    const name = (card.title || "카드뉴스").replace(/[\\/:*?"<>|]/g, "").slice(0, 40);
    downloadBlob(await zip.generateAsync({ type: "blob" }), `${name}.zip`);
  }

  /** 원장 승인: 카드 JPEG 생성 → 공개 버킷 업로드 → approved */
  async function approve(row: QueueRow) {
    const card = fromStored(row);
    if (!card.title || card.slides.length === 0) throw new Error("제목과 카드 내용이 있어야 승인할 수 있습니다.");
    if (!row.scheduled_at) throw new Error("게시 예약일을 먼저 정하세요.");
    const blobs = await renderImages(card, "jpeg");
    const stamp = Date.now();
    const paths: string[] = [];
    for (let i = 0; i < blobs.length; i++) {
      const p = `${row.id}/${stamp}-${String(i + 1).padStart(2, "0")}.jpg`;
      const up = await t.client.storage.from(BUCKET).upload(p, blobs[i], { contentType: "image/jpeg", upsert: true });
      if (up.error) throw new Error(`이미지 업로드 실패: ${up.error.message}`);
      paths.push(p);
    }
    const u = await t.client.from("content_queue").update({
      approval_status: "approved", image_paths: paths, approved_by: t.member?.name ?? null,
      approved_at: new Date().toISOString(), publish_error: null,
    }).eq("id", row.id);
    if (u.error) throw u.error;
    const old = (row.image_paths ?? []).filter((p) => !paths.includes(p));
    if (old.length) await t.client.storage.from(BUCKET).remove(old);
  }

  async function act(label: string, fn: () => Promise<unknown>) {
    setMsg({ kind: "info", text: `${label} 중…` });
    try {
      await fn();
      setMsg({ kind: "ok", text: `${label} 완료` });
    } catch (e) {
      setMsg({ kind: "error", text: friendly(e) });
    }
    await load();
  }

  async function callInstagram(body: Record<string, unknown>) {
    const token = t.session?.access_token;
    const res = await fetch("/api/social/instagram", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token ?? ""}` },
      body: JSON.stringify({ slug: t.info.slug, ...body }),
    });
    const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!j.ok) throw new Error(j.error);
    return j;
  }

  function openRow(row: QueueRow) {
    const k = row.scheduled_at ? isoToKst(row.scheduled_at) : { date: defaultPostDate(), hour: DEFAULT_POST_HOUR };
    setEditing({ id: row.id, card: fromStored(row), date: k.date, hour: k.hour });
    setTab("edit");
  }

  if (schemaOld) {
    return (
      <div className="card">
        <h2>원 데이터베이스 업데이트가 필요합니다</h2>
        <p>카드뉴스·인스타 기능(Phase 3)을 쓰려면 이 원의 Supabase 에서 최신 <code>tenant_init.sql</code> 을 한 번 더 실행해야 합니다 (기존 데이터는 그대로 유지). 관리자에게 문의하세요.</p>
      </div>
    );
  }

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <h1 style={{ margin: 0 }}>부모교육 카드뉴스 · 인스타</h1>
        <div className="spacer" />
        <div className="steps" style={{ margin: 0 }}>
          <button className={tab === "edit" ? "on" : ""} onClick={() => setTab("edit")}>{editing.id ? "편집" : "새로 만들기"}</button>
          <button className={tab === "queue" ? "on" : ""} onClick={() => setTab("queue")}>승인·예약 ({rows.filter((r) => r.approval_status === "pending").length})</button>
          {isDirector && <button className={tab === "settings" ? "on" : ""} onClick={() => setTab("settings")}>인스타 설정</button>}
        </div>
      </div>
      {msg && <div className={`alert ${msg.kind}`} role="status">{msg.text}</div>}

      {tab === "edit" && (
        <Editor
          key={editing.id ?? "new"}
          initial={editing}
          brand={brand}
          isDirector={isDirector}
          onDownload={(c) => act("PNG 묶음 만들기", () => downloadZip(c))}
          onNew={() => setEditing({ id: null, card: EMPTY, date: defaultPostDate(), hour: DEFAULT_POST_HOUR })}
          onSaved={async (row, alsoApprove) => {
            if (alsoApprove) await act("승인·예약", () => approve(row));
            else { setMsg({ kind: "ok", text: isDirector ? "저장했습니다. 승인·예약 탭에서 승인하면 예약됩니다." : "저장했습니다. 원장님 승인을 기다립니다." }); await load(); }
            setTab("queue");
          }}
          setMsg={setMsg}
        />
      )}

      {tab === "queue" && (
        <QueueList
          rows={rows}
          brand={brand}
          isDirector={isDirector}
          onOpen={openRow}
          onApprove={(r) => act("승인·예약", () => approve(r))}
          onReject={(r) => act("반려", async () => {
            const u = await t.client.from("content_queue").update({ approval_status: "rejected" }).eq("id", r.id);
            if (u.error) throw u.error;
          })}
          onReset={(r) => act("대기로 되돌리기", async () => {
            const u = await t.client.from("content_queue").update({ approval_status: "pending", publish_error: null }).eq("id", r.id);
            if (u.error) throw u.error;
          })}
          onPublish={(r) => {
            if (!confirm(`'${r.title}' 을(를) 지금 인스타에 게시할까요?`)) return;
            void act("인스타 게시", () => callInstagram({ action: "publish", id: r.id }));
          }}
          onDelete={(r) => {
            if (!confirm(`'${r.title}' 을(를) 삭제할까요?`)) return;
            void act("삭제", async () => {
              const d = await t.client.from("content_queue").delete().eq("id", r.id);
              if (d.error) throw d.error;
              if (r.image_paths?.length && isDirector) await t.client.storage.from(BUCKET).remove(r.image_paths);
            });
          }}
          onDownload={(r) => act("PNG 묶음 만들기", () => downloadZip(fromStored(r)))}
        />
      )}

      {tab === "settings" && isDirector && <Settings callInstagram={callInstagram} />}

      {/* 화면 밖 원본 크기 렌더러 */}
      {renderCard && (
        <div aria-hidden style={{ position: "fixed", left: -20000, top: 0, pointerEvents: "none" }}>
          {Array.from({ length: deckLength(renderCard) }, (_, i) => (
            <Card key={i} ref={(el) => { renderRefs.current[i] = el; }} card={renderCard} index={i} brand={brand} />
          ))}
        </div>
      )}
    </>
  );
}

// ───────── 편집기 ─────────
function Editor({ initial, brand, isDirector, onSaved, onNew, onDownload, setMsg }: {
  initial: { id: string | null; card: CardNews; date: string; hour: number };
  brand: Brand;
  isDirector: boolean;
  onSaved: (row: QueueRow, alsoApprove: boolean) => Promise<void>;
  onNew: () => void;
  onDownload: (c: CardNews) => void;
  setMsg: (m: Msg) => void;
}) {
  const t = useTenant();
  const [card, setCard] = useState<CardNews>(initial.card);
  const [date, setDate] = useState(initial.date);
  const [hour, setHour] = useState(initial.hour);
  const [tagText, setTagText] = useState(initial.card.hashtags.map((h) => `#${h}`).join(" "));
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState({ topic: "", audience: "all" as Audience, slideCount: 5, notes: "" });

  const set = (patch: Partial<CardNews>) => setCard((c) => ({ ...c, ...patch }));
  const setSlide = (i: number, patch: Partial<CardNews["slides"][number]>) =>
    setCard((c) => ({ ...c, slides: c.slides.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const move = (i: number, d: -1 | 1) => setCard((c) => {
    const s = [...c.slides]; const j = i + d;
    if (j < 0 || j >= s.length) return c;
    [s[i], s[j]] = [s[j], s[i]];
    return { ...c, slides: s };
  });
  const finalCard = (): CardNews => normalizeCardNews({ ...card, hashtags: normalizeHashtags(tagText) });

  async function generate() {
    setBusy(true); setMsg({ kind: "info", text: "AI 가 카드뉴스 초안을 쓰는 중…" });
    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "content-type": "application/json", ...(t.session ? { authorization: `Bearer ${t.session.access_token}` } : {}) },
        body: JSON.stringify({ slug: t.info.slug, task: "card_news", apiKey: t.profile?.gemini_api_key ?? undefined, input: ai }),
      });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error);
      setCard(j.cardNews as CardNews);
      setTagText((j.cardNews as CardNews).hashtags.map((h) => `#${h}`).join(" "));
      setMsg({ kind: "ok", text: "초안을 만들었습니다. 내용을 꼭 검토·수정한 뒤 저장하세요." });
    } catch (e) { setMsg({ kind: "error", text: (e as Error).message }); }
    setBusy(false);
  }

  async function save(alsoApprove: boolean) {
    const c = finalCard();
    if (!c.title) return setMsg({ kind: "error", text: "표지 제목을 입력하세요." });
    if (c.slides.length === 0) return setMsg({ kind: "error", text: "본문 카드를 1장 이상 입력하세요." });
    setBusy(true);
    try {
      const fields = {
        content_type: "card_news" as const,
        title: c.title,
        slides_json: toStored(c),
        caption: c.caption,
        scheduled_at: kstToIso(date, hour),
        approval_status: "pending" as const,
      };
      const r = initial.id
        ? await t.client.from("content_queue").update(fields).eq("id", initial.id).select("*").single()
        : await t.client.from("content_queue").insert({ ...fields, created_by: t.member?.name ?? null }).select("*").single();
      if (r.error) throw r.error;
      await onSaved(r.data as QueueRow, alsoApprove);
    } catch (e) { setMsg({ kind: "error", text: friendly(e) }); }
    setBusy(false);
  }

  const preview = finalCard();
  const previewDeck = preview.slides.length ? preview : { ...preview, slides: card.slides };
  const captionLen = composeCaption(card.caption, normalizeHashtags(tagText)).length;

  return (
    <div className="grid" style={{ gridTemplateColumns: "minmax(320px, 1fr) minmax(320px, 1fr)", alignItems: "start" }}>
      <div>
        {!initial.id && (
          <section className="card soft">
            <h3>AI 초안 만들기</h3>
            <div className="field"><label>주제</label>
              <input type="text" value={ai.topic} maxLength={200} onChange={(e) => setAi({ ...ai, topic: e.target.value })} placeholder="예) 겨울철 감기 예방 생활습관, 형제 갈등 중재법, 첫 등원 적응" /></div>
            <div className="row">
              <div className="field" style={{ flex: 1 }}><label>대상</label>
                <select value={ai.audience} onChange={(e) => setAi({ ...ai, audience: e.target.value as Audience })}>
                  {(Object.keys(AUDIENCES) as Audience[]).map((a) => <option key={a} value={a}>{AUDIENCES[a]}</option>)}
                </select></div>
              <div className="field" style={{ width: 130 }}><label>본문 카드 수</label>
                <select value={ai.slideCount} onChange={(e) => setAi({ ...ai, slideCount: Number(e.target.value) })}>
                  {[3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{n}장</option>)}
                </select></div>
            </div>
            <div className="field"><label>꼭 넣을 내용 (선택)</label>
              <input type="text" value={ai.notes} maxLength={500} onChange={(e) => setAi({ ...ai, notes: e.target.value })} placeholder="예) 우리 원 손씻기 노래, 12월 부모 상담 주간 안내" /></div>
            <button className="btn" disabled={busy || !ai.topic.trim()} onClick={generate}>{busy ? "생성 중…" : "AI 초안 생성"}</button>
            <p className="small muted" style={{ marginTop: 8, marginBottom: 0 }}>원장님 무료 Gemini 키로 생성합니다. AI 초안은 사실과 다를 수 있으니 반드시 검토하세요.</p>
          </section>
        )}

        <section className="card">
          <div className="row" style={{ marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>{initial.id ? "카드뉴스 편집" : "카드 내용"}</h3>
            <div className="spacer" />
            {initial.id && <button className="btn ghost sm" onClick={onNew}>새로 만들기</button>}
          </div>
          <div className="field"><label>표지 제목 ({card.title.length}/{LIMITS.title})</label>
            <input type="text" value={card.title} maxLength={LIMITS.title} onChange={(e) => set({ title: e.target.value })} /></div>
          <div className="field"><label>표지 부제 ({card.subtitle.length}/{LIMITS.subtitle})</label>
            <input type="text" value={card.subtitle} maxLength={LIMITS.subtitle} onChange={(e) => set({ subtitle: e.target.value })} /></div>

          {card.slides.map((s, i) => (
            <div key={i} className="card" style={{ padding: 12, marginBottom: 10 }}>
              <div className="row" style={{ marginBottom: 6 }}>
                <b>카드 {i + 2}</b>
                <div className="spacer" />
                <button className="btn ghost sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label="위로">↑</button>
                <button className="btn ghost sm" disabled={i === card.slides.length - 1} onClick={() => move(i, 1)} aria-label="아래로">↓</button>
                <button className="btn ghost sm" disabled={card.slides.length <= 1} onClick={() => set({ slides: card.slides.filter((_, j) => j !== i) })}>삭제</button>
              </div>
              <input type="text" value={s.heading} maxLength={LIMITS.heading} placeholder={`소제목 (${LIMITS.heading}자 이내)`} onChange={(e) => setSlide(i, { heading: e.target.value })} />
              <textarea value={s.body} maxLength={LIMITS.body} placeholder={`본문 (${LIMITS.body}자 이내)`} style={{ marginTop: 6, minHeight: 80 }} onChange={(e) => setSlide(i, { body: e.target.value })} />
              <div className="small muted" style={{ textAlign: "right" }}>{s.body.length}/{LIMITS.body}</div>
            </div>
          ))}
          <button className="btn ghost sm" disabled={card.slides.length >= LIMITS.maxSlides} onClick={() => set({ slides: [...card.slides, { heading: "", body: "" }] })}>
            + 카드 추가 (최대 {LIMITS.maxSlides}장)
          </button>

          <div className="field" style={{ marginTop: 14 }}><label>인스타 본문</label>
            <textarea value={card.caption} maxLength={LIMITS.caption} onChange={(e) => set({ caption: e.target.value })} /></div>
          <div className="field"><label>해시태그 (공백으로 구분, 최대 {LIMITS.hashtags}개)</label>
            <input type="text" value={tagText} onChange={(e) => setTagText(e.target.value)} placeholder="#부모교육 #어린이집 #육아팁" />
            <div className="small muted">게시될 캡션 {captionLen}/2200자</div></div>

          <div className="row">
            <div className="field" style={{ flex: 1 }}><label>게시 예약일</label>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
            <div className="field" style={{ width: 140 }}><label>시각</label>
              <select value={hour} onChange={(e) => setHour(Number(e.target.value))}>
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{h}시{h === DEFAULT_POST_HOUR ? " (기본)" : ""}</option>)}
              </select></div>
          </div>
          <p className="small muted">자동 게시는 매일 밤 9시에 한 번 실행되어, 그때까지 예약 시각이 지난 승인 글을 올립니다. 다른 시각은 승인·예약 탭의 <b>지금 게시</b>로 올리세요.</p>

          <div className="row">
            <button className="btn" disabled={busy} onClick={() => save(false)}>{isDirector ? "저장" : "저장하고 승인 요청"}</button>
            {isDirector && <button className="btn" disabled={busy} onClick={() => save(true)}>저장하고 승인·예약</button>}
            <button className="btn ghost" disabled={busy || !preview.title} onClick={() => onDownload(preview)}>PNG 모두 받기</button>
          </div>
        </section>
      </div>

      <section className="card" style={{ position: "sticky", top: 12 }}>
        <h3>미리보기 ({deckLength(previewDeck)}장 · 1080×1080)</h3>
        <div className="row" style={{ alignItems: "flex-start" }}>
          {Array.from({ length: deckLength(previewDeck) }, (_, i) => (
            <CardPreview key={i} card={previewDeck} index={i} brand={brand} size={220} />
          ))}
        </div>
        <p className="small muted" style={{ marginTop: 10, marginBottom: 0 }}>
          로고·테마 색은 초기 세팅(2단계)에서 바꿀 수 있습니다. 카드에 아동 사진·실명 등 개인정보를 넣지 마세요 — 승인된 이미지는 인스타 게시를 위해 공개 주소로 올라갑니다.
        </p>
      </section>
    </div>
  );
}

// ───────── 승인·예약 목록 ─────────
function QueueList({ rows, brand, isDirector, onOpen, onApprove, onReject, onReset, onPublish, onDelete, onDownload }: {
  rows: QueueRow[]; brand: Brand; isDirector: boolean;
  onOpen: (r: QueueRow) => void; onApprove: (r: QueueRow) => void; onReject: (r: QueueRow) => void;
  onReset: (r: QueueRow) => void; onPublish: (r: QueueRow) => void; onDelete: (r: QueueRow) => void; onDownload: (r: QueueRow) => void;
}) {
  const [filter, setFilter] = useState<"todo" | "all">("todo");
  const list = filter === "all" ? rows : rows.filter((r) => r.approval_status !== "posted");
  return (
    <section className="card">
      <div className="row" style={{ marginBottom: 10 }}>
        <b>{list.length}건</b>
        <div className="spacer" />
        <select value={filter} onChange={(e) => setFilter(e.target.value as "todo" | "all")} style={{ maxWidth: 180 }}>
          <option value="todo">게시 전 글</option>
          <option value="all">전체 (게시 완료 포함)</option>
        </select>
      </div>
      {list.length === 0 && <p className="muted">아직 카드뉴스가 없습니다. <b>새로 만들기</b>에서 AI 초안을 만들어 보세요.</p>}
      {list.map((r) => {
        const card = fromStored(r);
        const s = r.approval_status;
        const editable = isDirector || s === "pending" || s === "rejected";
        return (
          <div key={r.id} className="row" style={{ borderTop: "1px solid var(--line)", padding: "12px 0", alignItems: "flex-start" }}>
            <CardPreview card={card} index={0} brand={brand} size={96} />
            <div style={{ flex: 1, minWidth: 200 }}>
              <div className="row" style={{ gap: 6 }}>
                <span className={`badge ${STATUS_BADGE[s]}`}>{STATUS_LABEL[s]}</span>
                <b>{r.title}</b>
              </div>
              <div className="small muted">
                {deckLength(card)}장 · 예약 {formatKst(r.scheduled_at)} · 작성 {r.created_by ?? "-"}
                {r.approved_by && s !== "pending" ? ` · 승인 ${r.approved_by}` : ""}
                {r.posted_at ? ` · 게시 ${formatKst(r.posted_at)}` : ""}
              </div>
              {r.publish_error && s === "failed" && <div className="small" style={{ color: "var(--danger)" }}>{r.publish_error}</div>}
            </div>
            <div className="row" style={{ gap: 6 }}>
              {editable && s !== "posted" && s !== "publishing" && <button className="btn ghost sm" onClick={() => onOpen(r)}>편집</button>}
              <button className="btn ghost sm" onClick={() => onDownload(r)}>PNG</button>
              {isDirector && (s === "pending" || s === "rejected" || s === "failed") && <button className="btn sm" onClick={() => onApprove(r)}>승인·예약</button>}
              {isDirector && s === "pending" && <button className="btn ghost sm" onClick={() => onReject(r)}>반려</button>}
              {isDirector && (s === "approved" || s === "failed") && <button className="btn sm" onClick={() => onPublish(r)}>지금 게시</button>}
              {isDirector && (s === "approved" || s === "publishing") && <button className="btn ghost sm" onClick={() => onReset(r)}>승인 취소</button>}
              {editable && s !== "publishing" && <button className="btn ghost sm" onClick={() => onDelete(r)}>삭제</button>}
            </div>
          </div>
        );
      })}
    </section>
  );
}

// ───────── 인스타 설정 (원장·원감) ─────────
interface SettingsRow { ig_user_id: string | null; ig_access_token: string | null; token_expires_at: string | null; auto_publish: boolean | null }

function Settings({ callInstagram }: { callInstagram: (b: Record<string, unknown>) => Promise<Record<string, unknown>> }) {
  const t = useTenant();
  const [s, setS] = useState<SettingsRow | null>(null);
  const [igId, setIgId] = useState("");
  const [token, setToken] = useState("");
  const [expires, setExpires] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await t.client.from("social_settings").select("ig_user_id, ig_access_token, token_expires_at, auto_publish").eq("id", 1).maybeSingle();
    if (r.error) return setMsg({ kind: "error", text: friendly(r.error) });
    const row = (r.data as SettingsRow) ?? { ig_user_id: null, ig_access_token: null, token_expires_at: null, auto_publish: false };
    setS(row); setIgId(row.ig_user_id ?? ""); setExpires(row.token_expires_at ?? "");
  }, [t.client]);
  useEffect(() => { void load(); }, [load]);

  async function run(label: string, fn: () => Promise<string | void>) {
    setBusy(true); setMsg(null);
    try { const m = await fn(); setMsg({ kind: "ok", text: m || `${label} 완료` }); }
    catch (e) { setMsg({ kind: "error", text: friendly(e) }); }
    setBusy(false);
    await load();
  }

  const save = () => run("저장", async () => {
    const patch: Record<string, unknown> = { id: 1, ig_user_id: igId.trim() || null, token_expires_at: expires || null, updated_at: new Date().toISOString() };
    if (token.trim()) patch.ig_access_token = token.trim();
    const r = await t.client.from("social_settings").upsert(patch, { onConflict: "id" });
    if (r.error) throw r.error;
    setToken("");
  });

  const daysLeft = s?.token_expires_at ? Math.floor((Date.parse(s.token_expires_at) - Date.now()) / 86400000) : null;

  return (
    <div className="grid cols-2" style={{ alignItems: "start" }}>
      <section className="card">
        <h3>인스타그램 연결</h3>
        {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
        {daysLeft !== null && daysLeft <= 7 && (
          <div className="alert error">액세스 토큰이 {daysLeft < 0 ? "만료되었습니다" : `${daysLeft}일 후 만료됩니다`}. 새 장기 토큰을 등록하세요.</div>
        )}
        <div className="field"><label>인스타 계정 ID (숫자)</label>
          <input type="text" value={igId} onChange={(e) => setIgId(e.target.value.replace(/\s/g, ""))} placeholder="예) 17841400000000000" /></div>
        <div className="field"><label>장기 액세스 토큰 {s?.ig_access_token ? "(등록됨 — 바꿀 때만 입력)" : ""}</label>
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" placeholder={s?.ig_access_token ? "••••••••" : "IGAA… 또는 EAA…"} /></div>
        <div className="field"><label>토큰 만료일 (선택, 만료 7일 전부터 경고)</label>
          <input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></div>
        <div className="row">
          <button className="btn" disabled={busy} onClick={save}>저장</button>
          <button className="btn ghost" disabled={busy || !s?.ig_access_token} onClick={() => run("연결 확인", async () => {
            const j = await callInstagram({ action: "check" });
            return `연결 성공: @${String(j.username)}`;
          })}>연결 확인</button>
        </div>

        <hr style={{ border: 0, borderTop: "1px solid var(--line)", margin: "18px 0" }} />
        <h3>밤 9시 자동 게시</h3>
        <p className="small">켜 두면 매일 밤 9시에 <b>승인된 글 중 예약 시각이 지난 글</b>을 자동으로 올립니다. 끄면 <b>지금 게시</b> 버튼으로만 올라갑니다.</p>
        <div className="row">
          <span className={`badge ${s?.auto_publish ? "active" : ""}`}>{s?.auto_publish ? "켜짐" : "꺼짐"}</span>
          <button className="btn sm" disabled={busy || !s?.ig_access_token || !!s?.auto_publish} onClick={() => run("자동 게시 켜기", async () => { await callInstagram({ action: "auto", enable: true }); })}>켜기</button>
          <button className="btn ghost sm" disabled={busy || !s?.auto_publish} onClick={() => run("자동 게시 끄기", async () => { await callInstagram({ action: "auto", enable: false }); })}>끄기</button>
        </div>
      </section>

      <section className="card soft">
        <h3>처음 연결하는 방법</h3>
        <ol className="small" style={{ paddingLeft: 18, margin: 0 }}>
          <li>원 인스타 계정을 <b>프로페셔널(비즈니스 또는 크리에이터) 계정</b>으로 전환합니다.</li>
          <li><a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">Meta 개발자</a>에서 앱을 만들고 <b>Instagram API (Instagram 로그인)</b> 제품을 추가합니다.</li>
          <li>앱의 Instagram 설정에서 원 계정을 연결하고 권한 <code>instagram_business_basic</code>, <code>instagram_business_content_publish</code> 로 <b>액세스 토큰을 생성</b>합니다 (장기 토큰, 약 60일).</li>
          <li>표시된 <b>인스타 계정 ID</b>와 <b>토큰</b>을 왼쪽에 붙여넣고 <b>연결 확인</b> → <b>자동 게시 켜기</b>.</li>
          <li>토큰은 약 60일마다 새로 발급해 다시 등록해야 합니다.</li>
        </ol>
        <p className="small muted" style={{ marginTop: 10, marginBottom: 0 }}>
          토큰은 이 원의 데이터베이스에만 저장되며 원장·원감만 볼 수 있습니다. 서버는 게시할 때만 잠깐 사용하고 저장하지 않습니다.
        </p>
      </section>
    </div>
  );
}
