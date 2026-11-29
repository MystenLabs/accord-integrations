// A scripted stand-in for a real model, so the template runs with only ACCORD_AGENT_KEY (no model key). It books the
// demo trip, says what Accord answered, and continues after "approved". Add AI_GATEWAY_API_KEY (or deploy on Vercel)
// to use a real model instead: see lib/model.ts. Accord itself is real either way: test mode, real limits, real records.
//
// It can cross a workflow step boundary (WorkflowAgent): the static WORKFLOW_SERIALIZE / WORKFLOW_DESERIALIZE hooks
// let the workflow runtime rebuild it inside the model step.
import { WORKFLOW_DESERIALIZE, WORKFLOW_SERIALIZE } from '@ai-sdk/provider-utils';

/** The demo trip: three sellers, $1,145.00 in all. */
export const TRIP = {
  items: [
    { seller: 'skyfare', amountUsd: 640, note: 'SFO to JFK, Dec 18', type: 'reserve' },
    { seller: 'stayco', amountUsd: 420, note: '2 nights, Dec 18–20', type: 'reserve' },
    { seller: 'ridenow', amountUsd: 85, note: 'Airport pickup', type: 'reserve' },
  ],
  mode: 'all',
  reason: 'Cheapest direct flight with a hotel near the venue and a pickup that matches the arrival time.',
};

type Part = { type: string; text?: string; toolName?: string; input?: unknown; output?: { type: string; value?: unknown } };
type Msg = { role: string; content: string | Part[] };

const usage = { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } };
const text = (m: Msg) => (typeof m.content === 'string' ? m.content : m.content.filter((p) => p.type === 'text').map((p) => p.text).join(' '));
let calls = 0;
const id = () => `demo_${Date.now().toString(36)}_${(++calls).toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

/** What to say next, from the conversation so far. */
function decide(prompt: Msg[]): { say?: string; call?: { toolName: string; input: unknown } } {
  const lastUser = prompt.map((m) => m.role).lastIndexOf('user');
  const after = prompt.slice(lastUser + 1);
  const results = after.flatMap((m) => (m.role === 'tool' && Array.isArray(m.content) ? m.content : [])).filter((p) => p.type === 'tool-result');
  const ask = text(prompt[lastUser] ?? { role: 'user', content: '' }).toLowerCase();

  if (results.length) {
    const r = results.at(-1)!;
    const out = r.output?.type === 'text' ? String(r.output.value) : r.output?.type === 'execution-denied' ? 'denied' : JSON.stringify(r.output?.value ?? '');
    const record = out.match(/Public record: (\S+)/)?.[1];
    if (r.toolName === 'checkLimits') return { say: `Here's what your agent can still spend:\n\n${out.split('\n').slice(0, 3).join('\n')}` };
    if (r.toolName === 'findSellers') return { say: `These sellers can take the trip: SkyFare for the flight, StayCo for the hotel and RideNow for the car. Say "book my trip" and I'll hold all three and pay them together.` };
    if (out === 'denied' || /denied/i.test(out.slice(0, 40))) return { say: 'OK, I won\'t book it. Nothing was held or paid.' };
    if (/^Paid /.test(out)) return { say: `Booked. SkyFare, StayCo and RideNow were paid together in one step. ${record ? `Anyone can check the public record: ${record}` : ''}` };
    if (/^(Not paid|Called off)/.test(out)) return { say: `Not booked: ${out.split('\n')[0].replace(/^Not paid: /, '')} ${record ? `The record: ${record}` : ''}` };
    if (/approval in Accord/.test(out)) return { say: "This trip is over your agent's approval line, so Accord holds it for you. Approve it in Accord, then tell me and I'll finish booking. No money is held until you approve." };
    return { say: out.split('\n')[0] };
  }

  if (/limit|budget|spend|left/.test(ask)) return { call: { toolName: 'checkLimits', input: {} } };
  if (/who|seller|sells/.test(ask)) return { call: { toolName: 'findSellers', input: { search: '' } } };
  if (/approved|continue|go ahead/.test(ask)) {
    // Continue the purchase that waited: the same items and the same purchaseRef, so nothing is paid twice.
    const earlier = prompt
      .flatMap((m) => (m.role === 'tool' && Array.isArray(m.content) ? m.content : []))
      .map((p) => (p.output?.type === 'text' ? String(p.output.value).match(/purchaseRef: (\S+)/)?.[1] : undefined))
      .filter(Boolean)
      .at(-1);
    return { call: { toolName: 'buyTogether', input: { ...TRIP, ...(earlier ? { purchaseRef: earlier } : {}) } } };
  }
  return { call: { toolName: 'buyTogether', input: TRIP } };
}

export class ScriptedTripModel {
  readonly specificationVersion = 'v4' as const;
  readonly provider = 'accord-demo';
  readonly modelId = 'scripted-trip-booker';
  readonly supportedUrls = {};

  static [WORKFLOW_SERIALIZE](_m: ScriptedTripModel) {
    return {};
  }
  static [WORKFLOW_DESERIALIZE]() {
    return new ScriptedTripModel();
  }

  async doGenerate(options: { prompt: Msg[] }) {
    const d = decide(options.prompt);
    return {
      content: d.call ? [{ type: 'tool-call' as const, toolCallId: id(), toolName: d.call.toolName, input: JSON.stringify(d.call.input) }] : [{ type: 'text' as const, text: d.say ?? '' }],
      finishReason: { unified: d.call ? ('tool-calls' as const) : ('stop' as const), raw: undefined },
      usage,
      warnings: [],
    };
  }

  async doStream(options: { prompt: Msg[] }) {
    const d = decide(options.prompt);
    const chunks: unknown[] = [{ type: 'stream-start', warnings: [] }];
    if (d.call) {
      chunks.push({ type: 'tool-call', toolCallId: id(), toolName: d.call.toolName, input: JSON.stringify(d.call.input) });
    } else {
      chunks.push({ type: 'text-start', id: 't' });
      for (const word of (d.say ?? '').split(/(?<= )/)) chunks.push({ type: 'text-delta', id: 't', delta: word });
      chunks.push({ type: 'text-end', id: 't' });
    }
    chunks.push({ type: 'finish', finishReason: { unified: d.call ? 'tool-calls' : 'stop', raw: undefined }, usage });
    return {
      stream: new ReadableStream({
        async start(c) {
          for (const x of chunks) {
            c.enqueue(x);
            await new Promise((r) => setTimeout(r, 12));
          }
          c.close();
        },
      }),
    };
  }
}
