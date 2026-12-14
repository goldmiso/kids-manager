"use client";
// 모듈 A: 6단계 원별 초기 세팅 위저드 — 모든 데이터는 이 원의 Supabase 에 직접 저장됩니다.
import { useEffect, useState } from "react";
import Link from "next/link";
import AuthGate from "@/components/AuthGate";
import { useTenant, type DaycareProfile, type StaffMember } from "@/components/TenantProvider";
import { TENANT_BUCKET } from "@/lib/supabase/tenantClient";
import { THEMES, getTheme, pickThemeForColor, rgbToHex, rgbToHsl } from "@/lib/themes";
import { looksLikeGeminiKey } from "@/lib/ai/router";
import { STAFF_CSV_EXAMPLE, parseStaffCsv, type StaffRow } from "@/lib/csv";
import { inspectTemplate } from "@/lib/hwpx/client";

const STEPS = ["기본정보", "로고·테마", "직인", "교사 등록", "HWPX 양식", "AI 설정"];

export default function OnboardingPage() {
  return (
    <AuthGate>
      <Wizard />
    </AuthGate>
  );
}

type Msg = { kind: "ok" | "error" | "info"; text: string } | null;

function Wizard() {
  const t = useTenant();
  const [step, setStep] = useState(0);
  const [msg, setMsg] = useState<Msg>(null);
  const canEdit = t.member?.role === "director" || t.member?.role === "vice_director";
  const p = t.profile;
  const done = [
    Boolean(p?.name),
    Boolean(p?.logo_url || p?.theme_config?.themeId),
    Boolean(p?.seal_url),
    false,
    false,
    Boolean(p?.gemini_api_key) || t.info.aiProvider !== "gemini_free",
  ];

  if (!canEdit) {
    return <div className="card">초기 세팅은 원장·원감만 할 수 있습니다.</div>;
  }

  const go = (n: number) => { setMsg(null); setStep(n); };
  const needProfile = step > 0 && !p;

  return (
    <>
      <h1>초기 세팅</h1>
      <div className="steps">
        {STEPS.map((s, i) => (
          <button key={s} className={i === step ? "on" : done[i] ? "done" : ""} onClick={() => go(i)}>
            {i + 1}. {s}{done[i] && i !== step ? " ✓" : ""}
          </button>
        ))}
      </div>
      {msg && <div className={`alert ${msg.kind}`} role="status">{msg.text}</div>}
      {needProfile ? (
        <div className="card">먼저 1단계 기본정보를 저장해 주세요. <button className="btn sm" onClick={() => go(0)}>1단계로</button></div>
      ) : (
        <>
          {step === 0 && <StepBasic setMsg={setMsg} next={() => go(1)} />}
          {step === 1 && <StepLogo setMsg={setMsg} next={() => go(2)} />}
          {step === 2 && <StepSeal setMsg={setMsg} next={() => go(3)} />}
          {step === 3 && <StepStaff setMsg={setMsg} next={() => go(4)} />}
          {step === 4 && <StepTemplates setMsg={setMsg} next={() => go(5)} />}
          {step === 5 && <StepAi setMsg={setMsg} />}
        </>
      )}
    </>
  );
}

type StepProps = { setMsg: (m: Msg) => void; next?: () => void };

/** daycare_profile 단일 행 upsert */
function useSaveProfile() {
  const { client, profile, refresh } = useTenant();
  return async (patch: Partial<DaycareProfile>) => {
    const row = { ...patch, updated_at: new Date().toISOString() };
    const r = profile
      ? await client.from("daycare_profile").update(row).eq("id", profile.id)
      : await client.from("daycare_profile").insert({ name: patch.name ?? "", ...row });
    if (r.error) throw new Error(r.error.message);
    await refresh();
  };
}

async function uploadAsset(client: ReturnType<typeof useTenant>["client"], path: string, file: File) {
  const r = await client.storage.from(TENANT_BUCKET).upload(path, file, { upsert: true, contentType: file.type || undefined });
  if (r.error) throw new Error(`파일 업로드 실패: ${r.error.message}`);
  return r.data.path;
}

