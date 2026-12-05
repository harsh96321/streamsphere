// Creates synthetic demo accounts. Usage: DEMO_PASSWORD='<12+ chars>' DATABASE_URL=... npm run seed
import pg from 'pg';
import { hashPassword } from '../src/lib/password.js';

const password = process.env.DEMO_PASSWORD;
if (!password || password.length < 12) { console.error('Set DEMO_PASSWORD (12+ characters). No default is provided on purpose.'); process.exit(1); }
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const users = [['viewer', 'viewer'], ['editor', 'content_editor'], ['ops', 'media_ops'], ['support', 'subscription_support'], ['admin', 'admin'], ['subscriber', 'viewer']];
for (const [name, role] of users) {
  await pool.query(`INSERT INTO users (email, password_hash, display_name, role) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING`, [`${name}@example.test`, hashPassword(password), `Demo ${name}`, role]);
}
await pool.query(`INSERT INTO subscriptions (user_id, plan_code, starts_at, ends_at)
  SELECT id, 'premium', now() - interval '1 day', now() + interval '30 days' FROM users WHERE email = 'subscriber@example.test'
  ON CONFLICT DO NOTHING`);
console.log('seeded', users.length, 'demo users (@example.test)');
await pool.end();
