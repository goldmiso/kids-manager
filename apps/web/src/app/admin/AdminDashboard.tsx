"use client";
import { useMemo, useState } from "react";
import {
  AI_PROVIDERS, extendExpiry, suggestLicenseKey,
  type AiProvider, type DaycareLicense, type LicenseStatus,
} from "@/lib/license";
import { daysUntil, summarizeBilling } from "@/lib/controlPlane/billing";
import SetupWizard from "./SetupWizard";

/** 최신 tenant_init.sql 의 schema_version */
const LATEST_SCHEMA = 4;
const won = (n: number) => n.toLocaleString("ko-KR") + "원";
type Health = { loading?: boolean; ok?: boolean; version?: number; linked?: boolean; claimed?: boolean; error?: string };

const PROVIDER_LABEL: Record<AiProvider, string> = {
  gemini_free: "Gemini 무료 (기본)",
  groq: "Groq",
  ollama: "Ollama (로컬)",
};
const STATUS_LABEL: Record<LicenseStatus | "expired", string> = {
  active: "활성",
  trial: "체험",
  suspended: "정지",
  expired: "만료",
};

type FormState = {
  slug: string;
  daycare_name: string;
  license_key: string;
  status: LicenseStatus;
  expires_at: string;
  tenant_supabase_url: string;
  tenant_supabase_anon_key: string;
  tenant_ai_provider: AiProvider;
  monthly_fee: string;
  billing_memo: string;
};

const EMPTY: FormState = {
  slug: "", daycare_name: "", license_key: "", status: "active", expires_at: "",
  tenant_supabase_url: "", tenant_supabase_anon_key: "", tenant_ai_provider: "gemini_free",
  monthly_fee: "", billing_memo: "",
};

function effectiveStatus(l: DaycareLicense, today: string): LicenseStatus | "expired" {
  if (l.status !== "suspended" && l.expires_at && l.expires_at < today) return "expired";
  return l.status;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const j = await res.json().catch(() => ({}));
  if (res.status === 401) window.location.href = "/admin/login";
  if (!res.ok || j.ok === false) throw new Error(j.error ?? `요청 실패 (${res.status})`);
  return j as T;
}