function extOf(file: File) {
  return (file.name.split(".").pop() || "png").toLowerCase().replace(/[^a-z0-9]/g, "");
}

// ───────── 1. 기본정보 ─────────
function StepBasic({ setMsg, next }: StepProps) {
  const { profile, info } = useTenant();
  const save = useSaveProfile();
  const [f, setF] = useState({
    name: profile?.name ?? info.daycareName,
    license_number: profile?.license_number ?? "",
    business_number: profile?.business_number ?? "",
    director_name: profile?.director_name ?? "",
    address: profile?.address ?? "",
    phone: profile?.phone ?? "",
  });
  const [busy, setBusy] = useState(false);
  const field = (k: keyof typeof f, label: string, ph = "") => (
    <div className="field">
      <label htmlFor={k}>{label}</label>
      <input id={k} type="text" value={f[k]} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </div>
  );
  return (
    <form className="card" onSubmit={async (e) => {
      e.preventDefault();
      if (!f.name.trim()) return setMsg({ kind: "error", text: "원 이름을 입력하세요." });
      setBusy(true);
      try {
        await save(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim() || null])) as Partial<DaycareProfile>);
        setMsg({ kind: "ok", text: "기본정보를 저장했습니다." });
        next?.();
      } catch (err) { setMsg({ kind: "error", text: (err as Error).message }); }
      setBusy(false);
    }}>
      <h2>1. 기본정보</h2>
      <div className="grid cols-2">
        {field("name", "원 이름 *", "하늘어린이집")}
        {field("director_name", "원장 성함")}
        {field("license_number", "인가번호")}
        {field("business_number", "사업자(고유)번호", "000-00-00000")}
        {field("phone", "전화번호")}
        {field("address", "주소")}
      </div>
      <button className="btn" disabled={busy}>저장하고 다음</button>
    </form>
  );
}

// ───────── 2. 로고 · 9종 테마 ─────────
async function extractDominantColor(file: File): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = url;
    });
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, size, size);
    const { data } = ctx.getImageData(0, 0, size, size);
    const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a < 128) continue;
      const [h, s, l] = rgbToHsl([r, g, b]);
      if (s < 0.2 || l > 0.92 || l < 0.08) continue; // 흰 배경·검정 글자 제외
      const bin = bins[Math.floor(h / 30) % 12];
      const w = s;
      bin.w += w; bin.r += r * w; bin.g += g * w; bin.b += b * w;
    }
    const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
    if (best.w === 0) return null;
    return rgbToHex([best.r / best.w, best.g / best.w, best.b / best.w]);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function StepLogo({ setMsg, next }: StepProps) {
  const { client, profile, logoUrl } = useTenant();
  const save = useSaveProfile();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(logoUrl);
  const [color, setColor] = useState<string | null>(profile?.theme_config?.extractedColor ?? null);
  const [themeId, setThemeId] = useState(getTheme(profile?.theme_config?.themeId).id);
  const [busy, setBusy] = useState(false);

  return (
    <div className="card">
      <h2>2. 로고 · 테마</h2>
      <p className="small muted">로고를 올리면 주요 색을 추출해 9종 테마 중 가장 어울리는 테마를 추천합니다.</p>
      <div className="row" style={{ alignItems: "flex-start", marginBottom: 14 }}>
        <div className="field">
          <label htmlFor="logo">로고 이미지 (PNG/JPG/SVG)</label>
          <input id="logo" type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" onChange={async (e) => {
            const f = e.target.files?.[0] ?? null;
            setFile(f);
            if (!f) return;
            setPreview(URL.createObjectURL(f));
            const c = await extractDominantColor(f);
            setColor(c);
            if (c) setThemeId(pickThemeForColor(c).id);
          }} />
        </div>
        {preview && <img className="preview-img" src={preview} alt="로고 미리보기" />}
        {color && <div className="small">추출 색상 <span className="mono">{color}</span> <span style={{ display: "inline-block", width: 18, height: 18, borderRadius: 4, background: color, verticalAlign: "middle" }} /></div>}
      </div>
      <div className="swatches" style={{ marginBottom: 14 }}>
        {THEMES.map((th) => (
          <button key={th.id} type="button" className={`swatch ${th.id === themeId ? "on" : ""}`} onClick={() => setThemeId(th.id)}>
            <div className="chip" style={{ background: `linear-gradient(90deg, ${th.primary} 60%, ${th.accent} 60%)` }} />
            <div className="small">{th.name}</div>
          </button>
        ))}
      </div>
      <button className="btn" disabled={busy} onClick={async () => {
        setBusy(true);
        try {
          const patch: Partial<DaycareProfile> = { theme_config: { ...(profile?.theme_config ?? {}), themeId, extractedColor: color ?? undefined } };
          if (file) patch.logo_url = await uploadAsset(client, `branding/logo.${extOf(file)}`, file);
          await save(patch);
          setMsg({ kind: "ok", text: "로고와 테마를 저장했습니다." });
          next?.();
        } catch (err) { setMsg({ kind: "error", text: (err as Error).message }); }
        setBusy(false);
      }}>저장하고 다음</button>
    </div>
  );
}

