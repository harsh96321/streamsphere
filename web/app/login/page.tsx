'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import { api, ApiError, setSession } from '@/lib/api';

const schema = z.object({ email: z.string().email('Enter a valid email address.'), password: z.string().min(1, 'Enter your password.') });

export default function Login() {
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const parsed = schema.safeParse(data);
    if (!parsed.success) { setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message]))); return; }
    setErrors({}); setFormError(''); setBusy(true);
    try {
      const r = await api<{ accessToken: string; refreshToken: string }>('/auth/login', { method: 'POST', json: parsed.data });
      setSession(r.accessToken, r.refreshToken);
      router.push('/');
    } catch (err) {
      setFormError(err instanceof ApiError && err.status === 429 ? 'Too many attempts. Wait a minute and try again.' : err instanceof ApiError && err.status === 401 ? 'Incorrect email or password.' : 'Sign-in failed. Try again.');
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} noValidate className="panel" style={{ maxWidth: 420, margin: '40px auto' }} aria-labelledby="t">
      <h1 id="t" style={{ marginTop: 0 }}>Sign in</h1>
      {formError && <p className="alert" role="alert">{formError}</p>}
      <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="email" style={{ width: '100%' }} aria-invalid={!!errors.email} aria-describedby="e1" /><div id="e1" className="field-error">{errors.email}</div></div>
      <div className="field"><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" style={{ width: '100%' }} aria-invalid={!!errors.password} aria-describedby="e2" /><div id="e2" className="field-error">{errors.password}</div></div>
      <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  );
}
