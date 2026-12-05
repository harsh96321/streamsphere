import Link from 'next/link';
import { minutes, type Title } from '@/lib/api';

// Posters are generated from the title, so the sandbox needs no image hosting.
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
export const posterStyle = (t: string) => ({ background: `linear-gradient(160deg, hsl(${hue(t)} 45% 28%), hsl(${(hue(t) + 40) % 360} 50% 16%))` });

export default function TitleCard({ t }: { t: Title }) {
  return (
    <li>
      <Link href={`/title/${t.id}`} className="card" aria-label={`${t.title}, ${minutes(t.durationSeconds)}, ${t.requiredPlan} plan`}>
        <div className="poster" style={posterStyle(t.title)}>
          {t.requiredPlan !== 'free' && <span className="tier">{t.requiredPlan}</span>}
          <span className="card-title">{t.title}</span>
        </div>
        <span className="card-meta">{t.releaseYear} · {minutes(t.durationSeconds)}</span>
      </Link>
    </li>
  );
}
