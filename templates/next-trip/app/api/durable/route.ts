// Flow C: starts the durable trip booker. The run ID comes back in a header, so the page can reconnect after a refresh.
import { createModelCallToUIChunkTransform } from '@ai-sdk/workflow';
import { createUIMessageStreamResponse, type UIMessage } from 'ai';
import { start } from 'workflow/api';
import { modelChoice } from '@/lib/model';
import { procure } from '@/workflows/procure';
import { guard } from '@/lib/access';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  // Anyone with this app's link could otherwise spend up to the key's limits.
  const denied = guard(req);
  if (denied) return denied;
  const { messages }: { messages: UIMessage[] } = await req.json();
  const run = await start(procure, [
    messages,
    {
      model: modelChoice(),
      // How often a purchase waiting for approval is checked again, and for how long (default: every 15 s, for 2 hours).
      checkEverySeconds: Number(process.env.APPROVAL_CHECK_SECONDS ?? 15),
      maxChecks: Number(process.env.APPROVAL_MAX_CHECKS ?? 480),
    },
  ]);
  return createUIMessageStreamResponse({
    stream: run.readable.pipeThrough(createModelCallToUIChunkTransform()),
    headers: { 'x-workflow-run-id': run.runId },
  });
}
