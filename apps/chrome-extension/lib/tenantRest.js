// 원 Supabase REST 최소 클라이언트 (번들러 없이 동작)
// 모든 업무 데이터는 이 클라이언트로 "원장님 DB" 에만 직접 저장됩니다.

export class TenantRest {
  /**
   * @param {{url:string, anonKey:string, session?:object|null, onSession?:(s:object|null)=>void, fetchImpl?:typeof fetch, now?:()=>number}} o
   */
  constructor(o) {
    this.url = o.url.replace(/\/+$/, "");
    this.anonKey = o.anonKey;
    this.session = o.session ?? null;
    this.onSession = o.onSession ?? (() => {});
    this.fetch = o.fetchImpl ?? ((...a) => fetch(...a));
    this.now = o.now ?? (() => Date.now());
  }

  async #json(res) {
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (!res.ok) {
      const msg = body?.error_description || body?.msg || body?.message || body?.error || `HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      err.code = body?.code;
      throw err;
    }
    return body;
  }

  #setSession(data) {
    this.session = data
      ? {
          access_token: data.access_token,
          refresh_token: data.refresh_token,
          expires_at: data.expires_at ?? Math.floor(this.now() / 1000) + (data.expires_in ?? 3600),
          email: data.user?.email ?? this.session?.email ?? null,
        }
      : null;
    this.onSession(this.session);
  }

  async signIn(email, password) {
    const res = await this.fetch(`${this.url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: this.anonKey, "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    this.#setSession(await this.#json(res));
    return this.session;
  }

  async signOut() {
    if (this.session) {
      await this.fetch(`${this.url}/auth/v1/logout`, { method: "POST", headers: this.#headers() }).catch(() => {});
    }
    this.#setSession(null);
  }

  async ensureFresh() {
    if (!this.session) throw Object.assign(new Error("로그인이 필요합니다."), { status: 401 });
    if (this.session.expires_at - 60 > this.now() / 1000) return;
    const res = await this.fetch(`${this.url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: this.anonKey, "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: this.session.refresh_token }),
    });
    try {
      this.#setSession(await this.#json(res));
    } catch (e) {
      this.#setSession(null);
      throw Object.assign(new Error("로그인이 만료되었습니다. 다시 로그인하세요."), { status: 401, cause: e });
    }
  }

  #headers(extra = {}) {
    return {
      apikey: this.anonKey,
      authorization: `Bearer ${this.session?.access_token ?? this.anonKey}`,
      "content-type": "application/json",
      ...extra,
    };
  }

  async rpc(fn, args = {}) {
    await this.ensureFresh();
    const res = await this.fetch(`${this.url}/rest/v1/rpc/${fn}`, { method: "POST", headers: this.#headers(), body: JSON.stringify(args) });
    return this.#json(res);
  }

  async select(table, query) {
    await this.ensureFresh();
    const res = await this.fetch(`${this.url}/rest/v1/${table}?${query}`, { headers: this.#headers() });
    return this.#json(res);
  }

  /** 중복(onConflict) 행은 건너뛰고 새로 들어간 행만 반환 */
  async insertIgnoreDuplicates(table, rows, onConflict) {
    await this.ensureFresh();
    const res = await this.fetch(`${this.url}/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflict)}&select=id`, {
      method: "POST",
      headers: this.#headers({ prefer: "resolution=ignore-duplicates,return=representation" }),
      body: JSON.stringify(rows),
    });
    return this.#json(res);
  }
}