// ───────── 3. 직인 ─────────
function StepSeal({ setMsg, next }: StepProps) {
  const { client, profile } = useTenant();
  const save = useSaveProfile();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!profile?.seal_url) return;
    client.storage.from(TENANT_BUCKET).createSignedUrl(profile.seal_url, 600).then((r) => setPreview(r.data?.signedUrl ?? null));
  }, [client, profile?.seal_url]);

  return (
    <div className="card">
      <h2>3. 직인</h2>
      <p className="small muted">배경이 투명한 PNG 를 권장합니다. HWPX 양식의 직인 자리 이미지를 이 이미지로 교체합니다. (비공개 저장소에 보관)</p>
      <div className="row" style={{ alignItems: "flex-start", marginBottom: 14 }}>
        <div className="field">
          <label htmlFor="seal">직인 이미지 (PNG/JPG, 2MB 이하)</label>
          <input id="seal" type="file" accept="image/png,image/jpeg" onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            if (f && f.size > 2 * 1024 * 1024) { setMsg({ kind: "error", text: "2MB 이하 이미지를 올려 주세요." }); return; }
            setFile(f);
            if (f) setPreview(URL.createObjectURL(f));
          }} />
        </div>
        {preview && <img className="preview-img" src={preview} alt="직인 미리보기" />}
      </div>
      <div className="row">
        <button className="btn" disabled={busy || !file} onClick={async () => {
          if (!file) return;
          setBusy(true);
          try {
            await save({ seal_url: await uploadAsset(client, `branding/seal.${extOf(file)}`, file) });
            setMsg({ kind: "ok", text: "직인을 저장했습니다." });
            next?.();
          } catch (err) { setMsg({ kind: "error", text: (err as Error).message }); }
          setBusy(false);
        }}>저장하고 다음</button>
        <button className="btn ghost" onClick={next}>건너뛰기</button>
      </div>
    </div>
  );
}

// ───────── 4. 교사 CSV ─────────
const ROLE_KO: Record<string, string> = { director: "원장", vice_director: "원감", teacher: "교사", cook: "조리사" };

