// Flow C: the trip booker as a durable workflow (WorkflowAgent). It survives restarts and deploys, and never pays twice.
// While a purchase waits for its owner's approval in Accord, the workflow sleeps (no compute) and checks again.
import { WorkflowAgent, type ModelCallStreamPart } from '@ai-sdk/workflow';
import { defineAccordTools, type BuyTogetherInput, type PurchaseView } from '@getaccord/ai-sdk/workflow';
import { convertToModelMessages, type UIMessage } from 'ai';
import { getWritable, sleep } from 'workflow';
import { modelFor } from '@/lib/model';
import { INSTRUCTIONS } from '@/lib/settings';
import * as steps from './steps';

export type ProcureOptions = { model: string; checkEverySeconds: number; maxChecks: number };

export async function procure(messages: UIMessage[], opts: ProcureOptions) {
  'use workflow';

  // Workflow level (not a step): it may sleep. Every check is the same purchase (same purchaseRef), so nothing is paid
  // twice however often it runs or restarts.
  async function buyTogether(input: BuyTogetherInput, { toolCallId }: { toolCallId: string }): Promise<PurchaseView> {
    let r = await steps.buyTogetherStep(input, toolCallId);
    for (let i = 0; r.state === 'awaiting_approval' && i < opts.maxChecks; i++) {
      await sleep(`${opts.checkEverySeconds}s`);
      r = await steps.buyTogetherStep({ ...input, purchaseRef: r.purchaseRef }, toolCallId);
    }
    return r;
  }

  const tools = defineAccordTools(
    {
      findSellers: (input) => steps.findSellersStep(input),
      checkLimits: () => steps.checkLimitsStep(),
      buyTogether: (input, o) => buyTogether(input as BuyTogetherInput, { toolCallId: o.toolCallId! }),
      reviewWork: (input) => steps.reviewWorkStep(input),
      linkedPurchase: (input, o) => steps.linkedPurchaseStep(input, o.toolCallId!),
      purchaseStatus: (input) => steps.purchaseStatusStep(input),
      callOff: (input) => steps.callOffStep(input),
    },
    // No approval card in this flow: Accord's own sign-off line decides, and the workflow waits for it.
    { askInChat: false },
  );

  const agent = new WorkflowAgent({ model: modelFor(opts.model) as never, instructions: INSTRUCTIONS, tools });
  await agent.stream({
    messages: await convertToModelMessages(messages, { tools }),
    writable: getWritable<ModelCallStreamPart>(),
  });
}
