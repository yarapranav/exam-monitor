import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { ApiError, PORTALS, api, setSignedOutHandler } from './api';
import type { Role, User } from './types';

interface AuthCtx {
  /** The signed-in user of the portal this page belongs to (admin pages: the admin; candidate pages: the candidate). */
  user: User | null;
  /** Everyone signed in in this browser, by portal. */
  users: Partial<Record<Role, User>>;
  ready: boolean;
  login: (email: string, password: string) => Promise<User>;
  /** Signs out of the portal this page belongs to only, on the server as well. */
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthCtx>(null!);

// Keys left by earlier versions, which kept login tokens in localStorage.
const OLD_KEYS = ['exam-monitor.token', 'exam-monitor.token.admin', 'exam-monitor.token.candidate', 'exam-monitor.last-portal'];
// Tells other tabs of this browser that a portal signed in or out (no secrets are sent).
const CHANNEL = 'exam-monitor.auth';

export const portalOfPath = (path: string): Role | null =>
  path.startsWith('/admin') ? 'admin' : path.startsWith('/candidate') ? 'candidate' : null;

/** The user signed in to a portal; null if nobody is. Network errors are rethrown. */
async function whoIs(portal: Role): Promise<User | null> {
  try {
    const u = (await api.me(portal)).user;
    return u.role === portal ? u : null;
  } catch (err) {
    if (err instanceof ApiError && err.status < 500) return null;
    throw err;
  }
}

const channel = (): BroadcastChannel | null => {
  try { return new BroadcastChannel(CHANNEL); } catch { return null; }
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [users, setUsers] = useState<Partial<Record<Role, User>>>({});
  const [ready, setReady] = useState(false);
  // Opened and closed with the effect below, so a remount (React's development double mount)
  // never leaves a closed channel in use.
  const bcRef = useRef<BroadcastChannel | null>(null);
  const announce = useCallback((portal: Role) => {
    try { bcRef.current?.postMessage(portal); } catch { /* other tabs catch up on their next request */ }
  }, []);

  const put = useCallback((portal: Role, user: User | null) => {
    setUsers((prev) => {
      const next = { ...prev };
      if (user) next[portal] = user;
      else delete next[portal];
      return next;
    });
  }, []);

  const refresh = useCallback(async (portal: Role) => {
    try {
      put(portal, await whoIs(portal));
    } catch {
      put(portal, null); // server unreachable
    }
  }, [put]);

  useEffect(() => {
    let cancelled = false;
    try { OLD_KEYS.forEach((k) => localStorage.removeItem(k)); } catch { /* storage unavailable */ }
    void Promise.all(PORTALS.map(refresh)).then(() => { if (!cancelled) setReady(true); });
    // Ask the server again whenever the page may be out of date: shown again from the
    // back/forward history, moved through with Back/Forward, or returned to from another tab.
    // Only a clear "not signed in" signs the page out; a network error changes nothing.
    const recheck = () => {
      for (const p of PORTALS) void whoIs(p).then((u) => { if (!cancelled && !u) put(p, null); }).catch(() => {});
    };
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) recheck(); };
    const onVisible = () => { if (document.visibilityState === 'visible') recheck(); };
    window.addEventListener('pageshow', onShow);
    window.addEventListener('popstate', recheck);
    document.addEventListener('visibilitychange', onVisible);
    setSignedOutHandler((p) => { if (!cancelled) put(p, null); });
    const onMessage = (e: MessageEvent) => {
      if (PORTALS.includes(e.data)) void refresh(e.data);
    };
    const bc = channel();
    bcRef.current = bc;
    bc?.addEventListener('message', onMessage);
    return () => {
      cancelled = true;
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener('popstate', recheck);
      document.removeEventListener('visibilitychange', onVisible);
      setSignedOutHandler(null);
      bc?.removeEventListener('message', onMessage);
      bc?.close();
      if (bcRef.current === bc) bcRef.current = null;
    };
  }, [refresh, put]);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api.post<{ user: User }>('/auth/login', { email, password });
    put(r.user.role, r.user);
    announce(r.user.role);
    return r.user;
  }, [put, announce]);

  const portal = portalOfPath(pathname);

  const logout = useCallback(async () => {
    const p = portal ?? (users.admin ? 'admin' : users.candidate ? 'candidate' : null);
    if (!p) return;
    try { await api.logout(p); } catch { /* the cookie expires on its own */ }
    put(p, null);
    announce(p);
  }, [portal, users, put, announce]);

  const user = portal ? users[portal] ?? null : users.admin ?? users.candidate ?? null;

  return <Ctx.Provider value={{ user, users, ready, login, logout }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