function StepStaff({ setMsg, next }: StepProps) {
  const { client } = useTenant();
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [parsed, setParsed] = useState<{ rows: StaffRow[]; errors: string[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const r = await client.from("staff_members").select("*").order("created_at");
    if (!r.error) setStaff(r.data as StaffMember[]);
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="card">
      <h2>4. 교사 등록 (CSV)</h2>
      <p className="small muted">엑셀에서 <b>이름, 역할, 반, 이메일</b> 열로 만든 뒤 CSV(UTF-8)로 저장해 올리세요. 이메일을 넣으면 해당 교사가 같은 이메일로 가입할 때 자동으로 이 원에 연결됩니다.</p>
      <div className="row" style={{ marginBottom: 12 }}>
        <input type="file" accept=".csv,text/csv" onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) setParsed(parseStaffCsv(await f.text()));
        }} />
        <a className="btn ghost sm" download="교사등록_예시.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent("﻿" + STAFF_CSV_EXAMPLE)}`}>예시 CSV 받기</a>
      </div>
      {parsed && (
        <div className="card soft">
          {parsed.errors.map((er) => <div key={er} className="alert error small">{er}</div>)}
          <p className="small"><b>{parsed.rows.length}명</b> 등록 예정</p>
          <table><tbody>
            {parsed.rows.map((r, i) => <tr key={i}><td>{r.name}</td><td>{ROLE_KO[r.role]}</td><td>{r.assigned_class ?? "-"}</td><td className="small">{r.email ?? ""}</td></tr>)}
          </tbody></table>
          <button className="btn" style={{ marginTop: 10 }} disabled={busy || parsed.rows.length === 0} onClick={async () => {
            setBusy(true);
            const existing = new Set(staff.map((s) => `${s.name}|${s.email ?? ""}`));
            const rows = parsed.rows.filter((r) => !existing.has(`${r.name}|${r.email ?? ""}`));
            const res = rows.length ? await client.from("staff_members").insert(rows) : { error: null };
            setBusy(false);
            if (res.error) return setMsg({ kind: "error", text: res.error.message });
            setMsg({ kind: "ok", text: `${rows.length}명 등록 (중복 ${parsed.rows.length - rows.length}명 제외)` });
            setParsed(null);
            await load();
          }}>등록</button>
        </div>
      )}
      <h3 style={{ marginTop: 16 }}>현재 구성원 ({staff.length})</h3>
      <table>
        <thead><tr><th>이름</th><th>역할</th><th>반</th><th>이메일</th><th>계정</th></tr></thead>
        <tbody>
          {staff.map((s) => (
            <tr key={s.id}><td>{s.name}</td><td>{ROLE_KO[s.role ?? ""] ?? "-"}</td><td>{s.assigned_class ?? "-"}</td><td className="small">{s.email ?? ""}</td><td className="small">{s.user_id ? "연결됨" : "미가입"}</td></tr>
          ))}
        </tbody>
      </table>
      <button className="btn" style={{ marginTop: 12 }} onClick={next}>다음</button>
    </div>
  );
}

// ───────── 5. HWPX 양식 ─────────
const DOC_TYPES = [
  ["observation", "관찰일지"],
  ["meal_expense", "급간식비 지출"],
  ["equipment", "비품 대장"],
  ["teaching_aid", "교구 대장"],
  ["book", "도서 대장"],
] as const;

interface TemplateRow { id: string; doc_type: string; title: string; file_url: string; placeholders: string[] }

