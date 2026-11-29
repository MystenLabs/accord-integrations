// The tools inside the real AI SDK 7 loop (streamText, UI message stream, approvals), with a scripted model and a fake
// Accord client: the in-chat approval, the streamed stages, and the text the model reads back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convertToModelMessages, readUIMessageStream, streamText, type UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { accordToolApproval, accordTools } from '../src/index.ts';
import { fakeAccord } from './fake-accord.ts';

process.env.ACCORD_AGENT_KEY = 'suiprivkey1qtestkeynotreal';
delete process.env.ACCORD_OWNER_TOKEN;

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const trip = {
  items: [
    { seller: 'skyfare', amountUsd: 640, note: 'SFO to JFK', type: 'reserve' },
    { seller: 'stayco', amountUsd: 420, note: '2 nights', type: 'reserve' },
    { seller: 'ridenow', amountUsd: 85, note: 'airport pickup', type: 'reserve' },
  ],
  purchaseRef: 'trip-7',
};

/** Calls buyTogether first; once it has a tool result, says what the result said. Records what the model was sent. */
function scripted() {
  const seen: string[] = [];
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const results = prompt.flatMap((m: any) => (m.role === 'tool' ? m.content : [])).filter((c: any) => c.type === 'tool-result');
      const chunks: any[] = [{ type: 'stream-start', warnings: [] }];
      if (!results.length) {
        chunks.push({ type: 'tool-call', toolCallId: 'call_trip', toolName: 'buyTogether', input: JSON.stringify(trip) });
        chunks.push({ type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_use' }, usage });
      } else {
        const out = results.at(-1).output;
        seen.push(out.type === 'text' ? out.value : JSON.stringify(out));
        chunks.push({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Done.' }, { type: 'text-end', id: 't' });
        chunks.push({ type: 'finish', finishReason: { unified: 'stop', raw: 'end_turn' }, usage });
      }
      return { stream: new ReadableStream({ start: (c) => (chunks.forEach((x) => c.enqueue(x)), c.close()) }) };
    },
  });
  return { model, seen };
}

async function lastMessage(stream: ReadableStream<any>, onPart?: (m: UIMessage) => void, message?: UIMessage) {
  let last: UIMessage | undefined;
  for await (const m of readUIMessageStream({ stream, ...(message ? { message: structuredClone(message) } : {}) })) {
    last = m;
    onPart?.(m);
  }
  return last!;
}

test('AI SDK 7: a purchase over approveAbove asks in the chat first; approved, it streams held → paid and the model reads plain text', async () => {
  const f = fakeAccord();
  const tools = accordTools({ accord: f.accord, approveAbove: 500_00 });
  const { model, seen } = scripted();
  const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Book my trip' }] };

  // Turn 1: the model calls buyTogether; the chat asks the person.
  const r1 = streamText({ model, tools, toolApproval: accordToolApproval({ approveAbove: 500_00, accord: f.accord }), messages: await convertToModelMessages([user], { tools }) });
  const a1 = await lastMessage(r1.toUIMessageStream());
  const part = a1.parts.find((p: any) => p.type === 'tool-buyTogether') as any;
  assert.equal(part.state, 'approval-requested');
  assert.equal(part.approval.requestReason, 'Pay $1,145.00 to SkyFare, StayCo and RideNow');
  assert.equal(f.calls.filter((c) => c.what === 'hold').length, 0, 'nothing is held before the person approves');

  // The person approves (what addToolApprovalResponse does), and the chat sends the messages back.
  part.state = 'approval-responded';
  part.approval = { ...part.approval, approved: true };
  const r2 = streamText({ model, tools, toolApproval: accordToolApproval({ approveAbove: 500_00, accord: f.accord }), messages: await convertToModelMessages([user, a1], { tools }) });
  const states: string[] = [];
  const a2 = await lastMessage(r2.toUIMessageStream(), (m) => {
    const p = m.parts.find((x: any) => x.type === 'tool-buyTogether' && x.state === 'output-available') as any;
    if (p && states.at(-1) !== p.output.state) states.push(p.output.state);
  }, a1);
  assert.deepEqual(states, ['holding', 'held', 'paid']);
  const done = a2.parts.find((x: any) => x.type === 'tool-buyTogether') as any;
  assert.equal(done.output.paid, '$1,145.00');
  assert.equal(done.preliminary, undefined);
  assert.match(seen.at(-1)!, /^Paid \$1,145\.00 in one step\./);
  assert.match(seen.at(-1)!, /purchaseRef: aisdk:trip-7/);
});

test('AI SDK 7: declined in the chat, nothing is held', async () => {
  const f = fakeAccord();
  const tools = accordTools({ accord: f.accord });
  const { model } = scripted();
  const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Book my trip' }] };
  const a1 = await lastMessage(streamText({ model, tools, toolApproval: accordToolApproval({ accord: f.accord }), messages: await convertToModelMessages([user], { tools }) }).toUIMessageStream());
  const part = a1.parts.find((p: any) => p.type === 'tool-buyTogether') as any;
  part.state = 'approval-responded';
  part.approval = { ...part.approval, approved: false, reason: 'Declined by the person in the chat.' };
  const a2 = await lastMessage(streamText({ model, tools, toolApproval: accordToolApproval({ accord: f.accord }), messages: await convertToModelMessages([user, a1], { tools }) }).toUIMessageStream(), undefined, a1);
  const p2 = a2.parts.find((x: any) => x.type === 'tool-buyTogether') as any;
  assert.equal(p2?.state ?? 'output-denied', 'output-denied');
  assert.equal(f.calls.filter((c) => c.what === 'hold').length, 0);
});

test('needsApproval alone (no toolApproval, as on AI SDK 6) also asks first', async () => {
  const f = fakeAccord();
  const tools = accordTools({ accord: f.accord, approveAbove: 500_00 });
  const { model } = scripted();
  const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Book my trip' }] };
  const a1 = await lastMessage(streamText({ model, tools, messages: await convertToModelMessages([user], { tools }) }).toUIMessageStream());
  const part = a1.parts.find((p: any) => p.type === 'tool-buyTogether') as any;
  assert.equal(part.state, 'approval-requested');
});
