import { getLicenseStore } from "@/lib/controlPlane/store";
import { TENANT_INIT_SQL } from "@/generated/tenantInitSql";
import { todayKst } from "@/lib/license";
import AdminDashboard from "./AdminDashboard";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const store = getLicenseStore();
  const licenses = await store.list();
  return (
    <AdminDashboard initialLicenses={licenses} storeKind={store.kind} tenantInitSql={TENANT_INIT_SQL} today={todayKst()} />
  );
}
