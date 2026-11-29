// Unlocks this browser with the app's ACCESS_PASSWORD (an httpOnly cookie, 30 days).
import { ACCESS_COOKIE, cookieValue, guardOn, passwordMatches } from '@/lib/access';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!guardOn()) return Response.json({ unlocked: true });
  const { password } = (await req.json().catch(() => ({}))) as { password?: unknown };
  if (!passwordMatches(password)) {
    await new Promise((r) => setTimeout(r, 600)); // Slows guessing.
    return Response.json({ error: 'wrong_password', message: "That isn't this app's access password." }, { status: 401 });
  }
  const secure = new URL(req.url).protocol === 'https:' || !!process.env.VERCEL;
  return Response.json(
    { unlocked: true },
    { headers: { 'set-cookie': `${ACCESS_COOKIE}=${cookieValue()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure ? '; Secure' : ''}` } },
  );
}
