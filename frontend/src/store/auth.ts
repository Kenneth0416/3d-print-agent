import { create } from 'zustand';
import { platform } from '../api';
import { onTokenChange, setAccessToken } from '../api/http';
import type { LoginResponse, Me, Role } from '../api/platformTypes';

interface AuthState {
  user: Me | null;
  status: 'unknown' | 'anon' | 'authed';
  /** Restores the session from the `forma_rt` refresh cookie (also how OAuth sign-ins land). */
  init(): Promise<void>;
  login(email: string, password: string): Promise<void>;
  register(input: { email: string; password: string; handle: string; displayName?: string }): Promise<void>;
  logout(): Promise<void>;
  /** Forgets the local session without calling the server (e.g. after a password reset). */
  clear(): void;
  setUser(u: Me): void;
  /** Re-reads /api/me (e.g. after verifying the email). */
  reloadMe(): Promise<void>;
}

let timer: ReturnType<typeof setTimeout> | null = null;

/** Refreshes a minute before the access token expires so requests rarely hit a 401. */
function schedule(r: LoginResponse) {
  if (timer) clearTimeout(timer);
  const ms = Math.max(30, (r.expiresIn || 900) - 60) * 1000;
  timer = setTimeout(async () => {
    try {
      const n = await platform.refresh();
      if (n) accept(n);
      else useAuth.getState().clear();
    } catch {
      /* offline: the 401 handler in http.ts retries later */
    }
  }, ms);
}

function accept(r: LoginResponse) {
  setAccessToken(r.accessToken);
  useAuth.setState({ user: r.user, status: 'authed' });
  schedule(r);
}

export const canModerate = (role: Role | undefined) => role === 'moderator' || role === 'admin';

export const useAuth = create<AuthState>((set, get) => ({
  user: null,
  status: 'unknown',
  async init() {
    if (get().status !== 'unknown') return;
    try {
      const r = await platform.refresh();
      if (r) accept(r);
      else set({ status: 'anon' });
    } catch {
      set({ status: 'anon' });
    }
  },
  async login(email, password) {
    accept(await platform.login({ email, password }));
  },
  async register(input) {
    accept(await platform.register(input));
  },
  async logout() {
    await platform.logout().catch(() => undefined);
    get().clear();
  },
  clear() {
    if (timer) clearTimeout(timer);
    timer = null;
    setAccessToken(null);
    set({ user: null, status: 'anon' });
  },
  setUser: (user) => set({ user }),
  async reloadMe() {
    if (get().status !== 'authed') return;
    const u = await platform.me().catch(() => null);
    if (u) set({ user: u });
  },
}));

// When http.ts's 401 handler fails to refresh, the session is gone: reflect that in the UI.
onTokenChange((t) => {
  if (!t && useAuth.getState().status === 'authed') {
    if (timer) clearTimeout(timer);
    timer = null;
    useAuth.setState({ user: null, status: 'anon' });
  }
});
