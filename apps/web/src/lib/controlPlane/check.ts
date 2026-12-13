// slug / license_key 로 라이선스를 조회하고 접속 허용 여부를 판정 (서버 전용)
import { getLicenseStore } from "./store";
import { evaluateLicense, type LicenseDecision } from "@/lib/license";

export async function checkLicenseBySlug(slug: string): Promise<LicenseDecision> {
  const lic = await getLicenseStore().getBySlug(slug.toLowerCase());
  return evaluateLicense(lic);
}

export async function checkLicenseByKey(key: string): Promise<LicenseDecision> {
  const lic = await getLicenseStore().getByKey(key.trim());
  return evaluateLicense(lic);
}
