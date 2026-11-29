// What the page needs before it shows the chat: test or Live, whether the app is locked, and whether this browser is in.
import { guardOn, hasAccess, misconfigured, serviceMode } from '@/lib/access';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return Response.json({ mode: serviceMode(), locked: guardOn(), unlocked: hasAccess(req), problem: misconfigured() ?? null });
}
