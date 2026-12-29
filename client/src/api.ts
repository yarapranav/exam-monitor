import type { Role, User } from './types';

// Admin and candidate logins are stored separately, so both portals can be open
// in one browser (e.g. the admin watching while testing as a candidate) without
// one sign-in replacing the other.
export const PORTALS: Role[] = ['admin', 'candidate'];
export const tokenKey = (portal: Role) => `exam-monitor.token.${portal}`;

export function getToken(portal: Role): string | null {
  try { return localStorage.getItem(tokenKey(portal)); } catch { return null; }
}

export function setToken(portal: Role, token: string | null) {
  try {
    if (token) localStorage.setItem(tokenKey(portal), token);
    else localStorage.removeItem(tokenKey(portal));
  } catch { /* storage unavailable: session lasts until reload */ }
}

/** Which login an API call is made with, from the API area it calls. */
const portalOfApi = (path: string): Role | null =>
  path.startsWith('/admin') || path.startsWith('/files') ? 'admin' : path.startsWith('/candidate') ? 'candidate' : null;

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

async function request<T>(method: string, path: string, body?: unknown, explicitToken?: string): Promise<T> {
  const portal = portalOfApi(path);
  const token = explicitToken ?? (portal ? getToken(portal) : null);
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  return data as T;
}

export const api = {
  get: <T>(p: string) => request<T>('GET', p),
  post: <T>(p: string, b: unknown = {}) => request<T>('POST', p, b),
  put: <T>(p: string, b: unknown = {}) => request<T>('PUT', p, b),
  patch: <T>(p: string, b: unknown = {}) => request<T>('PATCH', p, b),
  del: <T>(p: string) => request<T>('DELETE', p),
  /** Who a stored token belongs to. */
  me: (token: string) => request<{ user: User }>('GET', '/auth/me', undefined, token),
};

// Evidence images are served behind admin auth; <img> can't send headers.
export const fileUrl = (path: string | null | undefined) =>
  path ? `/api/files/${path}?token=${encodeURIComponent(getToken('admin') || '')}` : '';
