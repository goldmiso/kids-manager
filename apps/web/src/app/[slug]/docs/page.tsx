"use client";
// 모듈 C: 교사 관찰일지 HWPX 생성 (테스트 페이지 겸용)
// 키워드 → 무료 AI 초안 → 원 양식 .hwpx 에 텍스트·직인 치환 → 브라우저로 바로 다운로드
import { koError } from "@/lib/koError";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useTenant } from "@/components/TenantProvider";
import { TENANT_BUCKET } from "@/lib/supabase/tenantClient";
import { downloadBlob, fillTemplate, inspectTemplate, type InspectResponse } from "@/lib/hwpx/client";
import { todayKst } from "@/lib/license";

type Source = "sample" | "upload" | "tenant";
interface TemplateRow { id: string; doc_type: string; title: string; file_url: string }

const BODY_KEYS = ["관찰내용", "내용", "본문", "observation", "content"];
const LONG_KEYS = /내용|본문|평가|계획|content|text/i;

export default function DocsPage() {
  const t = useTenant();
  const isMember = t.state === "member";
  const [source, setSource] = useState<Source>("sample");
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [template, setTemplate] = useState<Blob | null>(null);
  const [templateName, setTemplateName] = useState("관찰일지");
  const [inspect, setInspect] = useState<InspectResponse | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // AI 입력
  const [childName, setChildName] = useState("");
  const [className, setClassName] = useState(t.member?.assigned_class ?? "");
  const [keywords, setKeywords] = useState("");
  const [testKey, setTestKey] = useState("");
  const [bodyKey, setBodyKey] = useState("");
  const [lastLogId, setLastLogId] = useState<string | null>(null);

  // 직인
  const [sealTarget, setSealTarget] = useState("");
  const [sealFile, setSealFile] = useState<File | null>(null);
  const [useTenantSeal, setUseTenantSeal] = useState(true);

  useEffect(() => {
    if (!isMember) return;
    setSource("tenant");
    t.client.from("doc_templates").select("id,doc_type,title,file_url").order("created_at", { ascending: false })
      .then((r) => { if (!r.error) setTemplates(r.data as TemplateRow[]); });
  }, [isMember, t.client]);

  // 양식 로드 & 검사
  async function loadTemplate(blob: Blob, name: string) {
    setBusy(true);
    setMsg(null);
    try {
      const ins = await inspectTemplate(t.info.slug, blob);
      setTemplate(blob);
      setTemplateName(name);
      setInspect(ins);
      setSealTarget(ins.images[0]?.path ?? "");
      const pre: Record<string, string> = {};
      for (const k of ins.placeholders) {
        if (/^(원명|원이름|어린이집명)$/.test(k)) pre[k] = t.profile?.name ?? t.info.daycareName;
        else if (/^(관찰일|작성일|날짜|일자)$/.test(k)) pre[k] = todayKst();
        else if (/^(교사명|담임|담임교사|작성자)$/.test(k)) pre[k] = t.member?.name ?? "";
        else if (/^(원장|원장명)$/.test(k)) pre[k] = t.profile?.director_name ?? "";
      }
      setValues(pre);
      setBodyKey(ins.placeholders.find((k) => BODY_KEYS.includes(k)) ?? ins.placeholders[ins.placeholders.length - 1] ?? "");
      setMsg({ kind: "info", text: `양식 검사 완료 · 자리표시자 ${ins.placeholders.length}개, 이미지 ${ins.images.length}개` });
    } catch (e) {
      setInspect(null);
      setTemplate(null);
      setMsg({ kind: "error", text: koError(e) });
    }
    setBusy(false);
  }

  useEffect(() => {
    if (source === "sample") {
      fetch("/api/hwpx/sample").then((r) => r.blob()).then((b) => loadTemplate(b, "관찰일지_샘플"));
    } else {
      setInspect(null);
      setTemplate(null);
    }
  }, [source]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (source !== "tenant" || !templateId) return;
    const row = templates.find((x) => x.id === templateId);
    if (!row) return;
    t.client.storage.from(TENANT_BUCKET).download(row.file_url).then(({ data, error }) => {
      if (error || !data) setMsg({ kind: "error", text: `양식 다운로드 실패: ${koError(error)}` });
      else void loadTemplate(data, row.title);
    });
  }, [templateId]); // eslint-disable-line react-hooks/exhaustive-deps

  const childKey = useMemo(() => inspect?.placeholders.find((k) => /^(아동명|아동|이름|유아명)$/.test(k)), [inspect]);
  const classKey = useMemo(() => inspect?.placeholders.find((k) => /^(반명|반|학급)$/.test(k)), [inspect]);

  async function generateDraft() {
    if (!childName.trim() || !keywords.trim()) return setMsg({ kind: "error", text: "아동 이름과 키워드를 입력하세요." });
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "content-type": "application/json", ...(t.session ? { authorization: `Bearer ${t.session.access_token}` } : {}) },
        body: JSON.stringify({
          slug: t.info.slug,
          task: "observation",
          apiKey: (isMember ? t.profile?.gemini_api_key : testKey.trim()) || undefined,
          input: { childName, className, keywords, date: todayKst() },
        }),
      });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error);
      setValues((v) => ({
        ...v,
        ...(bodyKey ? { [bodyKey]: j.text } : {}),
        ...(childKey ? { [childKey]: childName } : {}),
        ...(classKey && className ? { [classKey]: className } : {}),
      }));
      if (isMember) {
        const r = await t.client.from("observation_logs").insert({
          teacher_id: t.member?.id, child_name: childName, class_name: className || null, keywords, generated_text: j.text, status: "draft",
        }).select("id").single();
        if (!r.error) setLastLogId(r.data.id);
      }
      setMsg({ kind: "ok", text: `AI 초안 생성 완료 (${j.provider} · ${j.model})${isMember ? " · 관찰일지 초안을 원 DB에 저장했습니다." : ""}` });
    } catch (e) {
      setMsg({ kind: "error", text: koError(e) });
    }
    setBusy(false);
  }

  async function download() {
    if (!template || !inspect) return;
    setBusy(true);
    setMsg(null);
    try {
      let seal: { target: string; image: Blob } | null = null;
      if (sealTarget) {
        if (sealFile) seal = { target: sealTarget, image: sealFile };
        else if (useTenantSeal && isMember && t.profile?.seal_url) {
          const { data } = await t.client.storage.from(TENANT_BUCKET).download(t.profile.seal_url);
          if (data) seal = { target: sealTarget, image: data };
        }
      }
      const filename = `${templateName}${childName ? `_${childName}` : ""}_${todayKst()}.hwpx`;
      const r = await fillTemplate({ slug: t.info.slug, template, values, filename, seal });
      downloadBlob(r.blob, filename);
      if (isMember && lastLogId && bodyKey && values[bodyKey]) {
        await t.client.from("observation_logs").update({ generated_text: values[bodyKey], status: "completed" }).eq("id", lastLogId);
      }
      setMsg({
        kind: "ok",
        text: `다운로드 완료 · ${r.replaced}곳 치환${seal ? " · 직인 교체" : ""}${r.missing.length ? ` · 문서에 없는 키: ${r.missing.join(", ")}` : ""}`,
      });
    } catch (e) {
      setMsg({ kind: "error", text: koError(e) });
    }
    setBusy(false);
  }

  return (
    <>
      <h1>관찰일지 HWPX</h1>
      {!isMember && (
        <div className="alert info small">
          테스트 모드: 로그인하지 않아도 샘플/내 PC 양식으로 HWPX 생성을 시험할 수 있습니다. 원 양식·직인 사용과 관찰일지 기록 저장은{" "}
          <Link href={`/${t.info.slug}`}>로그인</Link> 후 가능합니다.
        </div>
      )}
      {msg && <div className={`alert ${msg.kind}`} role="status">{msg.text}</div>}

      <section className="card">
        <h2>1. 양식 선택</h2>
        <div className="row" style={{ marginBottom: 10 }}>
          {isMember && <label className="row" style={{ margin: 0 }}><input type="radio" checked={source === "tenant"} onChange={() => setSource("tenant")} /> 우리 원 양식</label>}
          <label className="row" style={{ margin: 0 }}><input type="radio" checked={source === "sample"} onChange={() => setSource("sample")} /> 샘플 양식</label>
          <label className="row" style={{ margin: 0 }}><input type="radio" checked={source === "upload"} onChange={() => setSource("upload")} /> 내 PC 의 .hwpx</label>
        </div>
        {source === "tenant" && (
          templates.length ? (
            <select value={templateId} onChange={(e) => setTemplateId(e.target.value)} style={{ maxWidth: 360 }}>
              <option value="">양식을 선택하세요</option>
              {templates.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
            </select>
          ) : <p className="small muted">등록된 양식이 없습니다. <Link href={`/${t.info.slug}/onboarding`}>초기 세팅 5단계</Link>에서 등록하세요.</p>
        )}
        {source === "upload" && (
          <input type="file" accept=".hwpx" onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void loadTemplate(f, f.name.replace(/\.hwpx$/i, ""));
          }} />
        )}
        {source === "sample" && <p className="small muted">샘플 양식: <code>{"{{원명}} {{반명}} {{아동명}} {{관찰일}} {{교사명}} {{관찰내용}}"}</code> · <a href="/api/hwpx/sample">원본 받기</a></p>}
      </section>

      {inspect && (
        <>
          <section className="card">
            <h2>2. AI 관찰일지 초안</h2>
            <div className="grid cols-3">
              <div className="field"><label>아동 이름</label><input type="text" value={childName} onChange={(e) => setChildName(e.target.value)} /></div>
              <div className="field"><label>반</label><input type="text" value={className} onChange={(e) => setClassName(e.target.value)} /></div>
              <div className="field">
                <label>초안을 넣을 자리</label>
                <select value={bodyKey} onChange={(e) => setBodyKey(e.target.value)}>
                  {inspect.placeholders.map((k) => <option key={k} value={k}>{`{{${k}}}`}</option>)}
                </select>
              </div>
            </div>
            <div className="field">
              <label>관찰 키워드 / 메모</label>
              <textarea value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="블록놀이, 친구에게 블록 양보, 높은 탑 쌓고 기뻐함, 정리시간 스스로 정리" />
            </div>
            {!isMember && t.info.aiProvider === "gemini_free" && (
              <div className="field">
                <label>테스트용 Gemini API 키 (저장되지 않음)</label>
                <input type="password" value={testKey} onChange={(e) => setTestKey(e.target.value)} autoComplete="off" />
              </div>
            )}
            <button className="btn" disabled={busy} onClick={generateDraft}>AI 초안 생성 ({t.info.aiProvider})</button>
          </section>

          <section className="card">
            <h2>3. 내용 확인 · 수정</h2>
            {inspect.placeholders.map((k) => (
              <div className="field" key={k}>
                <label>{`{{${k}}}`}</label>
                {LONG_KEYS.test(k) || k === bodyKey ? (
                  <textarea value={values[k] ?? ""} onChange={(e) => setValues({ ...values, [k]: e.target.value })} style={{ minHeight: 160 }} />
                ) : (
                  <input type="text" value={values[k] ?? ""} onChange={(e) => setValues({ ...values, [k]: e.target.value })} />
                )}
              </div>
            ))}

            {inspect.images.length > 0 && (
              <div className="card soft">
                <h3>직인 교체 (선택)</h3>
                <div className="grid cols-3">
                  <div className="field">
                    <label>양식 속 직인 자리 이미지</label>
                    <select value={sealTarget} onChange={(e) => setSealTarget(e.target.value)}>
                      <option value="">교체 안 함</option>
                      {inspect.images.map((im) => <option key={im.path} value={im.path}>{im.path} ({Math.round(im.size / 1024)}KB)</option>)}
                    </select>
                  </div>
                  {isMember && t.profile?.seal_url && (
                    <label className="row" style={{ margin: 0 }}>
                      <input type="checkbox" checked={useTenantSeal} onChange={(e) => setUseTenantSeal(e.target.checked)} /> 등록된 원 직인 사용
                    </label>
                  )}
                  <div className="field">
                    <label>다른 직인 파일</label>
                    <input type="file" accept="image/png,image/jpeg" onChange={(e) => setSealFile(e.target.files?.[0] ?? null)} />
                  </div>
                </div>
              </div>
            )}
            <button className="btn" disabled={busy} onClick={download}>.hwpx 다운로드</button>
            <p className="small muted" style={{ marginTop: 8 }}>파일은 서버 메모리에서만 만들어져 바로 내려받아지며, 서버·중앙 DB 어디에도 저장되지 않습니다.</p>
          </section>
        </>
      )}
    </>
  );
}