function StepTemplates({ setMsg, next }: StepProps) {
  const { client, info } = useTenant();
  const [list, setList] = useState<TemplateRow[]>([]);
  const [docType, setDocType] = useState<string>("observation");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const r = await client.from("doc_templates").select("*").order("created_at", { ascending: false });
    if (!r.error) setList(r.data as TemplateRow[]);
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="card">
      <h2>5. HWPX 양식 등록</h2>
      <p className="small muted">
        한글에서 원 고유 양식을 열고, 자동으로 채울 자리에 <code>{"{{아동명}}"}</code> 처럼 이중 중괄호로 입력한 뒤 <b>.hwpx</b> 로 저장해 올리세요.
        직인 자리에는 아무 그림이나 넣어 두면 HWPX 생성 시 원 직인으로 교체할 수 있습니다.{" "}
        <a href="/api/hwpx/sample">관찰일지 샘플</a> · <a href="/api/hwpx/sample?type=ledger">장부 샘플</a>
      </p>
      <p className="small muted">
        <b>장부 양식</b>(급간식비·비품·교구·도서): 표의 각 행에 <code>{"{{번호1}} {{구입일1}} {{품명1}} {{수량1}} {{단가1}} {{금액1}} {{구입처1}}"}</code>,
        다음 행은 <code>{"{{품명2}}"}</code> … 처럼 번호를 붙이세요. 머리·꼬리에는 <code>{"{{원명}} {{장부명}} {{기간}} {{합계}} {{쪽합계}} {{쪽}}/{{총쪽}} {{작성일}} {{원장명}}"}</code> 을 쓸 수 있고,
        품목이 행 수보다 많으면 쪽을 나눠 여러 파일로 만듭니다 (쿠팡 장부 화면 › 장부 HWPX).
      </p>
      <div className="grid cols-3">
        <div className="field">
          <label>서류 종류</label>
          <select value={docType} onChange={(e) => setDocType(e.target.value)}>
            {DOC_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="field">
          <label>양식 이름</label>
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="2026 관찰일지" />
        </div>
        <div className="field">
          <label>.hwpx 파일</label>
          <input type="file" accept=".hwpx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
      </div>
      <button className="btn" disabled={busy || !file} onClick={async () => {
        if (!file) return;
        setBusy(true);
        try {
          const ins = await inspectTemplate(info.slug, file);
          if (ins.placeholders.length === 0) throw new Error("양식에서 {{...}} 자리표시자를 찾지 못했습니다.");
          const path = await uploadAsset(client, `templates/${crypto.randomUUID()}.hwpx`, file);
          const r = await client.from("doc_templates").insert({
            doc_type: docType, title: title.trim() || file.name.replace(/\.hwpx$/i, ""), file_url: path, placeholders: ins.placeholders,
          });
          if (r.error) throw new Error(r.error.message);
          setMsg({ kind: "ok", text: `양식 등록 완료 · 자리표시자 ${ins.placeholders.length}개: ${ins.placeholders.join(", ")}` });
          setFile(null); setTitle("");
          await load();
        } catch (err) { setMsg({ kind: "error", text: (err as Error).message }); }
        setBusy(false);
      }}>검사 후 등록</button>

      <h3 style={{ marginTop: 16 }}>등록된 양식 ({list.length})</h3>
      <table>
        <thead><tr><th>종류</th><th>이름</th><th>자리표시자</th><th></th></tr></thead>
        <tbody>
          {list.map((t) => (
            <tr key={t.id}>
              <td>{DOC_TYPES.find(([v]) => v === t.doc_type)?.[1] ?? t.doc_type}</td>
              <td>{t.title}</td>
              <td className="small">{t.placeholders.join(", ")}</td>
              <td><button className="btn ghost sm" onClick={async () => {
                if (!confirm(`'${t.title}' 양식을 삭제할까요?`)) return;
                await client.storage.from(TENANT_BUCKET).remove([t.file_url]);
                await client.from("doc_templates").delete().eq("id", t.id);
                await load();
              }}>삭제</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn" style={{ marginTop: 12 }} onClick={next}>다음</button>
    </div>
  );
}

// ───────── 6. AI 설정 (Google Gemini 연동 도우미) ─────────
type KeyCheck = { ok: true; text: string } | { ok: false; status: number; error: string };

async function checkAiKey(slug: string, apiKey: string | undefined, token: string | undefined): Promise<KeyCheck> {
  try {
    const res = await fetch("/api/ai", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ slug, task: "raw", apiKey, input: { prompt: "어린이집 선생님께 한 문장으로 따뜻한 응원 인사를 해 주세요." } }),
    });
    const j = await res.json();
    return j.ok ? { ok: true, text: `${j.text} (${j.provider} · ${j.model})` } : { ok: false, status: res.status, error: j.error };
  } catch {
    return { ok: false, status: 0, error: "서버에 연결하지 못했습니다." };
  }
}

