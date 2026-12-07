import { ApiError, ERROR_MESSAGES, type ApiErrorBody, type AuthResult } from './platformTypes';

/** Access token lives in memory only; the refresh token is an httpOnly cookie set by platform. */
let accessToken: string | null = null;
let refreshing: Promise<string | null> | null = null;
let refreshFn: (() => Promise<AuthResult | null>) | null = null;
const tokenListeners = new Set<(t: string | null) => void>();

export function setAccessToken(t: string | null) {
  accessToken = t;
  tokenListeners.forEach((fn) => fn(t));
}
export function getAccessToken() {
  return accessToken;
}
export function onTokenChange(fn: (t: string | null) => void) {
  tokenListeners.add(fn);
  return () => tokenListeners.delete(fn);
}
export function setRefreshHandler(fn: () => Promise<AuthResult | null>) {
  refreshFn = fn;
}

async function tryRefresh(): Promise<string | null> {
  if (!refreshFn) return null;
  refreshing ??= refreshFn()
    .then((r) => {
      setAccessToken(r?.accessToken ?? null);
      return r?.accessToken ?? null;
    })
    .catch(() => {
      setAccessToken(null);
      return null;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export interface RequestOpts {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  raw?: boolean;
  auth?: boolean;
}

export async function request<T>(path: string, opts: RequestOpts = {}, retried = false): Promise<T> {
  const url = new URL(path, location.origin);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  const headers: Record<string, string> = {};
  const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
  if (opts.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  if (accessToken && opts.auth !== false) headers.Authorization = `Bearer ${accessToken}`;
  let res: Response;
  try {
    res = await fetch(url.pathname + url.search, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body === undefined ? undefined : isForm ? (opts.body as FormData) : JSON.stringify(opts.body),
      credentials: 'include',
    });
  } catch {
    throw new ApiError(0, 'network', '网络连接失败，请检查服务是否运行');
  }
  if (res.status === 401 && !retried && opts.auth !== false && refreshFn) {
    const t = await tryRefresh();
    if (t) return request<T>(path, opts, true);
  }
  if (!res.ok) {
    let code = 'http_' + res.status;
    let message = res.statusText || '请求失败';
    let details: unknown;
    try {
      const b = (await res.json()) as ApiErrorBody;
      if (b?.error) ({ code, message, details } = b.error);
    } catch {
      /* not json */
    }
    // Contract codes get Chinese text; anything else keeps the server's message.
    throw new ApiError(res.status, code, ERROR_MESSAGES[code] ?? message, details);
  }
  if (opts.raw) return res as unknown as T;
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('json') ? res.json() : res.text()) as Promise<T>;
}
