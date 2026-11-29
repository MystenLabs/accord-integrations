// Who may use this app. A deployed app is public: anyone with its link can chat, and so spend up to the agent key's
// limits. So:
// - Test mode (test money): the app runs open, and says so on every page. Set ACCESS_PASSWORD to lock it.
// - Live (real money): nothing that can spend runs until ACCESS_PASSWORD is set (12 characters or more); visitors see
//   "this app isn't set up yet" and the reason is in the server log.
// The password unlocks a browser with an httpOnly cookie that expires on the server too. Put Vercel Deployment
// Protection (or Vercel Firewall rate limits) in front as well if you can; and for Live, set an approval line in Accord
// so real approval happens in your dashboard, not in this chat.
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { Accord, MAINNET_URL } from '@getaccord/sdk';

export const ACCESS_COOKIE = 'accord_access';
const MIN_LIVE_PASSWORD = 12;
/** How long an unlocked browser stays unlocked (checked on the server, not only by the browser). */
export const ACCESS_TTL_SECONDS = 30 * 24 * 3600;

/**
 * "live" when the agent key's service is Accord Live (real money): ACCORD_NETWORK=mainnet, or the service is Live's
 * host however it's written (case, port, trailing slash). Either one is enough.
 */
export function serviceMode(): 'live' | 'test' {
  if ((process.env.ACCORD_NETWORK ?? '').trim().toLowerCase() === 'mainnet') return 'live';
  try {
    // Case, port and a trailing dot ("api.useaccord.ai.") don't change the host.
    const host = (u: string) => new URL(u).hostname.toLowerCase().replace(/\.+$/, '');
    return host(new Accord().url) === host(MAINNET_URL) ? 'live' : 'test';
  } catch {
    return 'live'; // Can't tell: treat as Live (fail closed).
  }
}

const password = () => process.env.ACCESS_PASSWORD?.trim() ?? '';
export const guardOn = () => password().length > 0;

/** Why this app must not spend as configured (for the server log), or undefined. */
export function misconfigured(): string | undefined {
  if (serviceMode() !== 'live') return undefined;
  if (!guardOn()) return 'This app is set up for Accord Live (real money) but has no access password, so anyone with its link could spend from the account. Set ACCESS_PASSWORD (12 characters or more) and redeploy.';
  if (password().length < MIN_LIVE_PASSWORD) return `ACCESS_PASSWORD is too short for Live: use ${MIN_LIVE_PASSWORD} characters or more.`;
  return undefined;
}

/** What a visitor sees when the app isn't set up: no configuration details. */
export const NOT_SET_UP = "This app isn't set up yet. Its owner needs to finish setting it up before it can be used.";

/** Says once per server process (across Next's bundles, which each load this file) why the app refuses to spend. */
export function logProblem() {
  const p = misconfigured();
  const g = globalThis as { __accordSetupLogged?: boolean };
  if (p && !g.__accordSetupLogged) {
    g.__accordSetupLogged = true;
    console.error(`[accord] ${p}`);
  }
  return p;
}

// --- The cookie: "<expiry>.<mac>", the MAC keyed with a secret, never the password itself ---

let derived: { pw: string; key: Buffer } | undefined;
/**
 * The cookie key: ACCESS_SECRET (random, 32+ characters: `openssl rand -hex 32`), else one derived from the password
 * with scrypt, so a leaked cookie can't be used to guess the password quickly. Changing either logs everyone out.
 */
function cookieKey(): Buffer {
  const secret = process.env.ACCESS_SECRET?.trim();
  if (secret && secret.length >= 32) return createHmac('sha256', secret).update(`accord-template-access-v2|${password()}`).digest();
  if (derived?.pw !== password()) derived = { pw: password(), key: scryptSync(password(), 'accord-template-access-v2', 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }) };
  return derived.key;
}

const mac = (expires: number) => createHmac('sha256', cookieKey()).update(`unlock|${expires}`).digest('base64url');

