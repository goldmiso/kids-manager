// Supabase(인증·DB·저장소)·네트워크 오류를 화면에 보여줄 한국어 문장으로 바꿉니다.
// 이미 한국어인 문장(우리 SQL·API 가 만든 오류)은 그대로 둡니다.

type ErrLike = { message?: unknown; code?: unknown; status?: unknown; statusCode?: unknown; name?: unknown } | null | undefined;

const HANGUL = /[가-힣]/;

const BY_CODE: Record<string, string> = {
  "42501": "권한이 없습니다. 원 정보·구성원·양식·로고/직인은 원장·원감만 바꿀 수 있습니다.",
  "23505": "이미 같은 항목이 있습니다.",
  "23503": "연결된 항목이 없거나, 다른 데이터가 이 항목을 쓰고 있습니다.",
  "23502": "필수 항목이 비어 있습니다.",
  "23514": "입력값이 허용 범위를 벗어났습니다.",
  "22P02": "입력 형식이 올바르지 않습니다.",
  "22001": "입력한 글자가 너무 깁니다.",
  PGRST301: "로그인이 만료되었습니다. 다시 로그인하세요.",
  PGRST303: "로그인이 만료되었습니다. 다시 로그인하세요.",
  PGRST116: "해당 데이터를 찾을 수 없습니다.",
  PGRST202: "원 DB 가 최신이 아닙니다. 관리자에게 DB 업데이트를 요청하세요.",
  PGRST204: "원 DB 가 최신이 아닙니다. 관리자에게 DB 업데이트를 요청하세요.",
  PGRST205: "원 DB 가 최신이 아닙니다. 관리자에게 DB 업데이트를 요청하세요.",
  "42P01": "원 DB 가 최신이 아닙니다. 관리자에게 DB 업데이트를 요청하세요.",
  "42703": "원 DB 가 최신이 아닙니다. 관리자에게 DB 업데이트를 요청하세요.",
  "42883": "원 DB 가 최신이 아닙니다. 관리자에게 DB 업데이트를 요청하세요.",
  invalid_credentials: "이메일 또는 비밀번호가 맞지 않습니다.",
  email_not_confirmed: "이메일 인증이 아직 안 됐습니다. 받은 메일의 확인 링크를 먼저 눌러 주세요.",
  user_already_exists: "이미 가입된 이메일입니다. 로그인으로 진행하세요.",
  email_exists: "이미 가입된 이메일입니다. 로그인으로 진행하세요.",
  weak_password: "비밀번호가 너무 약합니다. 6자 이상으로, 영문·숫자를 섞어 주세요.",
  signup_disabled: "이 원 DB 는 새 가입이 막혀 있습니다. 원장님께 문의하세요.",
  over_email_send_rate_limit: "메일 발송 한도를 넘었습니다. 잠시 후 다시 시도하세요.",
  over_request_rate_limit: "요청이 너무 많습니다. 잠시 후 다시 시도하세요.",
  session_expired: "로그인이 만료되었습니다. 다시 로그인하세요.",
  email_address_invalid: "이메일 주소 형식이 올바르지 않습니다.",
};

const BY_TEXT: [RegExp, string][] = [
  // 원 DB(tenant_init.sql) 가 직접 내는 오류
  [/only directors can change approved/i, "승인된 글은 원장·원감만 수정·삭제할 수 있습니다."],
  [/only directors can approve/i, "승인·반려는 원장·원감만 할 수 있습니다."],
  [/director already claimed/i, "이 원에는 이미 원장 계정이 등록되어 있습니다. 원장님께 구성원 등록을 요청하세요."],
  [/^login required$/i, "로그인이 필요합니다."],
  [/invalid login credentials/i, BY_CODE.invalid_credentials],
  [/email not confirmed/i, BY_CODE.email_not_confirmed],
  [/already (been )?registered|already exists.*user|user already/i, BY_CODE.user_already_exists],
  [/password should be at least|password.*(weak|short)/i, "비밀번호는 6자 이상이어야 합니다."],
  [/unable to validate email|invalid.*email|email.*invalid/i, BY_CODE.email_address_invalid],
  [/signups? not allowed/i, BY_CODE.signup_disabled],
  [/rate limit|too many requests|only request this after/i, BY_CODE.over_request_rate_limit],
  [/row[- ]level security|permission denied/i, BY_CODE["42501"]],
  [/jwt expired|invalid jwt|refresh token/i, BY_CODE.PGRST301],
  [/duplicate key|resource already exists/i, BY_CODE["23505"]],
  [/payload too large|exceeded the maximum allowed size|entity too large/i, "파일이 너무 큽니다. 더 작은 파일로 올려 주세요."],
  [/mime type .* not supported|invalid mime/i, "지원하지 않는 파일 형식입니다."],
  [/object not found|bucket not found|not found/i, "파일 또는 데이터를 찾을 수 없습니다."],
  [/schema cache|does not exist/i, BY_CODE.PGRST205],
  [/failed to fetch|fetch failed|networkerror|load failed|network request failed/i, "서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요."],
  [/timeout|timed out|aborted/i, "응답 시간이 초과되었습니다. 잠시 후 다시 시도하세요."],
];

export function koError(e: unknown, fallback = "처리 중 오류가 발생했습니다."): string {
  const err = (typeof e === "string" ? { message: e } : e) as ErrLike;
  const msg = typeof err?.message === "string" ? err.message.trim() : "";
  if (msg && HANGUL.test(msg)) return msg;
  const code = typeof err?.code === "string" ? err.code : "";
  if (code && BY_CODE[code]) return BY_CODE[code];
  for (const [re, ko] of BY_TEXT) if (re.test(msg)) return ko;
  return msg ? `${fallback} (${msg.slice(0, 200)})` : fallback;
}
