"use client";
// 모듈 B: 쿠팡 4대 장부 — 데이터는 이 원의 Supabase purchase_records 에만 저장됩니다.
import { koError } from "@/lib/koError";
import { useCallback, useEffect, useMemo, useState } from "react";
import AuthGate from "@/components/AuthGate";
import { useTenant } from "@/components/TenantProvider";
import { LEDGER_CATEGORIES, LEDGER_LABEL, MAIN_LEDGERS, type LedgerCategory } from "@/lib/ledger/categories";
import { ledgerToCsv, monthRange } from "@/lib/ledger/export";
import { downloadBlob, fillTemplate, inspectTemplate } from "@/lib/hwpx/client";
import { todayKst } from "@/lib/license";
import { LEDGER_DOC_TYPE, LedgerTemplateError, buildLedgerPages, type MainLedger } from "@/lib/ledger/ledgerHwpx";
import { TENANT_BUCKET } from "@/lib/supabase/tenantClient";

interface PurchaseRecord {
  id: string;
  order_id: string;
  order_date: string;
  item_name: string;
  quantity: number | null;
  amount: number;
  ledger_category: LedgerCategory | null;
  updated_by: string | null;
}

interface Draft {
  order_id: string;
  order_date: string;
  item_name: string;
  quantity: number;
  amount: number;
  ledger_category: LedgerCategory;
  classified_by?: "rule" | "ai" | "guess";
  checked: boolean;
}

type Msg = { kind: "ok" | "error" | "info"; text: string } | null;
const won = (n: number) => n.toLocaleString("ko-KR") + "원";

export default function CoupangPage() {
  return (
    <AuthGate>
      <Ledger />
    </AuthGate>
  );
}

