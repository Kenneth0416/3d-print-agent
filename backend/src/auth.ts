import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export type User = { id: string; handle?: string; role?: string; token?: string };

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
    private opts: { issuer: string; audience: string; cacheMs?: number; jwks?: JWTVerifyGetKey; fetch?: typeof fetch },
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
      });
    } catch (e) {
      throw Object.assign(new Error(`platform unreachable: ${(e as Error).message}`), { statusCode: 502 });
    }
    let ok = res.status === 200;
    if (ok) {
      const body = (await res.json().catch(() => ({}))) as { canEdit?: boolean };
      if (body.canEdit === false) ok = false;
    } else if (res.status === 401) {
      throw new AuthError(401, "platform rejected the token");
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
