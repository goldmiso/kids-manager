"use client";
// 원 Supabase Auth 로그인 / 원장 최초 등록 / 구성원 확인
import { koError } from "@/lib/koError";
import { useState } from "react";
import { useTenant } from "./TenantProvider";

export default function AuthGate({ children }: { children: React.ReactNode }) {
  const t = useTenant();
  const { state, client, info } = t;

  if (state === "loading") return <div className="card muted">원 데이터베이스에 연결 중…</div>;
  if (state === "member") return <>{children}</>;

  if (state === "schema_missing") {
    return (
      <div className="card">
        <h2>원 데이터베이스 초기화가 필요합니다</h2>
        <p>이 원의 Supabase 프로젝트에 <code>tenant_init.sql</code> 이 아직 실행되지 않았습니다. 관리자에게 문의하세요.</p>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div className="card">
        <div className="alert error">원 데이터베이스 연결 오류: {t.error}</div>
        <button className="btn" onClick={() => t.refresh()}>다시 시도</button>
      </div>
    );
  }
  if (state === "unclaimed") return <ClaimDirector />;
  if (state === "not_member") {
    return (
      <div className="card">
        <h2>{info.daycareName} 구성원으로 등록되지 않은 계정입니다</h2>
        <p>원장님께 <b>{t.session?.user.email}</b> 이메일로 교사 등록(온보딩 4단계)을 요청한 뒤 다시 로그인하세요.</p>
        <div className="row">
          <button className="btn" onClick={() => t.refresh()}>다시 확인</button>
          <button className="btn ghost" onClick={() => client.auth.signOut()}>로그아웃</button>
        </div>
      </div>
    );
  }
  return <SignIn />;
}

function SignIn() {
  const { client, info } = useTenant();
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "error" | "ok"; text: string } | null>(null);

  return (
    <form
      className="card"
      style={{ maxWidth: 420, margin: "40px auto" }}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        const r = mode === "in"
          ? await client.auth.signInWithPassword({ email, password })
          : await client.auth.signUp({ email, password, options: { emailRedirectTo: window.location.href } });
        setBusy(false);
        if (r.error) setMsg({ kind: "error", text: koError(r.error) });
        else if (mode === "up" && !r.data.session) setMsg({ kind: "ok", text: "확인 메일을 보냈습니다. 메일의 링크를 누른 뒤 로그인하세요." });
      }}
    >
      <h2>{info.daycareName}</h2>
      <p className="muted small">이 원 전용 데이터베이스 계정으로 {mode === "in" ? "로그인" : "가입"}합니다.</p>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
      <div className="field">
        <label htmlFor="em">이메일</label>
        <input id="em" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
      </div>
      <div className="field">
        <label htmlFor="pw">비밀번호</label>
        <input id="pw" type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)}
          autoComplete={mode === "in" ? "current-password" : "new-password"} />
      </div>
      <div className="row">
        <button className="btn" disabled={busy}>{mode === "in" ? "로그인" : "가입하기"}</button>
        <button type="button" className="btn ghost" onClick={() => setMode(mode === "in" ? "up" : "in")}>
          {mode === "in" ? "처음이신가요? 가입" : "로그인으로"}
        </button>
      </div>
    </form>
  );
}

function ClaimDirector() {
  const { client, refresh, info } = useTenant();
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="card" style={{ maxWidth: 460, margin: "40px auto" }}>
      <h2>원장님 계정 등록</h2>
      <p className="small muted">{info.daycareName} 데이터베이스에 아직 원장님이 등록되지 않았습니다. 지금 로그인한 계정을 원장으로 등록합니다. (최초 1회)</p>
      {err && <div className="alert error">{err}</div>}
      <div className="field">
        <label htmlFor="dn">원장님 성함</label>
        <input id="dn" type="text" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <button className="btn" disabled={!name.trim()} onClick={async () => {
        const r = await client.rpc("km_claim_director", { p_name: name.trim() });
        if (r.error) setErr(koError(r.error));
        else await refresh();
      }}>원장으로 등록</button>
    </div>
  );
}
