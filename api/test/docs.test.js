import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { endpoints } from '../scripts/endpoints.mjs';

// Docs must match the implementation: every route in src/ is documented and every documented route exists.
const src = new URL('../src/', import.meta.url);
const files = [...readdirSync(new URL('modules/', src)).map((f) => `modules/${f}`), 'app.js'];
const found = new Set();
for (const f of files) {
  const text = readFileSync(new URL(f, src), 'utf8');
  for (const m of text.matchAll(/\b(?:auth|catalog|playback|media|storage|billing|playlists|app)\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) found.add(`${m[1].toUpperCase()} ${m[2]}`);
  if (text.includes("storage.get(/^\\/cdn")) found.add('GET /cdn/*');
}
const documented = new Set(endpoints.map((e) => `${e.m} ${e.p}`));

test('every implemented route is documented', () => assert.deepEqual([...found].filter((r) => !documented.has(r)), []));
test('every documented route is implemented', () => assert.deepEqual([...documented].filter((r) => !found.has(r)), []));
test('no duplicate documented routes', () => assert.equal(documented.size, endpoints.length));
