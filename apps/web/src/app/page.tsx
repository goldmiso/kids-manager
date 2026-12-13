"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export default function Home() {
  const router = useRouter();
  const [slug, setSlug] = useState("");
  return (
    <main className="container narrow" style={{ paddingTop: 80 }}>
      <h1>kids-manager</h1>
      <p className="muted">어린이집 전용 주소로 접속하세요. (예: /hanul)</p>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          const s = slug.trim().toLowerCase();
          if (s) router.push(`/${encodeURIComponent(s)}`);
        }}
      >
        <div className="field">
          <label htmlFor="slug">어린이집 주소</label>
          <input id="slug" type="text" placeholder="hanul" value={slug} onChange={(e) => setSlug(e.target.value)} />
        </div>
        <button className="btn" type="submit">접속하기</button>
      </form>
    </main>
  );
}
