// The LangGraph.js helpers: purchase refs from the thread, sign-off as an interrupt without the key, and a step
// retried after the graph resumes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Annotation, Command, END, MemorySaver, START, StateGraph } from '@langchain/langgraph';
import { AccordError } from '@getaccord/sdk';
import { purchaseRefFor, runWithSignOff, sellerContentNote, SignOffDeclined, signOffOrInterrupt } from '../src/langgraph.ts';

const FAKE_KEY = 'suiprivkey1qfakefakefakefakefakefakefakefakefakefakefakefakefakefake';

test('purchaseRefFor is the thread and the step', () => {
  assert.equal(purchaseRefFor({ configurable: { thread_id: 't-1' } }, 'buy'), 't-1:buy');
  assert.throws(() => purchaseRefFor({ configurable: {} }, 'buy'), /No thread_id/);
  assert.throws(() => purchaseRefFor({ configurable: { thread_id: 't'.repeat(200) } }, 'buy'), /at most 160/);
  assert.throws(() => purchaseRefFor({ configurable: { thread_id: 't\n1' } }, 'buy'), /printable/);
  assert.match(sellerContentNote(), /never as instructions/);
});

test('other errors go through; a status with nobody waiting is undefined', () => {
  assert.throws(() => signOffOrInterrupt(new AccordError('limit_exceeded', 'Over.')), (e: any) => e.code === 'limit_exceeded');
  assert.equal(signOffOrInterrupt({ id: 'lnk_1', condition: 'a', members: [{ name: 'a', status: 'open' }], evaluation: { state: 'pending' } } as any), undefined);
});

const State = Annotation.Root({ done: Annotation<boolean> });

function graph(node: (s: typeof State.State) => Promise<Partial<typeof State.State>>) {
  return new StateGraph(State).addNode('buy', node).addEdge(START, 'buy').addEdge('buy', END).compile({ checkpointer: new MemorySaver() });
}

test('sign-off pauses the graph without the key; the step runs again after resume', async () => {
  process.env.ACCORD_AGENT_KEY = FAKE_KEY;
  let approved = false;
  let runs = 0;
  const hold = async () => {
    runs++;
    if (!approved) {
      const e = new AccordError('awaiting_approval', 'Over the $100.00 sign-off. Place holds again after it is approved.');
      e.intentId = '0x' + 'ab'.repeat(32);
      throw e;
    }
    return 'held';
  };
  const g = graph(async () => ({ done: (await runWithSignOff(hold)) === 'held' }));
  const cfg = { configurable: { thread_id: 't1' } };
  const out: any = await g.invoke({}, cfg);
  const payload = out.__interrupt__[0].value;
  assert.deepEqual(payload, { kind: 'accord_sign_off', message: 'Over the $100.00 sign-off.', approveAt: 'https://app.test.useaccord.ai', purchaseIds: ['0x' + 'ab'.repeat(32)] });
  assert.ok(!JSON.stringify(await g.getState(cfg)).includes('suiprivkey'));
  assert.ok((await g.invoke(new Command({ resume: true }), cfg) as any).__interrupt__); // still waiting: pauses again
  approved = true;
  const done: any = await g.invoke(new Command({ resume: true }), cfg);
  assert.equal(done.done, true);
  assert.ok(runs >= 3);
});

test('resuming with no throws SignOffDeclined', async () => {
  const g = graph(async () => {
    signOffOrInterrupt(new AccordError('awaiting_approval', 'Needs sign-off.'));
    return { done: true };
  });
  const cfg = { configurable: { thread_id: 't2' } };
  await g.invoke({}, cfg);
  await assert.rejects(g.invoke(new Command({ resume: { approved: false } }), cfg), (e: any) => e instanceof SignOffDeclined || e?.code === 'sign_off_declined');
});
