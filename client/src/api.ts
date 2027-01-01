import type { Role, User } from './types';

// Logins are HttpOnly cookies set by the server (one per portal, so the admin and candidate
// portals can be open in one browser). Page scripts never see them.
export const PORTALS: Role[] = ['admin', 'candidate'];

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

// Told when the server says a portal's login has ended (signed out elsewhere or expired), so
// the page leaves that portal at once instead of carrying on.
let onSignedOut: ((portal: Role) => void) | null = null;
export const setSignedOutHandler = (fn: ((portal: Role) => void) | null) => { onSignedOut = fn; };
const portalOfApiPath = (path: string): Role | null =>
  path.startsWith('/candidate/') ? 'candidate' : path.startsWith('/admin/') || path.startsWith('/files/') ? 'admin' : null;

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      // The server rejects data-changing requests without this header (cross-site protection).
      'X-Requested-With': 'exam-monitor',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    const portal = portalOfApiPath(path);
    if (portal) onSignedOut?.(portal);
  }
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  return data as T;
}

export const api = {
  get: <T>(p: string) => request<T>('GET', p),
  post: <T>(p: string, b: unknown = {}) => request<T>('POST', p, b),
  put: <T>(p: string, b: unknown = {}) => request<T>('PUT', p, b),
  patch: <T>(p: string, b: unknown = {}) => request<T>('PATCH', p, b),
  del: <T>(p: string) => request<T>('DELETE', p),
  /** Who is signed in to a portal in this browser. */
  me: (portal: Role) => request<{ user: User }>('GET', `/auth/me?portal=${portal}`),
  logout: (portal: Role) => request<{ ok: true }>('POST', '/auth/logout', { portal }),
};

// Evidence images are served behind the admin login cookie.
export const fileUrl = (path: string | null | undefined) => (path ? `/api/files/${path}` : '');
