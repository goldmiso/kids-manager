// Supabase·네트워크 오류를 한국어로 (웹 apps/web/src/lib/koError.ts 의 확장용 축약판)
const RULES = [
  [/invalid login credentials|invalid_credentials|invalid_grant/i, "이메일 또는 비밀번호가 맞지 않습니다."],
  [/email not confirmed/i, "이메일 인증이 아직 안 됐습니다. 받은 메일의 확인 링크를 먼저 눌러 주세요."],
  [/rate limit|too many requests/i, "요청이 너무 많습니다. 잠시 후 다시 시도하세요."],
  [/row[- ]level security|permission denied|^42501$/i, "권한이 없습니다. 원장님께 구성원 등록을 확인해 주세요."],
  [/jwt expired|invalid jwt|refresh token|^PGRST30[13]$/i, "로그인이 만료되었습니다. 다시 로그인하세요."],
  [/duplicate key|^23505$/i, "이미 같은 항목이 있습니다."],
  [/schema cache|does not exist|^PGRST20[2-5]$|^42P01$/i, "원 DB 가 최신이 아닙니다. 관리자에게 DB 업데이트를 요청하세요."],
  [/failed to fetch|networkerror|load failed/i, "서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요."],
  [/timeout|timed out|aborted/i, "응답 시간이 초과되었습니다. 잠시 후 다시 시도하세요."],
];

export function koError(e, fallback = "처리 중 오류가 발생했습니다.") {
  const msg = String((e && e.message) || e || "").trim();
  if (/[가-힣]/.test(msg)) return msg;
  const code = e && typeof e.code === "string" ? e.code : "";
  for (const [re, ko] of RULES) if ((code && re.test(code)) || re.test(msg)) return ko;
  return msg ? `${fallback} (${msg.slice(0, 200)})` : fallback;
}
