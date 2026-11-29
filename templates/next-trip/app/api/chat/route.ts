// Flow A: the chat trip booker. The agent holds a flight, a hotel and a car, and pays all three in one step, or nobody.
// Above APPROVE_ABOVE the chat asks the person first; above the key's own sign-off line Accord asks its owner.
import { accordToolApproval, accordTools } from '@getaccord/ai-sdk';
import { convertToModelMessages, isStepCount, streamText, type UIMessage } from 'ai';
import { modelChoice, modelFor } from '@/lib/model';
import { INSTRUCTIONS } from '@/lib/settings';
import { guard } from '@/lib/access';

// The Accord SDK needs Node (node:crypto): never the Edge runtime.
export const runtime = 'nodejs';
export const maxDuration = 120;

/** Purchases above this many cents ask the person in the chat first (default $500). */
const APPROVE_ABOVE = Number(process.env.APPROVE_ABOVE_CENTS ?? 500_00);

export async function POST(req: Request) {
  // Anyone with this app's link could otherwise spend up to the key's limits.
  const denied = guard(req);
  if (denied) return denied;
  const { messages }: { messages: UIMessage[] } = await req.json();
  // The key is read from ACCORD_AGENT_KEY on the server; no tool takes it or returns it.
  const tools = accordTools({ approveAbove: APPROVE_ABOVE });
  const result = streamText({
    model: modelFor(modelChoice()) as Parameters<typeof streamText>[0]['model'],
    instructions: INSTRUCTIONS,
    tools,
    toolApproval: accordToolApproval({ approveAbove: APPROVE_ABOVE }),
    messages: await convertToModelMessages(messages, { tools }),
    stopWhen: isStepCount(8),
  });
  return result.toUIMessageStreamResponse({ onError: (e) => (e instanceof Error ? e.message : 'Something went wrong.') });
}
