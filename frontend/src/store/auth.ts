import { create } from 'zustand';
import { platform } from '../api';
import { setAccessToken } from '../api/http';
import type { User } from '../api/platformTypes';

interface AuthState {
  user: User | null;
  status: 'unknown' | 'anon' | 'authed';
  /** Restores the session from the refresh cookie (or mock storage). */
  init(): Promise<void>;
  login(email: string, password: string): Promise<void>;
  register(email: string, password: string, handle: string): Promise<void>;
  logout(): Promise<void>;
  setUser(u: User): void;
}

export const useAuth = create<AuthState>((set, get) => ({
  user: null,
  status: 'unknown',
  async init() {
    if (get().status !== 'unknown') return;
    try {
      const r = await platform.refresh();
      if (r) {
        setAccessToken(r.accessToken);
        set({ user: r.user, status: 'authed' });
      } else set({ status: 'anon' });
    } catch {
      set({ status: 'anon' });
    }
  },
  async login(email, password) {
    const r = await platform.login({ email, password });
    setAccessToken(r.accessToken);
    set({ user: r.user, status: 'authed' });
  },
  async register(email, password, handle) {
    const r = await platform.register({ email, password, handle });
    setAccessToken(r.accessToken);
    set({ user: r.user, status: 'authed' });
  },
  async logout() {
    await platform.logout().catch(() => undefined);
    setAccessToken(null);
    set({ user: null, status: 'anon' });
  },
  setUser: (user) => set({ user }),
}));
