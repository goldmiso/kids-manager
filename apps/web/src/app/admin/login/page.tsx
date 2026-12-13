"use client";
import { useState } from "react";

export default function AdminLogin() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main className="container narrow" style={{ paddingTop: 80 }}>
      <h1>슈퍼 어드민</h1>
      <p className="muted">라이선스·과금·원 연결 관리 (대표님 전용)</p>
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          const res = await fetch("/api/admin/login", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ password }),
          });
          const j = await res.json().catch(() => ({}));
          setBusy(false);
          if (res.ok) window.location.href = "/admin";
          else setError(j.error ?? "로그인 실패");
        }}
      >
        {error && <div className="alert error">{error}</div>}
        <div className="field">
          <label htmlFor="pw">관리자 비밀번호</label>
          <input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <button className="btn" disabled={busy || !password}>로그인</button>
      </form>
    </main>
  );
}
