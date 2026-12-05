const env = process.env;
const production = env.NODE_ENV === 'production';
// Dev defaults exist only so `npm start` works on a laptop; production refuses to start without real values.
const value = (key, devDefault) => {
  const v = env[key] ?? (production ? undefined : devDefault);
  if (v === undefined || v === '') throw new Error(`Missing required environment variable ${key}`);
  return v;
};
export const config = {
  production,
  port: Number(env.API_PORT ?? 4000),
  databaseUrl: value('DATABASE_URL', 'postgres://streamsphere:change-me@localhost:5432/streamsphere'),
  jwtSecret: value('JWT_SECRET', 'dev-only-jwt-secret-change-me-0000'),
  playbackSecret: value('PLAYBACK_SECRET', 'dev-only-playback-secret-change-me'),
  webhookSecret: value('PAYMENT_WEBHOOK_SECRET', 'dev-only-webhook-secret-change-me'),
  storageSecret: value('STORAGE_SIGNING_SECRET', 'dev-only-storage-secret-change-me'),
  storageDir: env.STORAGE_DIR ?? '/data/media',
  publicApiUrl: env.PUBLIC_API_URL ?? 'http://localhost:4000',
  processorUrl: env.PROCESSOR_URL ?? 'http://localhost:8000',
  corsOrigin: env.CORS_ORIGIN ?? 'http://localhost:3000',
  maxUploadBytes: Number(env.MAX_UPLOAD_BYTES ?? 5 * 1024 ** 3),
};
if (config.production && [config.jwtSecret, config.playbackSecret].some((s) => s.startsWith('dev-only'))) {
  throw new Error('Refusing to start in production with development secrets');
}
