// Live check against Accord's test service, with a fresh test key (no owner token needed). For QA:
//
//   ACCORD_AGENT_KEY=<any test key> node e2e/live.ts
//
// It makes its own key from yours (accord.test.newAgentKey), so your key's week stays free, then runs:
// a trip paid in one step, the same purchaseRef again (paid once), a decline (everything comes back), delivered work
// (only accepted work is paid) and a linked purchase (the chosen members paid, the rest called off).
import assert from 'node:assert/strict';
import { Accord } from '@getaccord/sdk';
import { actions, stages, type PurchaseView } from '../src/index.ts';

const accord = new Accord();
const k = await accord.test.newAgentKey({ name: 'ai-sdk-e2e' });
process.env.ACCORD_AGENT_KEY = k.key;
const ctx = { accord };
const show = (label: string, v: PurchaseView) =>
  console.log(`${label.padEnd(18)} [${v.state}] ${v.message.split('\n')[0]}${v.proofUrl ? `  ${v.proofUrl}` : ''}`);
const last = async (it: AsyncIterable<PurchaseView>) => {
  let v: PurchaseView | undefined;
  for await (const s of stages(it as AsyncGenerator<PurchaseView, PurchaseView>)) v = s;
  return v!;
};

const trip = {
  items: [
    { seller: 'skyfare', amountUsd: 64, note: 'SFO to JFK', type: 'reserve' as const },
    { seller: 'stayco', amountUsd: 42, note: '2 nights', type: 'reserve' as const },
    { seller: 'ridenow', amountUsd: 8.5, note: 'Airport pickup', type: 'reserve' as const },
  ],
  purchaseRef: `e2e-trip-${Date.now()}`,
};

const paid = await last(actions.buyTogetherSteps(trip, ctx));
show('trip', paid);
assert.equal(paid.state, 'paid');
assert.equal(paid.paid, '$114.50');

const again = await actions.buyTogether(trip, ctx);
show('same purchaseRef', again);
assert.equal(again.purchaseId, paid.purchaseId);
const b = await accord.balance(k.key);
assert.equal(b.weekly.spent, 114_50, 'paid once');

await accord.test.failSeller('ridenow', true, k.key);
try {
  const back = await actions.buyTogether({ ...trip, purchaseRef: `e2e-decline-${Date.now()}` }, ctx);
  show('ridenow declines', back);
  assert.equal(back.state, 'came_back');
} finally {
  await accord.test.failSeller('ridenow', false, k.key);
}

const review = await actions.buyTogether(
  { items: [{ seller: 'scout', amountUsd: 20, type: 'deliver', note: 'Market scan' }, { seller: 'canvas', amountUsd: 25, type: 'deliver', note: 'Logo' }], mode: 'each', purchaseRef: `e2e-hire-${Date.now()}` },
  ctx,
);
show('delivered work', review);
assert.equal(review.state, 'review');
assert.match(review.message, /<seller-content seller="scout">/);
const [scout, canvas] = ['scout', 'canvas'].map((s) => review.items.find((i) => i.seller === s)!);
const hired = await actions.reviewWork({ purchaseRef: review.purchaseRef, decisions: [{ hold: scout.hold!, accept: true }, { hold: canvas.hold!, accept: false }] }, ctx);
show('accept one', hired);
assert.equal(hired.paid, '$20.00');

const linked = await last(
  actions.linkedPurchaseSteps(
    {
      condition: 'scout and (marketpulse or quantfeed)',
      members: [
        { name: 'scout', items: [{ seller: 'scout', amountUsd: 20, type: 'deliver', note: 'Research brief' }] },
        { name: 'marketpulse', items: [{ seller: 'marketpulse', amountUsd: 3, note: 'EUR/USD, 24h' }] },
        { name: 'quantfeed', items: [{ seller: 'quantfeed', amountUsd: 3, note: 'EUR/USD, 24h' }] },
      ],
    },
    ctx,
  ),
);
show('linked', linked);
const settled =
  linked.state === 'review'
    ? await actions.reviewWork({ linkId: linked.linkId, decisions: linked.items.filter((i) => i.state === 'submitted').map((i) => ({ member: i.member, hold: i.hold!, accept: true })) }, ctx)
    : linked;
show('linked settled', settled);
assert.equal(settled.state, 'paid');
assert.equal(settled.paid, '$23.00');
const status = await actions.purchaseStatus({ linkId: linked.linkId }, ctx);
assert.equal(status.state, 'paid');

console.log('\nAll live checks passed.');