function Ledger() {
  const t = useTenant();
  const [month, setMonth] = useState(todayKst().slice(0, 7));
  const [rows, setRows] = useState<PurchaseRecord[]>([]);
  const [tab, setTab] = useState<LedgerCategory | "all">("all");
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"none" | "paste" | "manual">("none");

  const load = useCallback(async () => {
    const { from, to } = monthRange(month);
    const r = await t.client.from("purchase_records").select("*").gte("order_date", from).lte("order_date", to)
      .order("order_date").order("order_id");
    if (r.error) setMsg({ kind: "error", text: koError(r.error) });
    else setRows(r.data as PurchaseRecord[]);
  }, [t.client, month]);
  useEffect(() => { void load(); }, [load]);

  const totals = useMemo(() => {
    const m = Object.fromEntries(LEDGER_CATEGORIES.map((c) => [c, { n: 0, sum: 0 }])) as Record<LedgerCategory, { n: number; sum: number }>;
    for (const r of rows) { const c = r.ledger_category ?? "other"; m[c].n++; m[c].sum += r.amount; }
    return m;
  }, [rows]);
  const visible = tab === "all" ? rows : rows.filter((r) => (r.ledger_category ?? "other") === tab);

  async function setCategory(id: string, c: LedgerCategory) {
    const r = await t.client.from("purchase_records").update({ ledger_category: c, updated_by: t.member?.name ?? null }).eq("id", id);
    if (r.error) return setMsg({ kind: "error", text: koError(r.error) });
    setRows((rs) => rs.map((x) => (x.id === id ? { ...x, ledger_category: c } : x)));
  }

  async function reclassifyOthers() {
    const targets = rows.filter((r) => (r.ledger_category ?? "other") === "other");
    if (!targets.length) return setMsg({ kind: "info", text: "기타로 분류된 품목이 없습니다." });
    setBusy(true);
    try {
      const res = await fetch("/api/ledger/classify", {
        method: "POST",
        headers: { "content-type": "application/json", ...(t.session ? { authorization: `Bearer ${t.session.access_token}` } : {}) },
        body: JSON.stringify({ slug: t.info.slug, names: targets.map((r) => r.item_name), apiKey: t.profile?.gemini_api_key ?? undefined }),
      });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error);
      let changed = 0;
      for (let i = 0; i < targets.length; i++) {
        const c = j.results[i]?.category as LedgerCategory;
        if (c && c !== "other") { await setCategory(targets[i].id, c); changed++; }
      }
      setMsg({ kind: j.warning ? "info" : "ok", text: `${targets.length}건 중 ${changed}건 재분류${j.warning ? ` · ${j.warning}` : ""}` });
    } catch (e) { setMsg({ kind: "error", text: koError(e) }); }
    setBusy(false);
  }

  async function exportXlsx(cat: LedgerCategory | "all") {
    const name = t.profile?.name ?? t.info.daycareName;
    const list = cat === "all" ? rows : rows.filter((r) => (r.ledger_category ?? "other") === cat);
    const { buildXlsx, ledgerWorkbook } = await import("@/lib/ledger/xlsx"); // 누를 때만 로드 (JSZip 포함)
    const data = await buildXlsx(ledgerWorkbook(list, `${name} ${month}`, cat === "all" ? undefined : cat));
    const label = cat === "all" ? "전체" : LEDGER_LABEL[cat];
    downloadBlob(new Blob([data as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${name}_${month}_${label}장부.xlsx`);
  }

  /** 원 HWPX 장부 양식(온보딩 5단계)으로 장부 생성 — 행이 넘치면 쪽을 나눠 zip */
  async function exportHwpx(cat: LedgerCategory | "all") {
    const targets = (cat === "all" ? MAIN_LEDGERS : [cat]).filter((c): c is MainLedger => c !== "other");
    if (!targets.length) return setMsg({ kind: "info", text: "기타 품목은 장부 양식이 없습니다. 장부를 선택하세요." });
    setBusy(true);
    setMsg({ kind: "info", text: "원 양식으로 장부를 만드는 중…" });
    try {
      const tpl = await t.client.from("doc_templates").select("doc_type,title,file_url,created_at")
        .in("doc_type", targets.map((c) => LEDGER_DOC_TYPE[c])).order("created_at", { ascending: false });
      if (tpl.error) throw tpl.error;
      const daycare = t.profile?.name ?? t.info.daycareName;
      let seal: Blob | null = null;
      if (t.profile?.seal_url) seal = (await t.client.storage.from(TENANT_BUCKET).download(t.profile.seal_url)).data ?? null;

      const files: Array<{ name: string; blob: Blob }> = [];
      const skipped: string[] = [];
      for (const c of targets) {
        const list = rows.filter((r) => (r.ledger_category ?? "other") === c);
        const row = (tpl.data as Array<{ doc_type: string; title: string; file_url: string }>).find((x) => x.doc_type === LEDGER_DOC_TYPE[c]);
        if (!row) { skipped.push(`${LEDGER_LABEL[c]}(양식 없음)`); continue; }
        if (!list.length && cat === "all") { skipped.push(`${LEDGER_LABEL[c]}(품목 없음)`); continue; }
        const dl = await t.client.storage.from(TENANT_BUCKET).download(row.file_url);
        if (dl.error || !dl.data) throw new Error(`${LEDGER_LABEL[c]} 양식을 불러오지 못했습니다.`);
        const ins = await inspectTemplate(t.info.slug, dl.data);
        const pages = buildLedgerPages(list, {
          daycareName: daycare, directorName: t.profile?.director_name ?? "", category: c, period: month, today: todayKst(),
        }, ins.placeholders);
        for (let i = 0; i < pages.length; i++) {
          const filename = `${daycare}_${month}_${LEDGER_LABEL[c]}장부${pages.length > 1 ? `_${i + 1}쪽` : ""}.hwpx`;
          const r = await fillTemplate({
            slug: t.info.slug, template: dl.data, values: pages[i], filename,
            // 그림이 하나뿐인 양식만 그 그림을 직인으로 교체 (로고 등 다른 그림 보호)
            seal: seal && ins.images.length === 1 ? { target: ins.images[0].path, image: seal } : null,
          });
          files.push({ name: filename, blob: r.blob });
        }
      }
      if (!files.length) {
        throw new Error(`만들 장부가 없습니다: ${skipped.join(", ")}. 초기 세팅 5단계에서 장부 양식을 등록하세요.`);
      }
      if (files.length === 1) downloadBlob(files[0].blob, files[0].name);
      else {
        const { default: JSZip } = await import("jszip");
        const zip = new JSZip();
        files.forEach((f) => zip.file(f.name, f.blob));
        downloadBlob(await zip.generateAsync({ type: "blob" }), `${daycare}_${month}_장부.zip`);
      }
      setMsg({ kind: "ok", text: `HWPX 장부 ${files.length}개 생성${skipped.length ? ` · 건너뜀: ${skipped.join(", ")}` : ""}` });
    } catch (e) {
      const m = e instanceof LedgerTemplateError ? e.message : koError(e);
      setMsg({ kind: "error", text: m });
    }
    setBusy(false);
  }

  function exportCsv(cat: LedgerCategory | "all") {
    const list = cat === "all" ? rows : rows.filter((r) => (r.ledger_category ?? "other") === cat);
    const label = cat === "all" ? "전체" : LEDGER_LABEL[cat];
    const name = `${t.profile?.name ?? t.info.daycareName}_${month}_${label}장부.csv`;
    downloadBlob(new Blob([ledgerToCsv(list, `${t.profile?.name ?? t.info.daycareName} ${month} ${label} 장부`)], { type: "text/csv;charset=utf-8" }), name);
  }

  return (
    <>
      <div className="row no-print" style={{ marginBottom: 12 }}>
        <h1 style={{ margin: 0 }}>쿠팡 4대 장부</h1>
        <div className="spacer" />
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} style={{ maxWidth: 170 }} />
        <button className="btn" onClick={() => setPanel(panel === "paste" ? "none" : "paste")}>주문 붙여넣기</button>
        <button className="btn ghost" onClick={() => setPanel(panel === "manual" ? "none" : "manual")}>직접 입력</button>
      </div>
      <h2 className="print-only">{t.profile?.name ?? t.info.daycareName} {month} {tab === "all" ? "구매" : LEDGER_LABEL[tab]} 장부</h2>
      {msg && <div className={`alert ${msg.kind} no-print`} role="status">{msg.text}</div>}

      {panel === "paste" && <PastePanel onSaved={(m) => { setMsg(m); void load(); }} />}
      {panel === "manual" && <ManualPanel onSaved={(m) => { setMsg(m); void load(); }} />}

      <div className="grid no-print" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", marginBottom: 14 }}>
        {LEDGER_CATEGORIES.map((c) => (
          <button key={c} className={`card tile-btn ${tab === c ? "on" : ""}`} style={{ marginBottom: 0 }} onClick={() => setTab(tab === c ? "all" : c)}>
            <div className="muted small">{LEDGER_LABEL[c]}{MAIN_LEDGERS.includes(c) ? " 장부" : ""} · {totals[c].n}건</div>
            <div style={{ fontSize: "1.25rem", fontWeight: 700 }}>{won(totals[c].sum)}</div>
          </button>
        ))}
      </div>

      <section className="card">
        <div className="row no-print" style={{ marginBottom: 10 }}>
          <b>{tab === "all" ? "전체" : LEDGER_LABEL[tab]} {visible.length}건 · {won(visible.reduce((s, r) => s + r.amount, 0))}</b>
          <div className="spacer" />
          <button className="btn ghost sm" disabled={busy} onClick={reclassifyOthers}>기타 품목 AI 재분류</button>
          <button className="btn ghost sm" onClick={() => void exportXlsx(tab)}>엑셀(.xlsx)</button>
          <button className="btn ghost sm" disabled={busy || tab === "other"} onClick={() => void exportHwpx(tab)}>{tab === "all" ? "4대 장부 HWPX" : "장부 HWPX"}</button>
          <button className="btn ghost sm" onClick={() => exportCsv(tab)}>CSV</button>
          <button className="btn ghost sm" onClick={() => window.print()}>인쇄</button>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead><tr><th>구입일</th><th>품명</th><th>수량</th><th style={{ textAlign: "right" }}>금액</th><th>장부</th><th className="no-print">주문번호</th><th className="no-print"></th></tr></thead>
            <tbody>
              {visible.length === 0 && <tr><td colSpan={7} className="muted">{month} 기록이 없습니다.</td></tr>}
              {visible.map((r) => (
                <tr key={r.id}>
                  <td className="small">{r.order_date}</td>
                  <td>{r.item_name}</td>
                  <td>{r.quantity ?? 1}</td>
                  <td style={{ textAlign: "right" }}>{won(r.amount)}</td>
                  <td>
                    <select className="no-print" value={r.ledger_category ?? "other"} onChange={(e) => setCategory(r.id, e.target.value as LedgerCategory)} style={{ minWidth: 90 }}>
                      {LEDGER_CATEGORIES.map((c) => <option key={c} value={c}>{LEDGER_LABEL[c]}</option>)}
                    </select>
                    <span className="print-only">{LEDGER_LABEL[r.ledger_category ?? "other"]}</span>
                  </td>
                  <td className="small muted mono no-print">{r.order_id}</td>
                  <td className="no-print">
                    <button className="btn ghost sm" onClick={async () => {
                      if (!confirm(`'${r.item_name}' 기록을 삭제할까요?`)) return;
                      const d = await t.client.from("purchase_records").delete().eq("id", r.id);
                      if (d.error) setMsg({ kind: "error", text: koError(d.error) }); else void load();
                    }}>삭제</button>
                  </td>
                </tr>
              ))}
            </tbody>
            {visible.length > 0 && (
              <tfoot><tr><th colSpan={2}>합계</th><th>{visible.reduce((s, r) => s + (r.quantity ?? 1), 0)}</th><th style={{ textAlign: "right" }}>{won(visible.reduce((s, r) => s + r.amount, 0))}</th><th colSpan={3}></th></tr></tfoot>
            )}
          </table>
        </div>
      </section>

      <section className="card soft no-print">
        <h3>크롬 확장으로 자동 가져오기</h3>
        <p className="small">
          쿠팡 주문목록 화면에서 확장 아이콘 → <b>현재 페이지 주문 가져오기</b>를 누르면 주문을 추출·분류해 이 원 DB 에 바로 저장합니다.
          처음 한 번 <b>라이선스 키</b>(관리자에게 받은 KM-… 코드)와 이 원의 로그인 계정을 입력하면 됩니다.
          확장 없이도 쿠팡 주문목록 화면 전체를 복사(Ctrl+A, Ctrl+C)해 위 <b>주문 붙여넣기</b>에 넣으면 같은 방식으로 가져올 수 있습니다.
        </p>
      </section>
    </>
  );
}

// ───────── 붙여넣기 가져오기 ─────────
function PastePanel({ onSaved }: { onSaved: (m: Msg) => void }) {
  const t = useTenant();
  const [text, setText] = useState("");
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function analyze() {
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/ledger/extract", {
        method: "POST",
        headers: { "content-type": "application/json", ...(t.session ? { authorization: `Bearer ${t.session.access_token}` } : {}) },
        body: JSON.stringify({ slug: t.info.slug, blocks: [{ text }], apiKey: t.profile?.gemini_api_key ?? undefined }),
      });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error);
      setDrafts((j.records as Omit<Draft, "checked">[]).map((r) => ({ ...r, checked: true })));
      setWarnings(j.warnings ?? []);
    } catch (e) { setErr(koError(e)); }
    setBusy(false);
  }

  return (
    <section className="card soft no-print">
      <h3>쿠팡 주문목록 붙여넣기</h3>
      <p className="small muted">쿠팡 › 마이쿠팡 › 주문목록 화면에서 Ctrl+A → Ctrl+C 후 아래에 붙여넣으세요. 텍스트는 분석 후 즉시 버려지고, 확인한 항목만 이 원 DB 에 저장됩니다.</p>
      {err && <div className="alert error">{err}</div>}
      {!drafts ? (
        <>
          <textarea value={text} onChange={(e) => setText(e.target.value)} style={{ minHeight: 160 }} placeholder={"2026. 12. 1 주문\n주문 상세보기\n배송완료\n서울우유 1급A 우유, 1000ml, 2개\n5,980 원 · 2 개"} />
          <button className="btn" style={{ marginTop: 8 }} disabled={busy || !text.trim()} onClick={analyze}>{busy ? "분석 중…" : "분석·분류"}</button>
        </>
      ) : (
        <DraftTable drafts={drafts} setDrafts={setDrafts} warnings={warnings} onCancel={() => setDrafts(null)} onSaved={onSaved} />
      )}
    </section>
  );
}

function DraftTable({ drafts, setDrafts, warnings, onCancel, onSaved }: {
  drafts: Draft[]; setDrafts: (d: Draft[]) => void; warnings: string[]; onCancel: () => void; onSaved: (m: Msg) => void;
}) {
  const t = useTenant();
  const [busy, setBusy] = useState(false);
  const picked = drafts.filter((d) => d.checked);
  const upd = (i: number, p: Partial<Draft>) => setDrafts(drafts.map((d, k) => (k === i ? { ...d, ...p } : d)));
  const SRC = { rule: "키워드", ai: "AI", guess: "추정" } as const;

  return (
    <>
      {warnings.map((w) => <div key={w} className="alert info small">{w}</div>)}
      <p className="small"><b>{drafts.length}개</b> 품목 인식 · 저장할 항목을 확인하세요.</p>
      <div style={{ overflowX: "auto", maxHeight: 420 }}>
        <table>
          <thead><tr><th></th><th>구입일</th><th>품명</th><th>수량</th><th>금액</th><th>장부</th><th>분류</th></tr></thead>
          <tbody>
            {drafts.map((d, i) => (
              <tr key={`${d.order_id}|${d.item_name}`}>
                <td><input type="checkbox" checked={d.checked} onChange={(e) => upd(i, { checked: e.target.checked })} /></td>
                <td className="small">{d.order_date}</td>
                <td className="small">{d.item_name}</td>
                <td>{d.quantity}</td>
                <td>{won(d.amount)}</td>
                <td>
                  <select value={d.ledger_category} onChange={(e) => upd(i, { ledger_category: e.target.value as LedgerCategory, classified_by: undefined })}>
                    {LEDGER_CATEGORIES.map((c) => <option key={c} value={c}>{LEDGER_LABEL[c]}</option>)}
                  </select>
                </td>
                <td className="small muted">{d.classified_by ? SRC[d.classified_by] : "수정"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn" disabled={busy || picked.length === 0} onClick={async () => {
          setBusy(true);
          const rows = picked.map((d) => ({
            order_id: d.order_id, order_date: d.order_date, item_name: d.item_name, quantity: d.quantity, amount: d.amount,
            ledger_category: d.ledger_category, updated_by: t.member?.name ?? null, receipt_data: { source: "coupang_paste" },
          }));
          const r = await t.client.from("purchase_records").upsert(rows, { onConflict: "order_id,item_name", ignoreDuplicates: true }).select("id");
          setBusy(false);
          if (r.error) return onSaved({ kind: "error", text: koError(r.error) });
          const inserted = r.data?.length ?? 0;
          onSaved({ kind: "ok", text: `${inserted}건 저장 · 이미 있던 ${rows.length - inserted}건은 건너뜀` });
          onCancel();
        }}>{picked.length}건 원 DB에 저장</button>
        <button className="btn ghost" onClick={onCancel}>다시 붙여넣기</button>
      </div>
    </>
  );
}

// ───────── 직접 입력 ─────────
function ManualPanel({ onSaved }: { onSaved: (m: Msg) => void }) {
  const t = useTenant();
  const [f, setF] = useState({ order_date: todayKst(), item_name: "", quantity: "1", amount: "", ledger_category: "meal" as LedgerCategory, order_id: "" });
  return (
    <form className="card soft no-print" onSubmit={async (e) => {
      e.preventDefault();
      const amount = parseInt(f.amount.replace(/[^0-9]/g, ""), 10);
      if (!f.item_name.trim() || !amount) return onSaved({ kind: "error", text: "품명과 금액을 입력하세요." });
      const r = await t.client.from("purchase_records").insert({
        order_id: f.order_id.trim() || `MANUAL-${f.order_date.replace(/-/g, "")}-${Date.now().toString(36).toUpperCase()}`,
        order_date: f.order_date, item_name: f.item_name.trim(), quantity: parseInt(f.quantity, 10) || 1, amount,
        ledger_category: f.ledger_category, updated_by: t.member?.name ?? null, receipt_data: { source: "manual" },
      });
      if (r.error) return onSaved({ kind: "error", text: koError(r.error) });
      onSaved({ kind: "ok", text: `'${f.item_name}' 추가됨` });
      setF({ ...f, item_name: "", amount: "", quantity: "1", order_id: "" });
    }}>
      <h3>직접 입력 (쿠팡 외 구매)</h3>
      <div className="grid" style={{ gridTemplateColumns: "140px 1fr 80px 130px 120px 160px" }}>
        <input type="date" value={f.order_date} onChange={(e) => setF({ ...f, order_date: e.target.value })} />
        <input type="text" placeholder="품명" value={f.item_name} onChange={(e) => setF({ ...f, item_name: e.target.value })} />
        <input type="text" placeholder="수량" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} />
        <input type="text" placeholder="금액(원)" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        <select value={f.ledger_category} onChange={(e) => setF({ ...f, ledger_category: e.target.value as LedgerCategory })}>
          {LEDGER_CATEGORIES.map((c) => <option key={c} value={c}>{LEDGER_LABEL[c]}</option>)}
        </select>
        <input type="text" placeholder="영수증/주문번호(선택)" value={f.order_id} onChange={(e) => setF({ ...f, order_id: e.target.value })} />
      </div>
      <button className="btn" style={{ marginTop: 10 }}>추가</button>
    </form>
  );
}
