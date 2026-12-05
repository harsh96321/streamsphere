import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';
import Providers from './providers';

export const metadata: Metadata = { title: 'StreamSphere', description: 'Sandbox streaming platform. Synthetic data only.' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip">Skip to content</a>
        <header className="site"><div className="wrap">
          <Link href="/" className="brand">StreamSphere</Link>
          <nav aria-label="Main"><Link href="/">Browse</Link><Link href="/login">Sign in</Link></nav>
        </div></header>
        <main id="main" className="wrap"><Providers>{children}</Providers></main>
        <footer className="wrap muted" style={{ padding: '40px 20px' }}>Sandbox build: synthetic titles, mock payments, no real media.</footer>
      </body>
    </html>
  );
}
