export const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId?: string) { super(message); }
}

// Access token lives in memory only. The refresh token is kept in sessionStorage for this sandbox;
// a production build should move it to an httpOnly cookie behind a same-site proxy (documented trade-off).
let accessToken: string | null = null;
const RT = 'ss_refresh';

export const isSignedIn = () => accessToken !== null || (typeof window !== 'undefined' && !!sessionStorage.getItem(RT));
export function setSession(a: string | null, r?: string | null) {
  accessToken = a;
  if (typeof window === 'undefined') return;
  if (r) sessionStorage.setItem(RT, r); else if (a === null) sessionStorage.removeItem(RT);
}

async function refresh(): Promise<boolean> {
  const rt = typeof window !== 'undefined' ? sessionStorage.getItem(RT) : null;
  if (!rt) return false;
  const res = await fetch(`${API}/api/v1/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: rt }) });
  if (!res.ok) { setSession(null); return false; }
  const j = await res.json();
  setSession(j.accessToken, j.refreshToken);
  return true;
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown; auth?: boolean } = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  if (init.json !== undefined) headers['content-type'] = 'application/json';
  if (init.auth && !accessToken) await refresh();
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  const res = await fetch(`${API}/api/v1${path}`, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  if (res.status === 401 && init.auth && !retried && (await refresh())) return api<T>(path, init, true);
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? 'UNKNOWN', body?.error?.message ?? 'Request failed', body?.error?.requestId);
  return body as T;
}

export type Title = { id: string; slug: string; title: string; synopsis: string; releaseYear: number | null; maturityRating: string; requiredPlan: 'free' | 'standard' | 'premium'; durationSeconds: number; categories?: string[] };
export const minutes = (s: number) => `${Math.round(s / 60)} min`;
