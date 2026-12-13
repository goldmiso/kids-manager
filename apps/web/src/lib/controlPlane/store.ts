// [Control Plane] 라이선스 저장소 — 서버 전용 모듈
// 운영: 대표님 Supabase (service_role) / 로컬 개발: .data/control-plane.json
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { DaycareLicense } from "@/lib/license";

export type LicenseInput = Omit<DaycareLicense, "id" | "created_at">;
export type LicensePatch = Partial<LicenseInput>;

export interface LicenseStore {
  readonly kind: "supabase" | "file";
  list(): Promise<DaycareLicense[]>;
  getBySlug(slug: string): Promise<DaycareLicense | null>;
  getByKey(licenseKey: string): Promise<DaycareLicense | null>;
  create(input: LicenseInput): Promise<DaycareLicense>;
  update(id: string, patch: LicensePatch): Promise<DaycareLicense>;
  remove(id: string): Promise<void>;
}

export class DuplicateError extends Error {}
export class NotFoundError extends Error {}

const TABLE = "daycare_licenses";

class SupabaseLicenseStore implements LicenseStore {
  readonly kind = "supabase" as const;
  constructor(private db: SupabaseClient) {}

  private fail(error: { code?: string; message: string }): never {
    if (error.code === "23505") throw new DuplicateError("이미 사용 중인 slug 또는 라이선스 키입니다.");
    throw new Error(`Control Plane 오류: ${error.message}`);
  }
  async list() {
    const { data, error } = await this.db.from(TABLE).select("*").order("created_at", { ascending: false });
    if (error) this.fail(error);
    return (data ?? []) as DaycareLicense[];
  }
  async getBySlug(slug: string) {
    const { data, error } = await this.db.from(TABLE).select("*").eq("slug", slug).maybeSingle();
    if (error) this.fail(error);
    return (data as DaycareLicense) ?? null;
  }
  async getByKey(key: string) {
    const { data, error } = await this.db.from(TABLE).select("*").eq("license_key", key).maybeSingle();
    if (error) this.fail(error);
    return (data as DaycareLicense) ?? null;
  }
  async create(input: LicenseInput) {
    const { data, error } = await this.db.from(TABLE).insert(input).select("*").single();
    if (error) this.fail(error);
    return data as DaycareLicense;
  }
  async update(id: string, patch: LicensePatch) {
    const { data, error } = await this.db.from(TABLE).update(patch).eq("id", id).select("*").maybeSingle();
    if (error) this.fail(error);
    if (!data) throw new NotFoundError("라이선스를 찾을 수 없습니다.");
    return data as DaycareLicense;
  }
  async remove(id: string) {
    const { error } = await this.db.from(TABLE).delete().eq("id", id);
    if (error) this.fail(error);
  }
}

/** 로컬 개발 전용 파일 저장소 (production 에서는 사용 불가) */
export class FileLicenseStore implements LicenseStore {
  readonly kind = "file" as const;
  constructor(private file: string) {}

  private async read(): Promise<DaycareLicense[]> {
    try {
      return JSON.parse(await fs.readFile(this.file, "utf8")) as DaycareLicense[];
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }
  private async write(rows: DaycareLicense[]) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(rows, null, 2), "utf8");
  }
  private assertUnique(rows: DaycareLicense[], row: LicensePatch, selfId?: string) {
    for (const r of rows) {
      if (r.id === selfId) continue;
      if ((row.slug && r.slug === row.slug) || (row.license_key && r.license_key === row.license_key)) {
        throw new DuplicateError("이미 사용 중인 slug 또는 라이선스 키입니다.");
      }
    }
  }
  async list() {
    return (await this.read()).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  async getBySlug(slug: string) {
    return (await this.read()).find((r) => r.slug === slug) ?? null;
  }
  async getByKey(key: string) {
    return (await this.read()).find((r) => r.license_key === key) ?? null;
  }
  async create(input: LicenseInput) {
    const rows = await this.read();
    this.assertUnique(rows, input);
    const row: DaycareLicense = { ...input, id: randomUUID(), created_at: new Date().toISOString() };
    rows.push(row);
    await this.write(rows);
    return row;
  }
  async update(id: string, patch: LicensePatch) {
    const rows = await this.read();
    const i = rows.findIndex((r) => r.id === id);
    if (i < 0) throw new NotFoundError("라이선스를 찾을 수 없습니다.");
    this.assertUnique(rows, patch, id);
    rows[i] = { ...rows[i], ...patch };
    await this.write(rows);
    return rows[i];
  }
  async remove(id: string) {
    await this.write((await this.read()).filter((r) => r.id !== id));
  }
}

let cached: LicenseStore | null = null;

export function getLicenseStore(): LicenseStore {
  if (cached) return cached;
  const url = process.env.CONTROL_PLANE_SUPABASE_URL;
  const key = process.env.CONTROL_PLANE_SERVICE_ROLE_KEY;
  if (url && key) {
    cached = new SupabaseLicenseStore(
      createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }),
    );
  } else if (process.env.NODE_ENV !== "production" || process.env.KM_LOCAL_FILE_STORE === "1") {
    // 로컬 전용: 개발 모드, 또는 로컬 프로덕션 빌드 테스트 시 KM_LOCAL_FILE_STORE=1 명시
    cached = new FileLicenseStore(path.join(process.cwd(), ".data", "control-plane.json"));
  } else {
    throw new Error("CONTROL_PLANE_SUPABASE_URL / CONTROL_PLANE_SERVICE_ROLE_KEY 환경변수가 필요합니다.");
  }
  return cached;
}
