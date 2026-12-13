// 교사 CSV 파서 (엑셀 저장 CSV: UTF-8 BOM, 따옴표, 한글 헤더 지원)

export type StaffRole = "director" | "vice_director" | "teacher" | "cook";

export interface StaffRow {
  name: string;
  role: StaffRole;
  assigned_class: string | null;
  email: string | null;
}

export interface StaffParseResult {
  rows: StaffRow[];
  errors: string[];
}

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  return rows;
}

const ROLE_MAP: Record<string, StaffRole> = {
  director: "director", 원장: "director",
  vice_director: "vice_director", 원감: "vice_director", 주임: "vice_director", 주임교사: "vice_director",
  teacher: "teacher", 교사: "teacher", 담임: "teacher", 보육교사: "teacher", 보조교사: "teacher",
  cook: "cook", 조리사: "cook", 조리원: "cook", 취사부: "cook",
};

const HEADER_ALIASES: Record<keyof StaffRow, string[]> = {
  name: ["name", "이름", "성명", "교사명"],
  role: ["role", "역할", "직책", "직위"],
  assigned_class: ["assigned_class", "class", "반", "담당반", "배정반"],
  email: ["email", "이메일", "메일"],
};

export const STAFF_CSV_EXAMPLE = "이름,역할,반,이메일\n김하늘,원장,,director@example.com\n이바다,교사,햇살반,\n박숲,조리사,,\n";

export function parseStaffCsv(text: string): StaffParseResult {
  const table = parseCsv(text);
  const errors: string[] = [];
  if (table.length === 0) return { rows: [], errors: ["CSV 내용이 비어 있습니다."] };
  const header = table[0].map((h) => h.trim().toLowerCase());
  const idx = {} as Record<keyof StaffRow, number>;
  for (const [field, aliases] of Object.entries(HEADER_ALIASES) as [keyof StaffRow, string[]][]) {
    idx[field] = header.findIndex((h) => aliases.includes(h));
  }
  if (idx.name < 0) return { rows: [], errors: ["헤더에 '이름'(name) 열이 필요합니다."] };

  const rows: StaffRow[] = [];
  table.slice(1).forEach((cols, i) => {
    const line = i + 2;
    const get = (f: keyof StaffRow) => (idx[f] >= 0 ? (cols[idx[f]] ?? "").trim() : "");
    const name = get("name");
    if (!name) { errors.push(`${line}행: 이름이 비어 있습니다.`); return; }
    const roleRaw = get("role");
    const role = roleRaw ? ROLE_MAP[roleRaw.toLowerCase()] ?? ROLE_MAP[roleRaw] : "teacher";
    if (!role) { errors.push(`${line}행: 알 수 없는 역할 '${roleRaw}' (원장/원감/교사/조리사)`); return; }
    const email = get("email");
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { errors.push(`${line}행: 이메일 형식 오류 '${email}'`); return; }
    rows.push({ name, role, assigned_class: get("assigned_class") || null, email: email ? email.toLowerCase() : null });
  });
  return { rows, errors };
}
