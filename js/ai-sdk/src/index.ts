// @getaccord/ai-sdk: Accord as Vercel AI SDK tools. Pay several sellers together, or nobody; pay only for accepted work;
// never pay twice (every purchase has a purchaseRef); a public record for every purchase.
//
//   import { accordTools, accordToolApproval } from '@getaccord/ai-sdk';
//   streamText({ model, tools: accordTools(), toolApproval: accordToolApproval({ approveAbove: 500_00 }), messages });
//
// Server only (Node runtime: the Accord SDK confirms each step with node:crypto). The agent key is read from
// ACCORD_AGENT_KEY; no tool takes it as input or returns it. Every limit on the key is enforced by Accord when money
// moves, whatever the model says.
import type { Accord } from '@getaccord/sdk';
import * as actions from './actions.ts';
import { Accord as AccordClient } from '@getaccord/sdk';
import { USER_AGENT } from './version.ts';
import { accordToolApproval as approvalFor, defineAccordTools, stages, type AccordToolDefinitionOptions, type Executors, type ExecOptions } from './definitions.ts';

export { actions };
export { USER_AGENT, VERSION } from './version.ts';
export { agentKey, explain, purchaseRefFor, PURCHASE_REF_PREFIX, type AccordContext, type BuyTogetherInput, type ItemInput, type LinkedInput, type ReviewInput } from './actions.ts';
export { dollars, isPurchaseView, type ItemView, type PurchaseState, type PurchaseView } from './view.ts';

export * from './definitions.ts';

export type AccordToolsOptions = AccordToolDefinitionOptions & {
  /** The Accord client (defaults to one for ACCORD_URL, else the test service). */
  accord?: Accord;
  /** How long a tool waits for sellers to answer, in seconds (default 60). */
  waitSeconds?: number;
  /** Run some tools your own way: each gets the tool's input and the call's options and returns the tool's output. */
  execute?: Partial<Executors>;
};

/**
 * Accord's tools for the AI SDK: findSellers, checkLimits, buyTogether, reviewWork, linkedPurchase, purchaseStatus and
 * callOff. buyTogether and linkedPurchase stream their stages (holding → held → paid / came back) to the chat.
 */
/**
 * Whether a buyTogether call continues a purchase that already exists (its purchaseRef was opened before, which needed
 * the person's OK in the chat). Accord only lets it pay the items it was opened with, so it isn't asked again.
 */
function continuesPurchase(accord?: Accord) {
  let shared: Accord | undefined;
  return async (name: string, input: unknown): Promise<boolean> => {
    const given = (input as { purchaseRef?: unknown })?.purchaseRef;
    if (name !== 'buyTogether' || typeof given !== 'string' || !given.trim()) return false;
    try {
      const client = accord ?? (shared ??= new AccordClient({ userAgent: USER_AGENT }));
      return !!(await client.intentByPurchaseRef(actions.purchaseRefFor(given, undefined), actions.agentKey()));
    } catch {
      return false; // Can't tell: ask.
    }
  };
}

/** AI SDK 7's toolApproval for Accord's tools: purchases above `approveAbove` cents (default 0: all) ask in the chat. */
export function accordToolApproval(opts: { approveAbove?: number; accord?: Accord } = {}) {
  return approvalFor({ approveAbove: opts.approveAbove, alreadyApproved: continuesPurchase(opts.accord), sellerNames: () => actions.sellerNames({ accord: opts.accord }) });
}

export function accordTools(opts: AccordToolsOptions = {}) {
  const ctx = (o: ExecOptions): actions.AccordContext => ({ accord: opts.accord, toolCallId: o?.toolCallId, waitSeconds: opts.waitSeconds });
  const accordRuns: Executors = {
    findSellers: (input, o) => actions.findSellers(input, ctx(o)),
    checkLimits: (_input, o) => actions.checkLimits({}, ctx(o)),
    buyTogether: (input, o) => stages(actions.buyTogetherSteps(input, ctx(o))),
    reviewWork: (input, o) => actions.reviewWork(input, ctx(o)),
    linkedPurchase: (input, o) => stages(actions.linkedPurchaseSteps(input, ctx(o))),
    purchaseStatus: (input, o) => actions.purchaseStatus(input, ctx(o)),
    callOff: (input, o) => actions.callOff(input, ctx(o)),
  };
  return defineAccordTools({ ...accordRuns, ...(opts.execute ?? {}) } as Executors, { alreadyApproved: continuesPurchase(opts.accord), ...opts });
}
