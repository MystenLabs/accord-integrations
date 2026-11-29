// @getaccord/ai-sdk/workflow: Accord's tool definitions for a WorkflowAgent. A workflow function runs without Node
// APIs, so it imports only these (schemas, descriptions, approval rules) and gives each tool a 'use step' function
// that calls the server entry's actions:
//
//   // workflows/steps.ts
//   import { actions } from '@getaccord/ai-sdk';
//   export async function buyTogetherStep(input, { toolCallId }) { 'use step'; return actions.buyTogether(input, { toolCallId }); }
//
//   // workflows/procure.ts
//   import { defineAccordTools } from '@getaccord/ai-sdk/workflow';
//   const agent = new WorkflowAgent({ model, tools: defineAccordTools({ buyTogether: buyTogetherStep, … }) });
//
// The tool call's ID is the default purchaseRef, and a workflow replays the same ID, so a retried or restarted step
// gets the same purchase back: nothing is paid twice.
export * from './definitions.ts';
export { dollars, isPurchaseView, type ItemView, type PurchaseState, type PurchaseView } from './view.ts';
export type { BuyTogetherInput, ItemInput, LinkedInput, ReviewInput } from './actions.ts';
