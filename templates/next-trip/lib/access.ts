// Who may use this app. A deployed app is public: anyone with its link can chat, and so spend up to the agent key's
// limits. So:
// - Test mode (test money): the app runs open, and says so on every page. Set ACCESS_PASSWORD to lock it.
// - Live (real money): the app refuses to run until ACCESS_PASSWORD is set (12 characters or more).
// The password unlocks a browser with an httpOnly cookie. Put Vercel Deployment Protection in front as well if you
// can; and for Live, set an approval line in Accord so real approval happens in your dashboard, not in this chat.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Accord, MAINNET_URL } from '@getaccord/sdk';

export const ACCESS_COOKIE = 'accord_access';
const MIN_LIVE_PASSWORD = 12;

/** "live" when the agent key's service is Accord Live (real money), else "test". */
export function serviceMode(): 'live' | 'test' {
  return new Accord().url.replace(/\/+$/, '') === MAINNET_URL ? 'live' : 'test';
}

const password = () => process.env.ACCESS_PASSWORD?.trim() ?? '';
export const guardOn = () => password().length > 0;

/** Why this app must not run as configured, or undefined. */
export function misconfigured(): string | undefined {
  if (serviceMode() !== 'live') return undefined;
  if (!guardOn()) return 'This app is set up for Accord Live (real money) but has no access password, so anyone with its link could spend from the account. Set ACCESS_PASSWORD (12 characters or more) and redeploy.';
  if (password().length < MIN_LIVE_PASSWORD) return `ACCESS_PASSWORD is too short for Live: use ${MIN_LIVE_PASSWORD} characters or more.`;
  return undefined;
}

/** The cookie value that proves a browser entered the password. Changes when the password changes. */
const token = () => createHmac('sha256', password()).update('accord-template-access-v1').digest('hex');

const same = (a: string, b: string) => {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
};

export function passwordMatches(given: unknown): boolean {
  return guardOn() && typeof given === 'string' && same(given, password());
}

export function cookieValue(): string {
  return token();
}

export function hasAccess(req: Request): boolean {
  if (!guardOn()) return true;
  const cookie = req.headers.get('cookie') ?? '';
  const got = cookie.split(/;\s*/).find((c) => c.startsWith(`${ACCESS_COOKIE}=`))?.slice(ACCESS_COOKIE.length + 1) ?? '';
  return same(got, token());
}

/** For each route that can spend: a response to send instead of running, or undefined to go on. */
export function guard(req: Request): Response | undefined {
  const bad = misconfigured();
  if (bad) return Response.json({ error: 'live_without_guard', message: bad }, { status: 503 });
  if (!hasAccess(req)) return Response.json({ error: 'locked', message: 'This app is locked. Enter its access password.' }, { status: 401 });
  return undefined;
}
