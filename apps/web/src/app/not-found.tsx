import Link from "next/link";

export default function NotFound() {
  return (
    <main className="blocked">
      <div className="card" style={{ maxWidth: 420 }}>
        <h1 style={{ fontSize: "1.3rem" }}>등록되지 않은 주소입니다</h1>
        <p className="muted">어린이집 접속 주소를 다시 확인해 주세요.</p>
        <Link className="btn" href="/">처음으로</Link>
      </div>
    </main>
  );
}