function StepAi({ setMsg }: StepProps) {
  const { info, profile, session } = useTenant();
  const save = useSaveProfile();
  const [key, setKey] = useState(profile?.gemini_api_key ?? "");
  const [busy, setBusy] = useState(false);
  const [sample, setSample] = useState<string | null>(null);
  const gemini = info.aiProvider === "gemini_free";
  const trimmed = key.trim();
  const formatWarn = gemini && trimmed && !looksLikeGeminiKey(trimmed)
    ? "Gemini 키는 보통 'AIza'로 시작하는 39자입니다. 복사가 덜 되었는지 확인하세요." : null;

  async function onSave() {
    setBusy(true); setSample(null);
    try {
      // 키를 바꿀 때는 저장 전에 실제로 호출해 확인 (틀린 키가 저장돼 나중에 서류 작성에서 막히는 일 방지)
      if (gemini && trimmed && trimmed !== (profile?.gemini_api_key ?? "")) {
        setMsg({ kind: "info", text: "키를 확인하는 중…" });
        const c = await checkAiKey(info.slug, trimmed, session?.access_token);
        if (!c.ok && c.status !== 429) {
          setMsg({ kind: "error", text: `저장하지 않았습니다 — ${c.error}` });
          setBusy(false);
          return;
        }
        if (c.ok) setSample(c.text);
        await save({ gemini_api_key: trimmed });
        setMsg(c.ok
          ? { kind: "ok", text: "키를 확인하고 저장했습니다. 초기 세팅이 완료되었습니다!" }
          : { kind: "info", text: "키는 저장했습니다. 지금은 무료 한도에 걸려 응답 확인을 못 했으니 잠시 뒤 '연결 테스트'를 눌러 보세요." });
      } else {
        await save({ gemini_api_key: trimmed || null });
        setMsg({ kind: "ok", text: "AI 설정을 저장했습니다. 초기 세팅이 완료되었습니다!" });
      }
    } catch (err) { setMsg({ kind: "error", text: (err as Error).message }); }
    setBusy(false);
  }

  return (
    <div className="card">
      <h2>6. AI 설정</h2>
      <p className="small muted">
        이 원의 AI 제공자: <b>{info.aiProvider}</b>. 기본은 원장님 명의의 <b>Gemini 무료 API 키</b>입니다.
        키는 이 원의 DB 에만 저장되고, AI 호출 시에만 서버를 거쳐 전달됩니다(서버 저장 없음).
      </p>
      {gemini && (
        <ol className="small" style={{ margin: "4px 0 12px", paddingLeft: 20, lineHeight: 1.7 }}>
          <li>원 구글 계정으로 <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio › API 키</a> 를 엽니다 (처음이면 약관 동의).</li>
          <li><b>API 키 만들기</b>를 누르고, 프로젝트 선택이 나오면 아무 프로젝트나 고릅니다. 결제 등록은 필요 없습니다.</li>
          <li>만들어진 <code>AIza…</code> 키를 복사해 아래에 붙여넣고 <b>확인 후 저장</b>을 누릅니다.</li>
        </ol>
      )}
      <div className="field">
        <label htmlFor="gk">{gemini ? "Gemini API 키" : "API 키 (선택)"}</label>
        <input id="gk" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={gemini ? "AIza..." : ""} autoComplete="off" />
        {formatWarn && <div className="small" style={{ color: "#b45309", marginTop: 4 }}>{formatWarn}</div>}
      </div>
      <div className="row">
        <button className="btn" disabled={busy} onClick={() => void onSave()}>{gemini ? "확인 후 저장" : "저장"}</button>
        <button className="btn ghost" disabled={busy} onClick={async () => {
          setBusy(true); setSample(null);
          const c = await checkAiKey(info.slug, trimmed || undefined, session?.access_token);
          setBusy(false);
          if (c.ok) setSample(c.text);
          else setMsg({ kind: "error", text: `AI 테스트 실패: ${c.error}` });
        }}>연결 테스트</button>
        <Link className="btn ghost" href={`/${info.slug}/docs`}>관찰일지 만들러 가기 →</Link>
      </div>
      {sample && <div className="alert ok" style={{ marginTop: 12 }}>{sample}</div>}
    </div>
  );
}
