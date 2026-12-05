import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';

const server = createApp().listen(config.port, () => console.log(JSON.stringify({ level: 'info', msg: 'api listening', port: config.port })));
const stop = (sig) => {
  console.log(JSON.stringify({ level: 'info', msg: 'shutting down', signal: sig }));
  server.close(async () => { await pool.end(); process.exit(0); }); // finish in-flight requests, then close the pool
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
