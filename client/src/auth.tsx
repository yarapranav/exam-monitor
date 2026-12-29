import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { ApiError, PORTALS, api, getToken, setToken, tokenKey } from './api';
import type { Role, User } from './types';

interface AuthCtx {
  /** The signed-in user of the portal this page belongs to (admin pages: the admin; candidate pages: the candidate). */
  user: User | null;
  /** Everyone signed in in this browser, by portal. */
  users: Partial<Record<Role, User>>;
  ready: boolean;
  login: (email: string, password: string) => Promise<User>;
  /** Signs out of the portal this page belongs to only. */
  logout: () => void;
}

const Ctx = createContext<AuthCtx>(null!);

const LEGACY_KEY = 'exam-monitor.token'; // one shared login, before admin and candidate were separated
const LAST_KEY = 'exam-monitor.last-portal';

export const portalOfPath = (path: string): Role | null =>
  path.startsWith('/admin') ? 'admin' : path.startsWith('/candidate') ? 'candidate' : null;

const lastPortal = (): Role | null => {
  try {
    const v = localStorage.getItem(LAST_KEY);
    return v === 'admin' || v === 'candidate' ? v : null;
  } catch { return null; }
};

/** The user a token belongs to; null if the server rejects it. Network errors are rethrown. */
async function whoIs(token: string): Promise<User | null> {
  try {
    return (await api.me(token)).user;
  } catch (err) {
    if (err instanceof ApiError && err.status < 500) return null;
    throw err;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [users, setUsers] = useState<Partial<Record<Role, User>>>({});
  const [ready, setReady] = useState(false);

  const put = useCallback((portal: Role, user: User | null) => {
    setUsers((prev) => {
      const next = { ...prev };
      if (user) next[portal] = user;
      else delete next[portal];
      return next;
    });
  }, []);

  /** Re-reads one portal's stored login (on start, and when another tab changes it). */
  const refresh = useCallback(async (portal: Role) => {
    const token = getToken(portal);
    if (!token) return put(portal, null);
    try {
      const u = await whoIs(token);
      if (u?.role === portal) return put(portal, u);
      setToken(portal, null);
      put(portal, null);
    } catch {
      put(portal, null); // server unreachable: keep the token for the next attempt
    }
  }, [put]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const legacy = localStorage.getItem(LEGACY_KEY);
        if (legacy) {
          const u = await whoIs(legacy).catch(() => null);
          if (u && !getToken(u.role)) setToken(u.role, legacy);
          localStorage.removeItem(LEGACY_KEY);
        }
      } catch { /* storage unavailable */ }
      await Promise.all(PORTALS.map(refresh));
      if (!cancelled) setReady(true);
    })();
    const onStorage = (e: StorageEvent) => {
      const portal = PORTALS.find((p) => e.key === tokenKey(p));
      if (portal) void refresh(portal);
    };
    window.addEventListener('storage', onStorage);
    return () => {
      cancelled = true;
      window.removeEventListener('storage', onStorage);
    };
  }, [refresh]);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api.post<{ token: string; user: User }>('/auth/login', { email, password });
    setToken(r.user.role, r.token);
    try { localStorage.setItem(LAST_KEY, r.user.role); } catch { /* ignore */ }
    put(r.user.role, r.user);
    return r.user;
  }, [put]);

  const portal = portalOfPath(pathname);

  const logout = useCallback(() => {
    const p = portal ?? lastPortal();
    if (!p) return;
    setToken(p, null);
    put(p, null);
  }, [portal, put]);

  const user = portal
    ? users[portal] ?? null
    : users[lastPortal() ?? 'admin'] ?? users.admin ?? users.candidate ?? null;

  return <Ctx.Provider value={{ user, users, ready, login, logout }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
