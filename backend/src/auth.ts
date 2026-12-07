import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export type User = { id: string; handle?: string; role?: string; token?: string; /** token expiry, epoch seconds */ exp?: number };

export class AuthError extends Error {
  constructor(
    public statusCode: 401 | 403 | 404,
    message: string,
  ) {
    super(message);
  }
}

export interface Auth {
  /** Verify the bearer token. Throws AuthError(401). */
  authenticate(token: string | undefined): Promise<User>;
  /** Check that the user may edit the work. Throws AuthError(403/404). */
  authorizeWork(user: User, workId: string): Promise<void>;
}

/** FORMA_AUTH=off: everyone is "dev" and owns everything. */
export class DevAuth implements Auth {
  async authenticate(): Promise<User> {
    return { id: "dev", handle: "dev", role: "admin" };
  }
  async authorizeWork(): Promise<void> {}
}

/**
 * Platform auth: ES256 access JWTs verified against platform's JWKS; work access checked by
 * calling platform GET /api/works/:id with the user's bearer token (200 = can edit).
 */
export class PlatformAuth implements Auth {
  private jwks: JWTVerifyGetKey;
  private cache = new Map<string, { ok: boolean; at: number }>();

  constructor(
    private platformUrl: string,
    private opts: { issuer: string; audience: string; cacheMs?: number; timeoutMs?: number; jwks?: JWTVerifyGetKey; fetch?: typeof fetch },
  ) {
    this.platformUrl = platformUrl.replace(/\/+$/, "");
    this.jwks = opts.jwks ?? createRemoteJWKSet(new URL(`${this.platformUrl}/.well-known/jwks.json`));
  }

  async authenticate(token: string | undefined): Promise<User> {
    if (!token) throw new AuthError(401, "missing bearer token");
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.opts.issuer,
        audience: this.opts.audience,
        algorithms: ["ES256"],
      });
      if (!payload.sub) throw new Error("token has no sub");
      return {
        id: payload.sub,
        handle: typeof payload.handle === "string" ? payload.handle : undefined,
        role: typeof payload.role === "string" ? payload.role : undefined,
        token,
        exp: payload.exp,
      };
    } catch (e) {
      throw new AuthError(401, `invalid token: ${(e as Error).message}`);
    }
  }

  async authorizeWork(user: User, workId: string): Promise<void> {
    const key = `${user.id}:${workId}`;
    const hit = this.cache.get(key);
    const ttl = this.opts.cacheMs ?? 60_000;
    if (hit && Date.now() - hit.at < ttl) {
      if (!hit.ok) throw new AuthError(404, "work not found");
      return;
    }
    const f = this.opts.fetch ?? fetch;
    let res: Response;
    try {
      res = await f(`${this.platformUrl}/api/works/${encodeURIComponent(workId)}`, {
        headers: { authorization: `Bearer ${user.token}` },
        redirect: "error", // never carry the user's token anywhere but the configured platform
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 5000),
      });
    } catch (e) {
      throw Object.assign(new Error(`platform unreachable: ${(e as Error).message}`), { statusCode: 502 });
    }
    let ok: boolean;
    if (res.status === 200) {
      const body = (await res.json().catch(() => ({}))) as { canEdit?: boolean; deletedAt?: string | null };
      // works in the owner's trash are still returned (200) but cannot take new versions
      ok = body.canEdit !== false && !body.deletedAt;
    } else if (res.status === 401) {
      throw new AuthError(401, "platform rejected the token");
    } else if (res.status === 403 || res.status === 404) {
      ok = false;
    } else {
      // platform error (5xx, 429, ...): not an answer about access, so do not cache it as "not found"
      throw Object.assign(new Error(`platform returned HTTP ${res.status} for the work access check`), { statusCode: 502 });
    }
    if (this.cache.size >= 10_000) {
      const now = Date.now();
      for (const [k, v] of this.cache) if (now - v.at >= ttl) this.cache.delete(k);
      if (this.cache.size >= 10_000) this.cache.clear();
    }
    this.cache.set(key, { ok, at: Date.now() });
    if (!ok) throw new AuthError(404, "work not found");
  }
}

export function bearerFrom(header: string | undefined, query: unknown): string | undefined {
  if (header?.startsWith("Bearer ")) return header.slice(7).trim();
  const q = query as { access_token?: string } | undefined;
  return q?.access_token || undefined;
}
