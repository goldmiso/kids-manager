"use client";
// 원클릭 새 원 세팅: 원장님 Supabase 토큰 → 프로젝트 생성 → tenant_init.sql → 원장 사전 등록 → 라이선스 등록
import { useState } from "react";
import { extendExpiry, suggestLicenseKey, type DaycareLicense, type LicenseStatus } from "@/lib/license";

type Step = { text: string; state: "run" | "ok" | "error" };

async function provision<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/admin/provision", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (res.status === 401 && j.error?.includes("관리자")) window.location.href = "/admin/login";
  if (!j.ok) throw new Error(j.error);
  return j as T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function SetupWizard({ onDone, onClose }: { onDone: (l: DaycareLicense) => void; onClose: () => void }) {
  const [pat, setPat] = useState("");
  const [orgs, setOrgs] = useState<Array<{ slug: string; name: string }> | null>(null);
  const [regions, setRegions] = useState<Array<{ code: string; label: string }>>([]);
  const [f, setF] = useState({
    daycare_name: "", slug: "", orgSlug: "", region: "ap-northeast-2", directorName: "", directorEmail: "",
    monthly_fee: "", status: "trial" as LicenseStatus, expires_at: extendExpiry(null, 1),
  });
  const [steps, setSteps] = useState<Step[]>([]);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ license: DaycareLicense; dbPass: string; handover: string } | null>(null);
  const [resume, setResume] = useState<{ ref: string; dbPass: string } | null>(null);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const log = (text: string) => setSteps((s) => [...s.map((x) => (x.state === "run" ? { ...x, state: "ok" as const } : x)), { text, state: "run" }]);
  const finishLog = (state: "ok" | "error") => setSteps((s) => s.map((x) => (x.state === "run" ? { ...x, state } : x)));

  async function loadOrgs() {
    setErr(null);
    try {
      const j = await provision<{ orgs: Array<{ slug: string; name: string }>; regions: Array<{ code: string; label: string }> }>({ action: "orgs", pat });
      setOrgs(j.orgs);
      setRegions(j.regions);
      if (j.orgs.length) setF((x) => ({ ...x, orgSlug: x.orgSlug || j.orgs[0].slug }));
      if (!j.orgs.length) setErr("이 계정에 조직이 없습니다. Supabase 대시보드에서 조직(Organization)을 먼저 만드세요.");
    } catch (e) { setErr((e as Error).message); }
  }

  async function run() {
    setErr(null); setRunning(true); setSteps([]);
    let ref = resume?.ref ?? "";
    let dbPass = resume?.dbPass ?? "";
    try {
      if (!ref) {
        log("원장님 계정에 원 전용 Supabase 프로젝트 생성");
        const c = await provision<{ ref: string; dbPass: string }>({ action: "create", pat, orgSlug: f.orgSlug, slug: f.slug, region: f.region });
        ref = c.ref; dbPass = c.dbPass;
        setResume({ ref, dbPass });
      }

      log("프로젝트 준비 대기 (보통 1~3분)");
      const started = Date.now();
      for (;;) {
        const s = await provision<{ status: string; ready: boolean; failed: boolean }>({ action: "status", pat, ref });
        if (s.ready) break;
        if (s.failed) throw new Error(`프로젝트 상태가 ${s.status} 입니다. Supabase 대시보드를 확인하세요.`);
        if (Date.now() - started > 8 * 60_000) throw new Error("8분이 지나도 준비되지 않았습니다. 잠시 후 '이어서 진행'을 누르세요.");
        await sleep(5000);
      }

      log("tenant_init.sql 실행 · 원장 이메일 등록 · 로그인 주소 설정 · 공개 키 조회");
      let init: { url: string; anonKey: string } | null = null;
      for (let i = 0; ; i++) {
        try {
          init = await provision<{ url: string; anonKey: string }>({
            action: "init", pat, ref, slug: f.slug, directorName: f.directorName, directorEmail: f.directorEmail,
          });
          break;
        } catch (e) {
          if (i >= 4) throw e; // 막 만들어진 DB 는 잠깐 쿼리를 거부할 수 있어 재시도
          await sleep(10_000);
        }
      }

      log("중앙 라이선스 등록");
      const res = await fetch("/api/admin/licenses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slug: f.slug, daycare_name: f.daycare_name, license_key: suggestLicenseKey(f.slug), status: f.status,
          expires_at: f.expires_at, tenant_supabase_url: init!.url, tenant_supabase_anon_key: init!.anonKey,
          tenant_ai_provider: "gemini_free", monthly_fee: f.monthly_fee || 0,
        }),
      });
      const j = await res.json();
      if (!j.ok) throw new Error(`라이선스 등록 실패: ${j.error}`);
      const license = j.license as DaycareLicense;

      log("연결 확인");
      const ping = await (await fetch("/api/admin/tenant-ping", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: license.tenant_supabase_url, anonKey: license.tenant_supabase_anon_key }),
      })).json();
      if (!ping.ok) throw new Error(`연결 확인 실패: ${ping.error}`);
      finishLog("ok");

      const addr = `${window.location.origin}/${license.slug}`;
      const handover = [
        `[kids-manager] ${license.daycare_name} 이용 안내`,
        `접속 주소: ${addr}`,
        f.directorEmail
          ? `원장님 가입: 위 주소에서 '${f.directorEmail.trim()}' 이메일로 회원가입하시면 원장 계정으로 자동 연결됩니다.`
          : "원장님 가입: 위 주소에서 회원가입 후 '원장으로 등록'을 눌러 주세요 (가장 먼저 등록한 계정이 원장이 됩니다).",
        "가입 후 6단계 초기 세팅(기본정보·로고·직인·교사·양식·AI 키)을 진행해 주세요.",
        `크롬 확장 라이선스 키: ${license.license_key}`,
      ].join("\n");
      setResult({ license, dbPass, handover });
      setResume(null);
      onDone(license);
    } catch (e) {
      finishLog("error");
      setErr((e as Error).message);
    }
    setRunning(false);
  }

  const canRun = !running && pat && f.daycare_name.trim() && f.slug && f.orgSlug;

  if (result) {
    return (
      <section className="card soft">
        <h3>세팅 완료 — {result.license.daycare_name}</h3>
        <div className="alert ok">원 전용 DB 생성 · 스키마 설치 · 라이선스 등록까지 끝났습니다.</div>
        <label>원장님께 보낼 안내문</label>
        <pre className="sql" style={{ whiteSpace: "pre-wrap" }}>{result.handover}</pre>
        <div className="row" style={{ marginBottom: 12 }}>
          <button className="btn" onClick={() => navigator.clipboard.writeText(result.handover)}>안내문 복사</button>
          <button className="btn ghost" onClick={onClose}>닫기</button>
        </div>
        <div className="alert info small">
          <b>DB 비밀번호 (지금 한 번만 표시):</b> <span className="mono">{result.dbPass}</span><br />
          원장님 Supabase 의 데이터베이스 직접 접속용입니다. 평소 사용에는 필요 없으며 이 앱은 저장하지 않습니다. 필요하면 원장님께 따로 전달하거나, 나중에 Supabase 대시보드에서 재설정할 수 있습니다.
          원장님 Supabase 계정의 액세스 토큰은 세팅이 끝났으니 <b>Account › Access Tokens 에서 삭제</b>해 주세요.
        </div>
      </section>
    );
  }

  return (
    <section className="card soft">
      <div className="row"><h3 style={{ margin: 0 }}>원클릭 새 원 세팅</h3><div className="spacer" /><button className="btn ghost sm" disabled={running} onClick={onClose}>닫기</button></div>
      <ol className="small muted" style={{ marginTop: 8 }}>
        <li>원장님 구글 계정으로 <a href="https://supabase.com/dashboard" target="_blank" rel="noreferrer">Supabase</a> 가입 (무료, 조직 1개 생성)</li>
        <li><a href="https://supabase.com/dashboard/account/tokens" target="_blank" rel="noreferrer">Account › Access Tokens</a> 에서 토큰 생성 → 아래에 붙여넣기 (저장되지 않음, 세팅 후 삭제 권장)</li>
        <li>원 정보 입력 → <b>세팅 시작</b> (약 2~4분)</li>
      </ol>
      {err && <div className="alert error">{err}</div>}
      <div className="grid cols-2">
        <div className="field">
          <label>원장님 Supabase 액세스 토큰</label>
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <input type="password" value={pat} autoComplete="off" onChange={(e) => { setPat(e.target.value.trim()); setOrgs(null); }} placeholder="sbp_…" />
            <button type="button" className="btn ghost sm" style={{ whiteSpace: "nowrap" }} disabled={!pat || running} onClick={loadOrgs}>확인</button>
          </div>
        </div>
        <div className="field">
          <label>조직 / 리전</label>
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <select value={f.orgSlug} onChange={set("orgSlug")} disabled={!orgs?.length}>
              {!orgs && <option value="">토큰 확인 후 선택</option>}
              {orgs?.map((o) => <option key={o.slug} value={o.slug}>{o.name}</option>)}
            </select>
            <select value={f.region} onChange={set("region")} style={{ maxWidth: 140 }}>
              {(regions.length ? regions : [{ code: "ap-northeast-2", label: "서울 (권장)" }]).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </select>
          </div>
        </div>
        <div className="field"><label>원 이름</label><input type="text" value={f.daycare_name} onChange={set("daycare_name")} placeholder="초록나라어린이집" /></div>
        <div className="field"><label>접속 주소 slug</label><input type="text" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase() })} placeholder="gckh" /></div>
        <div className="field"><label>원장 이름</label><input type="text" value={f.directorName} onChange={set("directorName")} placeholder="김원장" /></div>
        <div className="field"><label>원장 이메일 (권장 — 이 이메일 가입자만 원장이 됨)</label><input type="email" value={f.directorEmail} onChange={set("directorEmail")} placeholder="director@example.com" /></div>
        <div className="field"><label>월 요금 (원)</label><input type="text" inputMode="numeric" value={f.monthly_fee} onChange={set("monthly_fee")} placeholder="0" /></div>
        <div className="field">
          <label>상태 / 만료일</label>
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <select value={f.status} onChange={set("status")} style={{ maxWidth: 110 }}><option value="trial">체험</option><option value="active">활성</option></select>
            <input type="date" value={f.expires_at} onChange={set("expires_at")} />
          </div>
        </div>
      </div>
      <div className="row">
        <button className="btn" disabled={!canRun} onClick={run}>{running ? "세팅 중…" : resume ? "이어서 진행" : "세팅 시작"}</button>
        {resume && !running && <span className="small muted">만들어진 프로젝트(<span className="mono">{resume.ref}</span>)에서 이어서 진행합니다.</span>}
      </div>
      {steps.length > 0 && (
        <ul className="small" style={{ listStyle: "none", paddingLeft: 0, marginTop: 12 }}>
          {steps.map((s, i) => (
            <li key={i} style={{ color: s.state === "error" ? "var(--danger)" : undefined }}>
              {s.state === "ok" ? "✓" : s.state === "error" ? "✗" : "…"} {s.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
