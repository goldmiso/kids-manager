"use client";
// 원별 Supabase 클라이언트 + 로그인 세션 + 구성원 여부 + 원 프로필/테마 컨텍스트
import { koError } from "@/lib/koError";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { getTenantClient, TENANT_BUCKET } from "@/lib/supabase/tenantClient";
import { getTheme } from "@/lib/themes";
import type { PublicTenantInfo } from "@/lib/license";

export interface StaffMember {
  id: string;
  user_id: string | null;
  name: string;
  role: "director" | "vice_director" | "teacher" | "cook" | null;
  assigned_class: string | null;
  email: string | null;
}

export interface DaycareProfile {
  id: string;
  name: string;
  license_number: string | null;
  business_number: string | null;
  director_name: string | null;
  address: string | null;
  phone: string | null;
  logo_url: string | null;
  seal_url: string | null;
  theme_config: { themeId?: string; extractedColor?: string } | null;
  gemini_api_key: string | null;
}

export type MemberState =
  | "loading" | "signed_out" | "schema_missing" | "unclaimed" | "not_member" | "member" | "error";

interface Ctx {
  info: PublicTenantInfo;
  client: SupabaseClient;
  session: Session | null;
  state: MemberState;
  error: string | null;
  member: StaffMember | null;
  profile: DaycareProfile | null;
  logoUrl: string | null;
  refresh: () => Promise<void>;
}

const TenantCtx = createContext<Ctx | null>(null);

export function useTenant(): Ctx {
  const c = useContext(TenantCtx);
  if (!c) throw new Error("useTenant must be used inside TenantProvider");
  return c;
}

function isMissingSchema(e: { code?: string; message?: string } | null): boolean {
  if (!e) return false;
  return ["PGRST202", "PGRST205", "42883", "42P01"].includes(e.code ?? "") || /schema cache/i.test(e.message ?? "");
}

export function TenantProvider({ info, children }: { info: PublicTenantInfo; children: React.ReactNode }) {
  const client = useMemo(() => getTenantClient(info.slug, info.tenant.url, info.tenant.anonKey), [info]);
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [state, setState] = useState<MemberState>("loading");
  const [error, setError] = useState<string | null>(null);
  const [member, setMember] = useState<StaffMember | null>(null);
  const [profile, setProfile] = useState<DaycareProfile | null>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    client.auth.getSession().then(({ data }) => {
      if (!alive) return;
      setSession(data.session);
      setSessionReady(true);
    }).catch(() => { if (alive) { setSessionReady(true); } });
    const { data: sub } = client.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => { alive = false; sub.subscription.unsubscribe(); };
  }, [client]);

  const refresh = useCallback(async () => {
    setError(null);
    if (!session) {
      setMember(null); setProfile(null); setLogoUrl(null);
      setState("signed_out");
      return;
    }
    try {
      const link = await client.rpc("km_link_my_staff");
      if (link.error) {
        if (isMissingSchema(link.error)) { setState("schema_missing"); return; }
        throw link.error;
      }
      if (!link.data) {
        const st = await client.rpc("km_setup_state");
        setMember(null);
        setState(st.data?.director_claimed ? "not_member" : "unclaimed");
        return;
      }
      const m = await client.from("staff_members").select("*").eq("id", link.data).single();
      if (m.error) throw m.error;
      setMember(m.data as StaffMember);

      const p = await client.from("daycare_profile").select("*").order("updated_at", { ascending: false }).limit(1).maybeSingle();
      if (p.error) throw p.error;
      const prof = (p.data as DaycareProfile) ?? null;
      setProfile(prof);
      if (prof?.logo_url) {
        const s = await client.storage.from(TENANT_BUCKET).createSignedUrl(prof.logo_url, 60 * 60);
        setLogoUrl(s.data?.signedUrl ?? null);
      } else setLogoUrl(null);
      setState("member");
    } catch (e) {
      const err = e as { message?: string };
      setError(koError(e));
      setState("error");
    }
  }, [client, session]);

  useEffect(() => {
    if (sessionReady) void refresh();
  }, [sessionReady, refresh]);

  const theme = getTheme(profile?.theme_config?.themeId);
  const style = { "--primary": theme.primary, "--accent": theme.accent, "--soft": theme.soft } as React.CSSProperties;

  return (
    <TenantCtx.Provider value={{ info, client, session, state, error, member, profile, logoUrl, refresh }}>
      <div style={style}>{children}</div>
    </TenantCtx.Provider>
  );
}
