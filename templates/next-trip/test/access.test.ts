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

test('wrong guesses are limited per visitor, over a sliding window', () => {
  const t0 = Date.now();
  for (let i = 0; i < 10; i++) {
    assert.equal(a.tooManyAttempts('10.0.0.1', t0 + i * 60_000), 0);
    a.recordFailure('10.0.0.1', t0 + i * 60_000);
  }
  // The 10th failure was at t0+9m; the first leaves the window at t0+15m, and only then may they try again.
  assert.ok(a.tooManyAttempts('10.0.0.1', t0 + 14 * 60_000) > 0);
  assert.equal(a.tooManyAttempts('10.0.0.1', t0 + 15 * 60_000 + 1), 0);
});

test('one visitor at their limit, or guessing a lot, never locks out another', () => {
  const t0 = Date.now() + 3_600_000;
  // Visitor A keeps trying far past its limit, spread out so the burst limit isn't the reason (the route refuses
  // A's extra tries before checking or counting them).
  for (let i = 0; i < 500; i++) {
    const now = t0 + i * 1_000;
    if (a.tooManyAttempts('203.0.113.7', now) === 0) a.recordFailure('203.0.113.7', now);
  }
  assert.ok(a.tooManyAttempts('203.0.113.7', t0 + 500_000) > 0, 'A is throttled');
  assert.equal(a.tooManyAttempts('198.51.100.9', t0 + 500_000), 0, 'B can still unlock');
});

test('a burst from many addresses pauses guessing for seconds only', () => {
  const t0 = Date.now() + 7_200_000;
  for (let i = 0; i < 30; i++) a.recordFailure(`192.0.2.${i}`, t0 + i * 10);
  const wait = a.tooManyAttempts('198.51.100.20', t0 + 400);
  assert.ok(wait > 0 && wait <= 10, `burst wait ${wait}s`);
  assert.equal(a.tooManyAttempts('198.51.100.20', t0 + 10_500), 0, 'clears within seconds');
});

test("the visitor is Vercel's x-real-ip, else the last x-forwarded-for hop (a client can't choose it)", () => {
  const ip = (headers: Record<string, string>) => a.clientOf(new Request('http://x', { headers }));
  assert.equal(ip({ 'x-forwarded-for': '1.1.1.1, 203.0.113.7', 'x-real-ip': '203.0.113.7' }), '203.0.113.7');
  // A client that writes its own first hop every time still lands in the same bucket: the proxy's last hop.
  assert.equal(ip({ 'x-forwarded-for': '6.6.6.1, 203.0.113.7' }), '203.0.113.7');
  assert.equal(ip({ 'x-forwarded-for': '6.6.6.2, 203.0.113.7' }), '203.0.113.7');
  assert.equal(ip({}), 'unknown');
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
