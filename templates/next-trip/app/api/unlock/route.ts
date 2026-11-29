// Unlocks this browser with the app's ACCESS_PASSWORD: an httpOnly cookie that expires after 30 days, on the server
// too. Wrong guesses are limited per visitor (sliding 15 minutes), plus a short global burst limit; per server instance
// (Vercel Firewall can add more).
import { ACCESS_COOKIE, ACCESS_TTL_SECONDS, clientOf, cookieValue, guardOn, logProblem, NOT_SET_UP, passwordMatches, recordFailure, tooManyAttempts } from '@/lib/access';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (logProblem()) return Response.json({ error: 'not_set_up', message: NOT_SET_UP }, { status: 503 });
  if (!guardOn()) return Response.json({ unlocked: true });
  const client = clientOf(req);
  const wait = tooManyAttempts(client);
  if (wait) {
    return Response.json(
      { error: 'too_many_attempts', message: wait >= 60 ? `Too many wrong passwords. Try again in ${Math.ceil(wait / 60)} minutes.` : `Too many attempts right now. Try again in ${wait} seconds.` },
      { status: 429, headers: { 'retry-after': String(wait) } },
    );
  }
  const { password } = (await req.json().catch(() => ({}))) as { password?: unknown };
  if (!passwordMatches(password)) {
    recordFailure(client);
    await new Promise((r) => setTimeout(r, 600)); // Slows each guess as well.
    return Response.json({ error: 'wrong_password', message: "That isn't this app's access password." }, { status: 401 });
  }
  const secure = new URL(req.url).protocol === 'https:' || !!process.env.VERCEL;
  return Response.json(
    { unlocked: true },
    { headers: { 'set-cookie': `${ACCESS_COOKIE}=${cookieValue()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ACCESS_TTL_SECONDS}${secure ? '; Secure' : ''}` } },
  );
}
