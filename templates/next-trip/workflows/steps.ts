// Flow C's steps. Each Accord call runs as a durable step ('use step'): Node APIs, retries, and a record of its result,
// so a restarted workflow replays finished steps instead of running them again.
//
// Never pays twice: buyTogether's purchaseRef is the tool call's ID (or the model's own), the same on every retry and
// after every restart. A retried step gets the same purchase back from Accord and pays nothing again.
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actions, stages, type BuyTogetherInput, type LinkedInput, type PurchaseView, type ReviewInput } from '@getaccord/ai-sdk';
import { getWritable } from 'workflow';

/** Shows a stage in the chat while the step runs (a preliminary tool result: Held, Waiting for approval…). */
async function live(toolCallId: string, toolName: string, input: unknown, output: PurchaseView) {
  const writer = getWritable<unknown>().getWriter();
  try {
    await writer.write({ type: 'tool-result', toolCallId, toolName, input, output, preliminary: true });
  } finally {
    writer.releaseLock();
  }
}

/**
 * Demo only (ACCORD_DEMO_CRASH_ONCE=1, test mode): the server stops once, right after the holds are placed and before
 * anyone is paid. Start it again: the workflow resumes, this step runs again with the same purchaseRef, and Accord
 * hands back the same purchase. It's paid once.
 */
function demoCrash(toolCallId: string, v: PurchaseView) {
  if (process.env.ACCORD_DEMO_CRASH_ONCE !== '1' || v.state !== 'held' || /api\.useaccord\.ai/.test(process.env.ACCORD_URL ?? '')) return;
  const marker = join(tmpdir(), `accord-demo-crashed-${toolCallId}`);
  try {
    readFileSync(marker);
    return; // Crashed once already for this purchase.
  } catch {
    writeFileSync(marker, new Date().toISOString());
  }
  console.log(`[demo] Stopping the server with money held for ${v.purchaseRef}. Start it again: the purchase is paid once.`);
  process.exit(1);
}

export async function buyTogetherStep(input: BuyTogetherInput, toolCallId: string): Promise<PurchaseView> {
  'use step';
  let last: PurchaseView | undefined;
  for await (const v of stages(actions.buyTogetherSteps(input, { toolCallId }))) {
    last = v;
    await live(toolCallId, 'buyTogether', input, v);
    demoCrash(toolCallId, v);
  }
  return last!;
}

export async function linkedPurchaseStep(input: LinkedInput, toolCallId: string): Promise<PurchaseView> {
  'use step';
  let last: PurchaseView | undefined;
  for await (const v of stages(actions.linkedPurchaseSteps(input, { toolCallId }))) {
    last = v;
    await live(toolCallId, 'linkedPurchase', input, v);
  }
  return last!;
}

export async function findSellersStep(input: { search?: string }) {
  'use step';
  return actions.findSellers(input);
}

export async function checkLimitsStep() {
  'use step';
  return actions.checkLimits({});
}

export async function reviewWorkStep(input: ReviewInput) {
  'use step';
  return actions.reviewWork(input);
}

export async function purchaseStatusStep(input: { purchaseRef?: string; linkId?: string }) {
  'use step';
  return actions.purchaseStatus(input);
}

export async function callOffStep(input: { purchaseRef?: string; linkId?: string }) {
  'use step';
  return actions.callOff(input);
}
