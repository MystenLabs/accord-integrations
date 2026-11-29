// On Live (real money) without a proper ACCESS_PASSWORD, every API route that touches Accord answers 503: nothing can
// spend, and nothing can read the owner's limits, purchases or sellers. Only /api/status (the page's health check)
// answers, with "not set up". The routes are found on disk, so a new route without the guard fails this test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = fileURLToPath(new URL('../app/api', import.meta.url));
const HEALTH = 'status';

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? routeFiles(p) : name === 'route.ts' ? [p] : [];
  });
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

async function callEach(file: string) {
  const mod = (await import(file)) as Record<string, unknown>;
  const path = '/api/' + relative(API, file).replace(/\/?route\.ts$/, '').replaceAll('[runId]', 'wrun_test');
  const out: { method: string; status: number; body: string }[] = [];
  for (const method of METHODS) {
    const handler = mod[method];
    if (typeof handler !== 'function') continue;
    const req = new Request(`http://localhost${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify({ messages: [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'Book my trip' }] }], password: 'x', seller: 'ridenow', decline: true }) }),
    });
    const res = (await handler(req, { params: Promise.resolve({ runId: 'wrun_test' }) })) as Response;
    out.push({ method, status: res.status, body: await res.text() });
  }
  return { path, out };
}

for (const setup of [
  { name: 'no password', env: { ACCORD_NETWORK: 'mainnet' } },
  { name: 'a short password', env: { ACCORD_NETWORK: 'mainnet', ACCESS_PASSWORD: 'short' } },
  { name: 'spaces only', env: { ACCORD_NETWORK: 'mainnet', ACCESS_PASSWORD: '      ' } },
  { name: "Live's host spelled differently", env: { ACCORD_URL: 'https://API.useaccord.ai:443' } },
]) {
  test(`Live with ${setup.name}: every route touching Accord answers 503; only the health check answers`, async () => {
    for (const k of ['ACCORD_NETWORK', 'ACCORD_URL', 'ACCESS_PASSWORD', 'ACCESS_SECRET']) delete process.env[k];
    Object.assign(process.env, setup.env, { ACCORD_AGENT_KEY: 'suiprivkey1qnotarealkeyfortests' });
    const files = routeFiles(API);
    assert.ok(files.length >= 7, 'found the routes');
    let checked = 0;
    for (const file of files) {
      const { path, out } = await callEach(file);
      assert.ok(out.length > 0, `${path} exports a handler`);
      for (const r of out) {
        checked++;
        if (path === `/api/${HEALTH}`) {
          assert.equal(r.status, 200, `${r.method} ${path}`);
          assert.match(r.body, /isn't set up yet/);
          assert.doesNotMatch(r.body, /ACCESS_PASSWORD|real money/, 'no configuration details for visitors');
        } else {
          assert.equal(r.status, 503, `${r.method} ${path} answered ${r.status}`);
          assert.match(r.body, /not_set_up/);
        }
      }
    }
    assert.ok(checked >= 7);
  });
}
