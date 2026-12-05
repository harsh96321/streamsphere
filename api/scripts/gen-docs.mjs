import { writeFileSync, mkdirSync } from 'node:fs';
import { endpoints } from './endpoints.mjs';

const out = new URL('../../docs/', import.meta.url);
mkdirSync(out, { recursive: true });
const oaPath = (p) => p.replace(/:(\w+)/g, '{$1}');
const ERR = { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };

const paths = {};
for (const e of endpoints) {
  const op = {
    tags: [e.tag], summary: e.summary, operationId: `${e.m.toLowerCase()}_${e.p.replace(/[^\w]+/g, '_')}`,
    security: e.auth === 'user' || !['none', 'signature', 'token'].includes(e.auth) ? [{ bearerAuth: [] }] : [],
    parameters: [...[...e.p.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } })),
      ...Object.entries(e.query ?? {}).map(([name, ex]) => ({ name, in: 'query', schema: { type: typeof ex === 'number' ? 'integer' : 'string' }, example: ex }))],
    responses: { 200: { description: 'OK' }, 400: ERR, 401: ERR, 403: ERR, 404: ERR, 409: ERR, 422: ERR },
  };
  if (e.auth !== 'user' && !['none', 'signature', 'token'].includes(e.auth)) op.description = `Requires role: ${e.auth} (admin always allowed).`;
  if (e.auth === 'signature') op.description = 'Authenticated by a signature, not a bearer token.';
  if (e.body) op.requestBody = { required: true, content: { 'application/json': { schema: { type: 'object' }, example: e.body } } };
  (paths[oaPath(e.root ? e.p : e.p)] ??= {})[e.m.toLowerCase()] = op;
}
const spec = {
  openapi: '3.0.3',
  info: { title: 'StreamSphere API', version: '0.1.0', description: 'Sandbox OTT platform API. Synthetic data only. Errors share one envelope: { error: { code, message, details?, requestId } }.' },
  servers: [{ url: 'http://localhost:4000/api/v1', description: 'Versioned API' }, { url: 'http://localhost:4000', description: 'Root (health, sandbox storage/CDN)' }],
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: { Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: {}, requestId: { type: 'string' } } } } } },
  },
  paths,
};
writeFileSync(new URL('openapi.json', out), JSON.stringify(spec, null, 2));

const pm = (e) => {
  const path = (e.root ? '' : '/api/v1') + e.p.replace(/:(\w+)/g, '{{$1}}');
  const headers = [];
  if (e.body) headers.push({ key: 'Content-Type', value: 'application/json' });
  if (e.auth === 'user' || !['none', 'signature', 'token'].includes(e.auth)) headers.push({ key: 'Authorization', value: 'Bearer {{accessToken}}' });
  const query = Object.entries(e.query ?? {}).map(([key, value]) => ({ key, value: String(value) }));
  return { name: `${e.m} ${e.p}`, request: { method: e.m, header: headers, url: { raw: `{{baseUrl}}${path}`, host: ['{{baseUrl}}'], path: path.split('/').filter(Boolean), query },
    ...(e.body ? { body: { mode: 'raw', raw: JSON.stringify(e.body, null, 2) } } : {}), description: e.summary } };
};
const tags = [...new Set(endpoints.map((e) => e.tag))];
writeFileSync(new URL('postman_collection.json', out), JSON.stringify({
  info: { name: 'StreamSphere API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  variable: [{ key: 'baseUrl', value: 'http://localhost:4000' }, { key: 'accessToken', value: '' }],
  item: tags.map((t) => ({ name: t, item: endpoints.filter((e) => e.tag === t).map(pm) })),
}, null, 2));
console.log(`wrote docs/openapi.json (${endpoints.length} operations) and docs/postman_collection.json`);
