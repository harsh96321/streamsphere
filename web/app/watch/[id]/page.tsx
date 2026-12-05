'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';

type Start = { sessionId: string; playbackToken: string };
type Manifest = { renditions: { label: string; url: string }[] };
const MESSAGES: Record<string, string> = {
  SUBSCRIPTION_REQUIRED: 'A subscription is required to watch this title.',
  SUBSCRIPTION_EXPIRED: 'Your subscription has ended. Renew to keep watching.',
  TIER_INSUFFICIENT: 'Your plan does not include this title. Upgrade to watch.',
  DEVICE_LIMIT_REACHED: 'Your plan\'s stream limit is reached. Stop playback on another device and try again.',
  UNAUTHENTICATED: 'Sign in to watch.',
};

// Device fingerprint is a random id kept per browser; it identifies a device for stream limits, not a person.
const deviceId = () => { const k = 'ss_device'; let v = localStorage.getItem(k); if (!v) { v = crypto.randomUUID(); localStorage.setItem(k, v); } return v; };

export default function Watch() {
  const { id } = useParams<{ id: string }>();
  const [state, setState] = useState<'starting' | 'playing' | 'error'>('starting');
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const session = useRef<{ id: string; token: string } | null>(null);
  const position = useRef(0);

  useEffect(() => {
    let alive = true; let timer: ReturnType<typeof setInterval>;
    const fail = (e: unknown) => {
      if (!alive) return;
      const code = e instanceof ApiError ? e.code : 'UNKNOWN';
      setError({ code, message: MESSAGES[code] ?? 'Playback stopped. Try again in a moment.' }); setState('error');
      clearInterval(timer);
    };
    (async () => {
      try {
        const s = await api<Start>('/playback/sessions', { method: 'POST', auth: true, json: { contentId: id, device: { fingerprint: deviceId(), label: navigator.platform } } });
        if (!alive) return;
        session.current = { id: s.sessionId, token: s.playbackToken };
        setManifest(await api<Manifest>(`/playback/manifest?token=${encodeURIComponent(s.playbackToken)}`));
        setState('playing');
        timer = setInterval(async () => { // every 30 s: extend session, sync progress, rotate the token
          try {
            position.current += 30;
            const h = await api<{ playbackToken: string }>(`/playback/sessions/${session.current!.id}/heartbeat`, { method: 'POST', auth: true, json: { positionSeconds: position.current, clientUpdatedAt: new Date().toISOString() } });
            session.current!.token = h.playbackToken;
          } catch (e) { fail(e); }
        }, 30_000);
      } catch (e) { fail(e); }
    })();
    return () => { alive = false; clearInterval(timer); if (session.current) void api(`/playback/sessions/${session.current.id}`, { method: 'DELETE', auth: true, keepalive: true }).catch(() => {}); };
  }, [id]);

  return (
    <section className="stack" style={{ margin: '32px 0' }}>
      <Link href={`/title/${id}`}>← Back to details</Link>
      {state === 'starting' && <p role="status">Checking your access…</p>}
      {state === 'error' && error && (
        <div className="alert" role="alert">
          <strong>{error.message}</strong>
          <p className="muted" style={{ margin: '6px 0 0' }}>{error.code === 'UNAUTHENTICATED' || error.code === 'TOKEN_INVALID' ? <Link href="/login">Go to sign in</Link> : 'Code: ' + error.code}</p>
        </div>
      )}
      {state === 'playing' && manifest && (
        <div className="panel">
          <p><strong>Authorised.</strong> The player would stream these short-lived signed renditions (sandbox: placeholders, no real video).</p>
          <ul>{manifest.renditions.map((r) => <li key={r.label}>{r.label}</li>)}</ul>
          <p className="muted">Progress syncs every 30 seconds. Closing this page ends the session.</p>
        </div>
      )}
    </section>
  );
}
