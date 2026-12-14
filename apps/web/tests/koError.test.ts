import { describe, expect, it } from "vitest";
import { koError } from "@/lib/koError";

describe("koError: 오류를 한국어로", () => {
  it("Supabase 인증 오류", () => {
    expect(koError({ message: "Invalid login credentials", status: 400 })).toBe("이메일 또는 비밀번호가 맞지 않습니다.");
    expect(koError({ message: "Email not confirmed" })).toContain("이메일 인증");
    expect(koError({ message: "User already registered" })).toContain("이미 가입된");
    expect(koError({ message: "x", code: "weak_password" })).toContain("비밀번호");
  });
  it("DB·저장소 오류 (교사가 원장 전용 항목을 저장할 때 포함)", () => {
    expect(koError({ message: 'new row violates row-level security policy for table "doc_templates"', code: "42501" })).toContain("원장·원감만");
    expect(koError({ message: "new row violates row-level security policy" })).toContain("권한이 없습니다");
    expect(koError({ message: "duplicate key value violates unique constraint", code: "23505" })).toBe("이미 같은 항목이 있습니다.");
    expect(koError({ message: "The object exceeded the maximum allowed size" })).toContain("파일이 너무 큽니다");
    expect(koError({ message: "JWT expired", code: "PGRST301" })).toContain("로그인이 만료");
  });
  it("원 DB 트리거 오류", () => {
    expect(koError({ message: "only directors can approve content" })).toBe("승인·반려는 원장·원감만 할 수 있습니다.");
    expect(koError({ message: "only directors can change approved content" })).toContain("승인된 글은");
    expect(koError({ message: "director already claimed" })).toContain("이미 원장");
  });
  it("네트워크·한국어·알 수 없는 오류", () => {
    expect(koError(new TypeError("Failed to fetch"))).toContain("인터넷 연결");
    expect(koError(new Error("아동 이름을 입력하세요."))).toBe("아동 이름을 입력하세요.");
    expect(koError({ message: "weird thing" })).toBe("처리 중 오류가 발생했습니다. (weird thing)");
    expect(koError(null)).toBe("처리 중 오류가 발생했습니다.");
  });
});