export default function AdminDashboard(props: {
  initialLicenses: DaycareLicense[];
  storeKind: "supabase" | "file";
  tenantInitSql: string;
  today: string;
}) {
  const { today } = props;
  const [licenses, setLicenses] = useState(props.initialLicenses);
  const [form, setForm] = useState<FormState | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [showSql, setShowSql] = useState(false);
  const [filter, setFilter] = useState("");
  const [wizard, setWizard] = useState(false);
  const [health, setHealth] = useState<Record<string, Health>>({});
  const billing = useMemo(() => summarizeBilling(licenses), [licenses]);

  const stats = useMemo(() => {
    const c = { total: licenses.length, active: 0, trial: 0, suspended: 0, expired: 0 };
    for (const l of licenses) c[effectiveStatus(l, today)]++;
    return c;
  }, [licenses, today]);

  const visible = licenses.filter((l) =>
    !filter || l.slug.includes(filter.toLowerCase()) || l.daycare_name.includes(filter),
  );

  async function reload() {
    const j = await api<{ licenses: DaycareLicense[] }>("/api/admin/licenses");
    setLicenses(j.licenses);
  }

  async function run(fn: () => Promise<void>, ok?: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg({ kind: "ok", text: ok });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  function patch(id: string, body: Partial<DaycareLicense>, ok: string) {
    return run(async () => {
      const j = await api<{ license: DaycareLicense }>(`/api/admin/licenses/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      setLicenses((ls) => ls.map((l) => (l.id === id ? j.license : l)));
    }, ok);
  }

  async function checkHealth(l: DaycareLicense): Promise<Health> {
    setHealth((h) => ({ ...h, [l.id]: { loading: true } }));
    let r: Health;
    try {
      const j = await (await fetch("/api/admin/tenant-ping", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: l.tenant_supabase_url, anonKey: l.tenant_supabase_anon_key }),
      })).json();
      r = j.ok
        ? { ok: true, version: Number(j.state?.schema_version ?? 1), linked: j.state?.director_linked ?? j.state?.director_claimed, claimed: !!j.state?.director_claimed }
        : { ok: false, error: j.error };
    } catch { r = { ok: false, error: "점검 실패" }; }
    setHealth((h) => ({ ...h, [l.id]: r }));
    return r;
  }

  async function checkAll() {
    await run(async () => {
      let outdated = 0, broken = 0;
      for (const l of licenses) {
        const r = await checkHealth(l);
        if (!r.ok) broken++; else if ((r.version ?? 0) < LATEST_SCHEMA) outdated++;
      }
      setMsg({ kind: broken || outdated ? "info" : "ok", text: `점검 완료 · ${licenses.length}곳 중 연결 오류 ${broken} · DB 업데이트 필요 ${outdated}` });
    });
  }

  async function upgrade(l: DaycareLicense) {
    const pat = prompt(`${l.daycare_name} 원 DB 를 최신 버전으로 업데이트합니다.\n원장님 Supabase 계정의 액세스 토큰(sbp_…)을 입력하세요. (저장되지 않음)`);
    if (!pat) return;
    await run(async () => {
      const res = await fetch("/api/admin/provision", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "upgrade", pat: pat.trim(), url: l.tenant_supabase_url }),
      });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error);
      await checkHealth(l);
    }, `${l.daycare_name}: 원 DB 업데이트 완료 (기존 데이터 유지)`);
  }

  function confirmPayment(l: DaycareLicense) {
    const fee = l.monthly_fee ?? 0;
    const m = prompt(`${l.daycare_name} 입금 확인\n몇 개월분을 받으셨나요? (월 ${won(fee)})`, "1");
    const months = Number(m);
    if (!m || !Number.isInteger(months) || months < 1 || months > 36) return;
    const body: Partial<DaycareLicense> = { expires_at: extendExpiry(l.expires_at, months), last_paid_at: today };
    if (l.status !== "active") body.status = "active";
    return patch(l.id, body, `${l.daycare_name}: ${months}개월 입금 확인 → ${body.expires_at} 까지`);
  }

  async function ping(url: string, anonKey: string) {
    await run(async () => {
      const res = await fetch("/api/admin/tenant-ping", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url, anonKey }),
      });
      const j = await res.json();
      if (j.ok) {
        setMsg({
          kind: "ok",
          text: `연결 성공 · 원 DB v${j.state?.schema_version ?? 1}${(j.state?.schema_version ?? 1) < LATEST_SCHEMA ? " (업데이트 필요)" : ""} · 원장 ${j.state?.director_linked ? "가입 완료" : j.state?.director_claimed ? "이메일 등록됨 (가입 전)" : "미등록"}`,
        });
      } else setMsg({ kind: "error", text: `연결 테스트: ${j.error}` });
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    await run(async () => {
      if (editingId) {
        await api(`/api/admin/licenses/${editingId}`, { method: "PATCH", body: JSON.stringify(form) });
      } else {
        await api("/api/admin/licenses", { method: "POST", body: JSON.stringify(form) });
      }
      await reload();
      setForm(null);
      setEditingId(null);
    }, editingId ? "수정되었습니다." : `새 원이 등록되었습니다. 접속 주소: /${form.slug}`);
  }

  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => (f ? { ...f, [k]: e.target.value } : f));

  return (
    <>
      {props.storeKind === "file" && (
        <div className="banner-dev">
          로컬 개발 모드: Control Plane 환경변수가 없어 <code>apps/web/.data/control-plane.json</code> 파일에 저장 중입니다. (운영 배포에서는 사용되지 않음)
        </div>
      )}
      <header className="topbar">
        <div className="brand"><span className="dot" /> kids-manager · 슈퍼 어드민</div>
        <button
          className="btn ghost sm"
          onClick={async () => {
            await fetch("/api/admin/logout", { method: "POST" });
            window.location.href = "/admin/login";
          }}
        >
          로그아웃
        </button>
      </header>

      <main className="container">
        <div className="grid cols-3" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", marginBottom: 16 }}>
          {([
            ["전체", stats.total], ["활성", stats.active], ["체험", stats.trial], ["정지", stats.suspended], ["만료", stats.expired],
          ] as const).map(([k, v]) => (
            <div className="card" key={k} style={{ marginBottom: 0 }}>
              <div className="muted small">{k}</div>
              <div style={{ fontSize: "1.6rem", fontWeight: 700 }}>{v}</div>
            </div>
          ))}
        </div>

        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", marginBottom: 16 }}>
          <div className="card" style={{ marginBottom: 0 }}>
            <div className="muted small">예상 월 매출 (활성 유료 {billing.payingCount}곳)</div>
            <div style={{ fontSize: "1.4rem", fontWeight: 700 }}>{won(billing.monthlyRevenue)}</div>
          </div>
          <div className="card" style={{ marginBottom: 0 }}>
            <div className="muted small">7일 내 만료</div>
            <div className="small">{billing.expiringSoon.length === 0 ? "없음" : billing.expiringSoon.map((l) => `${l.daycare_name}(D-${daysUntil(l.expires_at!, today)})`).join(", ")}</div>
          </div>
          <div className="card" style={{ marginBottom: 0 }}>
            <div className="muted small">만료 · 입금 확인 필요</div>
            <div className="small" style={{ color: billing.overdue.length ? "var(--danger)" : undefined }}>
              {billing.overdue.length === 0 ? "없음" : billing.overdue.map((l) => `${l.daycare_name}(${l.expires_at})`).join(", ")}
            </div>
          </div>
        </div>

        {msg && <div className={`alert ${msg.kind}`} role="status">{msg.text}</div>}

        {wizard && (
          <SetupWizard
            onClose={() => setWizard(false)}
            onDone={() => { void reload(); }}
          />
        )}

        <section className="card">
          <div className="row" style={{ marginBottom: 12 }}>
            <h2 style={{ margin: 0 }}>어린이집 라이선스</h2>
            <div className="spacer" />
            <input type="text" placeholder="검색 (slug/원 이름)" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ maxWidth: 220 }} />
            <button className="btn ghost" disabled={busy || licenses.length === 0} onClick={checkAll}>전체 DB 점검</button>
            <button className="btn" onClick={() => { setForm(null); setWizard(true); }}>원클릭 새 원 세팅</button>
            <button
              className="btn ghost"
              onClick={() => {
                setEditingId(null);
                setWizard(false);
                setForm({ ...EMPTY, expires_at: extendExpiry(null, 1) });
              }}
            >
              + 직접 등록
            </button>
          </div>

          {form && (
            <form className="card soft" onSubmit={submit}>
              <h3>{editingId ? "라이선스 수정" : "새 어린이집 등록"}</h3>
              <div className="grid cols-2">
                <div className="field">
                  <label>원 이름</label>
                  <input type="text" required value={form.daycare_name} onChange={set("daycare_name")} placeholder="하늘어린이집" />
                </div>
                <div className="field">
                  <label>접속 주소 slug</label>
                  <input type="text" required value={form.slug} onChange={set("slug")} placeholder="hanul" pattern="[a-z0-9][a-z0-9-]{1,39}" />
                </div>
                <div className="field">
                  <label>라이선스 키</label>
                  <div className="row" style={{ flexWrap: "nowrap" }}>
                    <input type="text" required value={form.license_key} onChange={set("license_key")} placeholder="KM-HANUL-2026-XXXX" />
                    <button type="button" className="btn ghost sm" onClick={() => setForm({ ...form, license_key: suggestLicenseKey(form.slug || "daycare") })}>
                      자동생성
                    </button>
                  </div>
                </div>
                <div className="field">
                  <label>상태 / 만료일</label>
                  <div className="row" style={{ flexWrap: "nowrap" }}>
                    <select value={form.status} onChange={set("status")} style={{ maxWidth: 120 }}>
                      <option value="active">활성</option>
                      <option value="trial">체험</option>
                      <option value="suspended">정지</option>
                    </select>
                    <input type="date" value={form.expires_at} onChange={set("expires_at")} />
                  </div>
                </div>
                <div className="field">
                  <label>원 Supabase URL</label>
                  <input type="url" required value={form.tenant_supabase_url} onChange={set("tenant_supabase_url")} placeholder="https://abcd.supabase.co" />
                </div>
                <div className="field">
                  <label>원 Supabase anon(public) key</label>
                  <input type="text" required value={form.tenant_supabase_anon_key} onChange={set("tenant_supabase_anon_key")} placeholder="eyJ... 또는 sb_publishable_..." />
                </div>
                <div className="field">
                  <label>월 요금 (원)</label>
                  <input type="text" inputMode="numeric" value={form.monthly_fee} onChange={set("monthly_fee")} placeholder="0" />
                </div>
                <div className="field">
                  <label>과금 메모 (입금자명·계약 조건 등)</label>
                  <input type="text" value={form.billing_memo} onChange={set("billing_memo")} maxLength={500} />
                </div>
                <div className="field">
                  <label>AI 제공자</label>
                  <select value={form.tenant_ai_provider} onChange={set("tenant_ai_provider")}>
                    {AI_PROVIDERS.map((p) => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}
                  </select>
                </div>
              </div>
              <p className="small muted">
                ※ 원 Supabase 의 <b>service_role 키는 절대 입력하지 마세요</b>. 이 중앙 DB에는 연결 정보만 저장되며 원의 업무 데이터는 저장되지 않습니다.
              </p>
              <div className="row">
                <button className="btn" disabled={busy}>{editingId ? "저장" : "등록"}</button>
                <button type="button" className="btn ghost" disabled={busy || !form.tenant_supabase_url || !form.tenant_supabase_anon_key}
                  onClick={() => ping(form.tenant_supabase_url, form.tenant_supabase_anon_key)}>
                  연결 테스트
                </button>
                <button type="button" className="btn ghost" onClick={() => { setForm(null); setEditingId(null); }}>취소</button>
              </div>
            </form>
          )}

          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr><th>원</th><th>라이선스 키</th><th>상태</th><th>만료일</th><th>요금</th><th>원 DB</th><th>관리</th></tr>
              </thead>
              <tbody>
                {visible.length === 0 && (
                  <tr><td colSpan={7} className="muted">등록된 어린이집이 없습니다.</td></tr>
                )}
                {visible.map((l) => {
                  const st = effectiveStatus(l, today);
                  return (
                    <tr key={l.id}>
                      <td>
                        <b>{l.daycare_name}</b>
                        <div className="small"><a href={`/${l.slug}`} target="_blank" rel="noreferrer">/{l.slug}</a></div>
                        <div className="small muted mono">{l.tenant_supabase_url}</div>
                      </td>
                      <td>
                        <span className="mono">{l.license_key}</span>{" "}
                        <button className="btn ghost sm" onClick={() => navigator.clipboard.writeText(l.license_key).then(() => setMsg({ kind: "ok", text: "라이선스 키를 복사했습니다." }))}>복사</button>
                      </td>
                      <td><span className={`badge ${st}`}>{STATUS_LABEL[st]}</span></td>
                      <td className="small" style={{ whiteSpace: "nowrap" }}>{l.expires_at ?? "무기한"}</td>
                      <td className="small">
                        {won(l.monthly_fee ?? 0)}
                        <div className="muted">{l.last_paid_at ? `입금 ${l.last_paid_at}` : "입금 기록 없음"}</div>
                        {l.billing_memo && <div className="muted" title={l.billing_memo}>{l.billing_memo.slice(0, 20)}</div>}
                      </td>
                      <td className="small">
                        <HealthBadge h={health[l.id]} />
                        <div className="muted">{PROVIDER_LABEL[l.tenant_ai_provider] ?? l.tenant_ai_provider}</div>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 4 }}>
                          <button className="btn sm" disabled={busy} onClick={() => confirmPayment(l)}>입금 확인</button>
                          <button className="btn ghost sm" disabled={busy} onClick={() => patch(l.id, { expires_at: extendExpiry(l.expires_at, 1) }, `${l.daycare_name}: 1개월 연장`)}>+1개월</button>
                          <button className="btn ghost sm" disabled={busy} onClick={() => patch(l.id, { expires_at: extendExpiry(l.expires_at, 12) }, `${l.daycare_name}: 1년 연장`)}>+1년</button>
                          {l.status === "suspended" ? (
                            <button className="btn sm" disabled={busy} onClick={() => patch(l.id, { status: "active" }, `${l.daycare_name}: 활성화`)}>활성화</button>
                          ) : (
                            <button className="btn danger sm" disabled={busy}
                              onClick={() => confirm(`${l.daycare_name} 접속을 정지할까요? (미납/해지)`) && patch(l.id, { status: "suspended" }, `${l.daycare_name}: 정지됨`)}>
                              정지
                            </button>
                          )}
                          <button className="btn ghost sm" disabled={busy} onClick={() => ping(l.tenant_supabase_url, l.tenant_supabase_anon_key)}>연결</button>
                          {health[l.id]?.ok && (health[l.id].version ?? 0) < LATEST_SCHEMA && (
                            <button className="btn sm" disabled={busy} onClick={() => upgrade(l)}>DB 업데이트</button>
                          )}
                          <button className="btn ghost sm" onClick={() => {
                            setEditingId(l.id);
                            setForm({
                              slug: l.slug, daycare_name: l.daycare_name, license_key: l.license_key, status: l.status,
                              expires_at: l.expires_at ?? "", tenant_supabase_url: l.tenant_supabase_url,
                              tenant_supabase_anon_key: l.tenant_supabase_anon_key, tenant_ai_provider: l.tenant_ai_provider,
                              monthly_fee: String(l.monthly_fee ?? 0), billing_memo: l.billing_memo ?? "",
                            });
                          }}>수정</button>
                          <button className="btn ghost sm" disabled={busy}
                            onClick={() => confirm(`${l.daycare_name} 라이선스를 삭제할까요?\n(원 Supabase 의 데이터는 삭제되지 않습니다)`) &&
                              run(async () => { await api(`/api/admin/licenses/${l.id}`, { method: "DELETE" }); await reload(); }, "삭제되었습니다.")}>
                            삭제
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <div className="row">
            <h2 style={{ margin: 0 }}>직접 세팅용 <code>tenant_init.sql</code></h2>
            <div className="spacer" />
            <button className="btn" onClick={() => navigator.clipboard.writeText(props.tenantInitSql).then(() => setMsg({ kind: "ok", text: "tenant_init.sql 을 클립보드에 복사했습니다. 원 Supabase > SQL Editor 에 붙여넣고 Run 하세요." }))}>
              원클릭 복사
            </button>
            <button className="btn ghost" onClick={() => setShowSql((v) => !v)}>{showSql ? "접기" : "미리보기"}</button>
          </div>
          <ol className="small muted" style={{ marginTop: 12 }}>
            <li>원장님 명의로 <a href="https://supabase.com/dashboard" target="_blank" rel="noreferrer">Supabase</a> 무료 프로젝트 생성</li>
            <li>SQL Editor 에서 위 SQL 실행 (여러 번 실행해도 안전)</li>
            <li>Project Settings › API 의 <b>Project URL</b> 과 <b>anon public key</b> 를 &quot;직접 등록&quot;에 입력 → 연결 테스트</li>
            <li>원장님께 <code>/slug</code> 주소 전달 → 원장 계정 가입 후 6단계 온보딩 진행</li>
          </ol>
          {showSql && <pre className="sql">{props.tenantInitSql}</pre>}
        </section>
      </main>
    </>
  );
}

function HealthBadge({ h }: { h?: Health }) {
  if (!h) return <span className="muted">미점검</span>;
  if (h.loading) return <span className="muted">점검 중…</span>;
  if (!h.ok) return <span className="badge suspended" title={h.error}>연결 오류</span>;
  const old = (h.version ?? 0) < LATEST_SCHEMA;
  return (
    <>
      <span className={`badge ${old ? "trial" : "active"}`}>v{h.version}{old ? " 업데이트 필요" : ""}</span>
      <div className="muted">원장 {h.linked ? "가입 완료" : h.claimed ? "가입 대기" : "미등록"}</div>
    </>
  );
}
