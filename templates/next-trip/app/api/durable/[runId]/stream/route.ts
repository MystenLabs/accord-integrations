// Reconnects the page to a running workflow (after a refresh or a restart), from the last chunk it saw.
import { createModelCallToUIChunkTransform } from '@ai-sdk/workflow';
import { createUIMessageStreamResponse } from 'ai';
import { getRun } from 'workflow/api';
import { guard } from '@/lib/access';

export const runtime = 'nodejs';

export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  // Anyone with this app's link could otherwise spend up to the key's limits.
  const denied = guard(req);
  if (denied) return denied;
  const { runId } = await params;
  const from = Number(new URL(req.url).searchParams.get('startIndex') ?? 0);
  const run = getRun(runId);
  return createUIMessageStreamResponse({
    stream: run.getReadable().pipeThrough(createModelCallToUIChunkTransform({ uiStartIndex: Number.isSafeInteger(from) && from > 0 ? from : 0 })),
  });
}
