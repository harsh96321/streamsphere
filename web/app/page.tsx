'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Title } from '@/lib/api';
import TitleCard from './title-card';

export default function Browse() {
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<{ data: { slug: string; name: string }[] }>('/categories') });
  const list = useQuery({
    queryKey: ['catalog', q, category],
    queryFn: () => api<{ data: Title[]; total: number }>(`/catalog?${new URLSearchParams({ ...(q && { q }), ...(category && { category }) })}`),
  });

  return (
    <div>
      <h1 style={{ fontSize: '2.4rem', marginBottom: 0 }}>What to watch tonight</h1>
      <form className="controls" role="search" onSubmit={(e) => e.preventDefault()}>
        <div><label htmlFor="q" className="muted">Search titles</label><br /><input id="q" type="search" value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} /></div>
        <div><label htmlFor="cat" className="muted">Category</label><br />
          <select id="cat" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {cats.data?.data.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
          </select></div>
      </form>
      {list.isLoading && <p role="status">Loading titles…</p>}
      {list.isError && <p className="alert" role="alert">Titles could not be loaded. Check that the API is running, then reload.</p>}
      {list.data && list.data.data.length === 0 && <p className="panel">No titles match that search. Clear the filters to see everything.</p>}
      <ul className="grid">{list.data?.data.map((t) => <TitleCard key={t.id} t={t} />)}</ul>
    </div>
  );
}
