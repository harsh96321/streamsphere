'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { api, ApiError, minutes, type Title } from '@/lib/api';
import { posterStyle } from '../../title-card';

export default function TitlePage() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ['title', id], queryFn: () => api<Title>(`/catalog/${id}`) });
  if (q.isLoading) return <p role="status">Loading…</p>;
  if (q.error) return <p className="alert" role="alert">{q.error instanceof ApiError && q.error.status === 404 ? 'This title is not available.' : 'Could not load this title.'}</p>;
  const t = q.data!;
  return (
    <article style={{ display: 'grid', gap: 28, gridTemplateColumns: 'minmax(160px,260px) 1fr', margin: '32px 0' }}>
      <div className="poster" style={posterStyle(t.title)} aria-hidden="true"><span className="card-title">{t.title}</span></div>
      <div className="stack">
        <h1 style={{ margin: 0, fontSize: '2.2rem' }}>{t.title}</h1>
        <p className="muted">{t.releaseYear} · {t.maturityRating} · {minutes(t.durationSeconds)} · {t.requiredPlan === 'free' ? 'Free to watch' : `${t.requiredPlan} plan`}</p>
        <p style={{ maxWidth: '62ch' }}>{t.synopsis}</p>
        <Link href={`/watch/${t.id}`} className="btn">Watch</Link>
      </div>
    </article>
  );
}
