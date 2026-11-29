// The tools, driven by hand the way a model would call them (test mode). Shows what the model reads at each step.
//
//   npx @getaccord/cli init                      # a test key in ./.env (test money)
//   npm i @getaccord/langchain @langchain/core zod
//   node quickstart.ts
//
// With a model instead: createAgent({ model, tools: accordTools(), systemPrompt: sellerContentNote() }).
import { randomUUID } from 'node:crypto';
import { accordTools } from '@getaccord/langchain';

const tools = Object.fromEntries(accordTools().map((t) => [t.name, t]));
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const msg: any = await tools[name].invoke({ name, args, id: randomUUID(), type: 'tool_call' });
  console.log(`\n> ${name} ${JSON.stringify(args)}\n${msg.content}`);
  return String(msg.content);
};

const ref = `quickstart-${randomUUID().slice(0, 8)}`;
await call('get_spending_limits');
await call('start_purchase', { budget_usd: 230, purchase_ref: ref, reason: 'Cheapest seller that delivers today' });
await call('place_holds', { purchase_id: 'purchase_1', holds: [{ seller: 'scout', amount_usd: 200, type: 'deliver', note: 'Research brief' }] });
await call('get_delivered_work', { purchase_id: 'purchase_1' });
await call('accept_work', { purchase_id: 'purchase_1', hold_number: 0 });
await call('complete_purchase', { purchase_id: 'purchase_1' });
await call('start_purchase', { budget_usd: 230, purchase_ref: ref }); // the same ref again: the same purchase, nothing new paid

const members = [
  { name: 'scout', holds: [{ seller: 'scout', amount_usd: 200, type: 'deliver', note: 'Research brief' }] },
  { name: 'marketpulse', holds: [{ seller: 'marketpulse', amount_usd: 30, note: 'EUR/USD prices' }] },
  { name: 'quantfeed', holds: [{ seller: 'quantfeed', amount_usd: 30, note: 'EUR/USD prices' }] },
];
const started = await call('start_linked_purchase', { condition: 'scout and (marketpulse or quantfeed)', members, purchase_ref: `${ref}-brief` });
const linkId = started.split(' ')[2].replace(/:$/, '');
const status = await call('linked_purchase_status', { link_id: linkId, wait_seconds: 90 });
const scout = /scout \(purchase (0x[0-9a-f]+)\)/.exec(status)![1];
await call('get_delivered_work', { purchase_id: scout });
await call('accept_work', { purchase_id: scout, hold_number: 0 });
await call('linked_purchase_status', { link_id: linkId, wait_seconds: 60 });
await call('settle_linked_purchase', { link_id: linkId });
