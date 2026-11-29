// The access guard (lib/access.ts): the unlock cookie, attempt limits and Live detection.  npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ACCESS_PASSWORD = 'trip-demo-password';
delete process.env.ACCESS_SECRET;
const a = await import('../lib/access.ts');
const req = (cookie?: string) => new Request('http://x/api/chat', { headers: cookie ? { cookie: `accord_access=${cookie}` } : {} });

test('the unlock cookie expires on the server, and only an unchanged, signed one works', () => {
  const good = a.cookieValue();
  assert.ok(a.hasAccess(req(good)));
  assert.ok(!a.hasAccess(req()));
  assert.ok(!a.hasAccess(req(good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A'))), 'tampered');
  const [exp, mac] = good.split('.');
  assert.ok(!a.hasAccess(req(`${Number(exp) + 999}.${mac}`)), 'expiry moved');
  assert.ok(!a.hasAccess(req(a.cookieValue(Date.now() - 31 * 24 * 3600_000))), 'expired');
  assert.ok(!a.hasAccess(req(a.cookieValue(Date.now() + 5 * 24 * 3600_000))), 'too far ahead');
});

test('changing the password or the secret signs everyone out', () => {
  const good = a.cookieValue();
  process.env.ACCESS_PASSWORD = 'another-password';
  assert.ok(!a.hasAccess(req(good)));
  process.env.ACCESS_PASSWORD = 'trip-demo-password';
  process.env.ACCESS_SECRET = 'x'.repeat(40);
  assert.ok(!a.hasAccess(req(good)));
  assert.ok(a.hasAccess(req(a.cookieValue())));
  delete process.env.ACCESS_SECRET;
});

test('the password must match exactly', () => {
  assert.ok(a.passwordMatches('trip-demo-password'));
  assert.ok(!a.passwordMatches('trip-demo-passwor'));
  assert.ok(!a.passwordMatches(42));
});

test('wrong guesses are limited per visitor and overall, per window', () => {
  for (let i = 0; i < 10; i++) {
    assert.equal(a.tooManyAttempts('1.2.3.4'), 0);
    a.recordFailure('1.2.3.4');
  }
  assert.ok(a.tooManyAttempts('1.2.3.4') > 0);
  assert.equal(a.tooManyAttempts('5.6.7.8'), 0);
  for (let i = 0; i < 90; i++) a.recordFailure(`9.9.9.${i}`);
  assert.ok(a.tooManyAttempts('5.6.7.8') > 0);
  assert.equal(a.tooManyAttempts('5.6.7.8', Date.now() + 16 * 60_000), 0);
});

test('Live is recognised by the network or by its host however written, and needs a real password', () => {
  delete process.env.ACCORD_NETWORK;
  process.env.ACCORD_URL = 'https://API.useaccord.ai:443/';
  assert.equal(a.serviceMode(), 'live');
  process.env.ACCORD_URL = 'https://api.test.useaccord.ai';
  assert.equal(a.serviceMode(), 'test');
  process.env.ACCORD_NETWORK = 'MAINNET';
  assert.equal(a.serviceMode(), 'live');
  process.env.ACCESS_PASSWORD = '   ';
  assert.ok(a.misconfigured());
  process.env.ACCESS_PASSWORD = 'short-pw';
  assert.match(a.misconfigured()!, /too short/);
  process.env.ACCESS_PASSWORD = 'a-long-enough-password';
  assert.equal(a.misconfigured(), undefined);
  assert.doesNotMatch(a.NOT_SET_UP, /ACCESS_PASSWORD|mainnet/);
});
