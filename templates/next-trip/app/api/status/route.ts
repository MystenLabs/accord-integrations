// What the page needs before it shows the chat: test or Live, whether the app is locked, and whether this browser is in.
// A setup problem is shown to visitors as "not set up yet"; the reason is only in the server log.
import { guardOn, hasAccess, logProblem, NOT_SET_UP, serviceMode } from '@/lib/access';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const problem = logProblem();
  return Response.json({ mode: serviceMode(), locked: guardOn(), unlocked: !problem && hasAccess(req), problem: problem ? NOT_SET_UP : null });
}
