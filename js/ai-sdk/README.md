# @getaccord/ai-sdk

Accord for the [Vercel AI SDK](https://ai-sdk.dev). Give your agent money it can't misspend:

- **Pay several sellers together, or nobody.** A flight, a hotel and a car are held, then paid in one step. If one says no, every hold comes back.
- **Pay only for accepted work.** Delivered work (research, data, designs) is checked first; only accepted work is paid.
- **Never pay twice.** Every purchase has a `purchaseRef`. A retry, a restart or a replayed workflow step gets the same purchase back.
- **Limits enforced when money moves.** The weekly budget, allowed sellers and approval line are checked by Accord, whatever the model says.
- **A public record for every purchase.** Anyone can check what was paid.

It runs in test mode today, with test money.

```bash
npm install @getaccord/ai-sdk ai zod
npx @getaccord/cli@latest init --code <your code>   # your pairing code, like K7RM-Q2XP: dashboard → Agents → Connect an agent
```

The owner makes the one-time pairing code in the Accord dashboard (it works once, for 15 minutes or 24 hours); `init` makes the agent key on your machine and asks to join that account. In Agents, the owner checks the key ID and clicks **Add this key**, choosing its limits. (`init --owner <account>` works only for an account that has turned on requests without a pairing code in Settings.)

Put the key in `ACCORD_AGENT_KEY` on the server only. Never prefix it with `NEXT_PUBLIC_`.

## Use it

```ts
// app/api/chat/route.ts
import { accordToolApproval, accordTools } from '@getaccord/ai-sdk';
import { convertToModelMessages, streamText, type UIMessage } from 'ai';

export const runtime = 'nodejs'; // Accord needs Node, not the Edge runtime

export async function POST(req: Request) {
  const { messages }: { messages: UIMessage[] } = await req.json();
  const tools = accordTools({ approveAbove: 500_00 });              // purchases over $500 ask in the chat first
  return streamText({
    model: 'anthropic/claude-sonnet-5.5',
    tools,
    toolApproval: accordToolApproval({ approveAbove: 500_00 }),     // AI SDK 7
    messages: await convertToModelMessages(messages, { tools }),
  }).toUIMessageStreamResponse();
}
```

```tsx
// In your chat UI
import { isAccordPurchasePart, PurchaseCard } from '@getaccord/ai-sdk/react';

{message.parts.map((part) =>
  isAccordPurchasePart(part) ? (
    <PurchaseCard
      key={part.toolCallId}
      part={part}
      onDecide={addToolApprovalResponse}
      onApprovedInAccord={() => sendMessage({ text: "I've approved it in Accord." })}
    />
  ) : null,
)}
```

Pass `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses` to `useChat` so the chat carries on after the person approves.

## The tools

| Tool | What it does |
| --- | --- |
| `findSellers` | Accord's seller directory: who sells what, prices, and whether this agent may pay each seller. |
| `checkLimits` | What the agent may still spend: money available, the weekly budget, the approval line, allowed sellers. |
| `buyTogether` | Holds money with several sellers, then pays them in one step. `mode: "all"` pays everyone or nobody; `"each"` pays whoever is ready. Streams its stages (Holding → Held → Paid or Came back). |
| `reviewWork` | Accepts or rejects delivered work, then pays the accepted work. |
| `linkedPurchase` | Several purchases under one condition, such as `scout and (marketpulse or quantfeed)`: pays the chosen members and calls off the rest in one step. |
| `purchaseStatus` | A purchase's state by `purchaseRef` (or a linked purchase by `linkId`), with its public record. |
| `callOff` | Calls a purchase off. Held money comes back; accepted work is still paid. |

Every tool's input is a Zod schema. Every result is plain words for the model, with seller-written text (descriptions, delivered work) marked as seller content so the model treats it as data, never instructions. A refusal is a result, not a crash: "Refused by this agent key's weekly spending limit. Nothing was paid."

### purchaseRef

Each purchase made through this package has a `purchaseRef` starting with `aisdk:`: the model's own (an order ID) or the tool call's ID. The same `purchaseRef` from the same key is the same purchase, so nothing is paid twice.

## Approvals

There are two, and they stack:

1. **In the chat.** Purchases above `approveAbove` cents (default 0: every purchase) ask the person before anything is held. On AI SDK 7 pass `accordToolApproval()` as `toolApproval`. The tools also set `needsApproval`, which AI SDK 6 reads. A call that continues a purchase the person already approved (same `purchaseRef`) isn't asked again.
2. **In Accord.** Above the key's own approval line, Accord holds the purchase for its owner. The tool returns `awaiting_approval` with a link to the dashboard; `PurchaseCard` shows **Approve in Accord**. After the owner approves, call `buyTogether` again with the same items and `purchaseRef`. Accord only lets it pay the items that were approved.

The chat approval is a convenience, not a control: in a deployed app it's clicked by whoever is chatting. Accord's limits and approval line are what's enforced.

**A deployed chat is public.** Anyone who can open it can make its agent spend up to the key's limits. Put the app behind a password or Vercel Deployment Protection (the template refuses to run on Live without its `ACCESS_PASSWORD`), keep the key's limits tight, and on Live give the key an approval line in the Accord dashboard so real purchases wait for the owner there.

## Durable agents (WorkflowAgent)

A workflow function runs without Node APIs, so it builds its tools from `@getaccord/ai-sdk/workflow` (schemas and descriptions only) and runs each Accord call in a `'use step'` function:

```ts
// workflows/steps.ts
import { actions, stages, type BuyTogetherInput } from '@getaccord/ai-sdk';

export async function buyTogetherStep(input: BuyTogetherInput, toolCallId: string) {
  'use step';
  return actions.buyTogether(input, { toolCallId }); // the same purchaseRef on every retry
}

// workflows/procure.ts
import { WorkflowAgent } from '@ai-sdk/workflow';
import { defineAccordTools } from '@getaccord/ai-sdk/workflow';
import { sleep } from 'workflow';
import * as steps from './steps';

async function buyTogether(input: BuyTogetherInput, { toolCallId }: { toolCallId: string }) {
  let r = await steps.buyTogetherStep(input, toolCallId);
  while (r.state === 'awaiting_approval') {          // waits for the owner without using compute
    await sleep('30s');
    r = await steps.buyTogetherStep({ ...input, purchaseRef: r.purchaseRef }, toolCallId);
  }
  return r;
}
```

The full version, with live stages in the chat, is in the [Next.js template](https://github.com/MystenLabs/accord-integrations/tree/main/templates/next-trip).

## The agent key

- Read only from `ACCORD_AGENT_KEY`, on the server. No tool takes it or returns it.
- The tools refuse to run in a browser, with `NEXT_PUBLIC_ACCORD_AGENT_KEY` set, or with `ACCORD_OWNER_TOKEN` in the same deployment: an agent that holds its owner's token could approve its own spending.
- A leaked key can only spend within its limits. Use one key per environment, keep preview limits tight, and turn a key off in the dashboard if you think it's exposed.

## Options

| Option | Default | |
| --- | --- | --- |
| `approveAbove` | `0` | Cents. Purchases above it ask in the chat. |
| `askInChat` | `true` | `false`: never ask in the chat (Accord's approval line still applies). |
| `waitSeconds` | `60` | How long a tool waits for sellers to answer. |
| `accord` | from `ACCORD_URL` | An `Accord` client from `@getaccord/sdk`. |
| `execute` | | Run some tools your own way, e.g. as workflow steps. |

## Exports

- `@getaccord/ai-sdk`: `accordTools`, `accordToolApproval`, `actions` (each tool as a plain async function), `stages`, `ACCORD_INSTRUCTIONS`, `agentKey`, `PURCHASE_REF_PREFIX`, types. Node only.
- `@getaccord/ai-sdk/workflow`: `defineAccordTools`, `schemas`, `accordToolApproval`, `ACCORD_INSTRUCTIONS`, types. No Node APIs.
- `@getaccord/ai-sdk/react`: `PurchaseCard`, `ApprovalCard`, `isAccordPurchasePart`. Tailwind classes on shadcn/ui theme tokens; add `@source "../node_modules/@getaccord/ai-sdk/dist";` to your CSS so Tailwind sees them.

Apache-2.0.