export function cookieValue(now = Date.now()): string {
  const expires = Math.floor(now / 1000) + ACCESS_TTL_SECONDS;
  return `${expires}.${mac(expires)}`;
}

function cookieOk(value: string, now = Date.now()): boolean {
  const m = /^(\d{10,12})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!m) return false;
  const expires = Number(m[1]);
  if (expires * 1000 < now || expires * 1000 > now + (ACCESS_TTL_SECONDS + 60) * 1000) return false;
  const want = Buffer.from(mac(expires));
  const got = Buffer.from(m[2]);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The password check: a timing-safe compare of fixed-length digests, keyed so they can't be precomputed. */
const pepper = randomBytes(32);
export function passwordMatches(given: unknown): boolean {
  if (!guardOn() || typeof given !== 'string') return false;
  const a = createHmac('sha256', pepper).update(given).digest();
  const b = createHmac('sha256', pepper).update(password()).digest();
  return timingSafeEqual(a, b);
}

// --- Attempt limits (per server instance; add Vercel Firewall rate limits for more) ---
// Each visitor is throttled on their own, over a sliding window, so one attacker slows only themselves. A short global
// burst limit stops a flood from many addresses at once; it clears within seconds, so it can't lock everyone out.

const CLIENT_WINDOW_MS = 15 * 60_000;
const PER_CLIENT = 10;
const BURST_WINDOW_MS = 10_000;
const BURST = 30;
const failures = new Map<string, number[]>();
let burst: number[] = [];

/**
 * The visitor's address: x-real-ip, which Vercel sets itself; else the LAST x-forwarded-for hop, the one added by the
 * proxy in front of this app (earlier hops are written by the client and could be anything); else one shared bucket.
 * On Vercel both are the real client address. Self-hosted, put the app behind a proxy that sets one of them.
 */
export function clientOf(req: Request): string {
  return req.headers.get('x-real-ip')?.trim() || req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown';
}

const recent = (times: number[], windowMs: number, now: number) => times.filter((t) => now - t < windowMs);

/** Seconds this visitor waits before trying again, or 0. */
export function tooManyAttempts(client: string, now = Date.now()): number {
  burst = recent(burst, BURST_WINDOW_MS, now);
  const mine = recent(failures.get(client) ?? [], CLIENT_WINDOW_MS, now);
  if (mine.length) failures.set(client, mine);
  else failures.delete(client);
  // Sliding windows: wait until the oldest counted failure leaves the window.
  if (mine.length >= PER_CLIENT) return Math.ceil((mine[mine.length - PER_CLIENT] + CLIENT_WINDOW_MS - now) / 1000);
  if (burst.length >= BURST) return Math.ceil((burst[burst.length - BURST] + BURST_WINDOW_MS - now) / 1000);
  return 0;
}

export function recordFailure(client: string, now = Date.now()) {
  failures.set(client, [...recent(failures.get(client) ?? [], CLIENT_WINDOW_MS, now), now].slice(-PER_CLIENT));
  burst = [...recent(burst, BURST_WINDOW_MS, now), now].slice(-BURST);
  if (failures.size > 10_000) failures.clear(); // Bounded memory.
}

export function hasAccess(req: Request): boolean {
  if (!guardOn()) return true;
  const cookie = req.headers.get('cookie') ?? '';
  const got = cookie.split(/;\s*/).find((c) => c.startsWith(`${ACCESS_COOKIE}=`))?.slice(ACCESS_COOKIE.length + 1) ?? '';
  return cookieOk(got);
}

/** For each route that can spend: a response to send instead of running, or undefined to go on. */
export function guard(req: Request): Response | undefined {
  if (logProblem()) return Response.json({ error: 'not_set_up', message: NOT_SET_UP }, { status: 503 });
  if (!hasAccess(req)) return Response.json({ error: 'locked', message: 'This app is locked. Enter its access password.' }, { status: 401 });
  return undefined;
}
