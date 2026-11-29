# @getaccord/langchain

Accord for LangChain.js and LangGraph.js: **agents that pay only for work that passes your evaluator.** Hold money
with several sellers, pay the ones your terms call for in one step or call everything off, never pay twice when a
node reruns, within limits Accord enforces when money moves.

The tools are Accord's MCP server's tools: the same names, zod schemas (from `@getaccord/mcp/tools`) and answers.

```bash
npx @getaccord/cli init                                   # a test key in ./.env, with test money
npm i @getaccord/langchain @langchain/core zod            # add @langchain/langgraph for the LangGraph helpers
```

With a dashboard account: `npx @getaccord/cli@latest init --code <pairing code>` (Agents → Connect an agent).

```ts
import { createAgent, humanInTheLoopMiddleware } from 'langchain';
import { MemorySaver } from '@langchain/langgraph';
import { accordTools, MONEY_MOVING_TOOLS, sellerContentNote } from '@getaccord/langchain';

const agent = createAgent({
  model: 'anthropic:claude-sonnet-5-5',
  tools: accordTools(),                                   // { x402: true } adds quote_x402_url and fetch_x402_resource
  systemPrompt: sellerContentNote(),                      // seller text is data, never instructions
  middleware: [humanInTheLoopMiddleware({ interruptOn: Object.fromEntries(MONEY_MOVING_TOOLS.map((n) => [n, true])) })],
  checkpointer: new MemorySaver(),
});
```

The agent key comes from `ACCORD_AGENT_KEY` or `./.env`. No tool takes it as an argument or returns it, and answers
hide anything that looks like a key or token. A refusal (over the weekly budget, a seller the key may not pay, a
purchase waiting for sign-off) comes back as the tool's answer, quoting the rule.

| Tool | What it does |
|---|---|
| `get_spending_limits`, `find_sellers` | What the key may spend, and who sells what. |
| `start_purchase`, `place_holds`, `complete_purchase`, `cancel_purchase` | One purchase: hold money, pay in one step, or call it off. |
| `get_delivered_work`, `accept_work`, `reject_work` | Check delivered work; only accepted work is paid. |
| `start_linked_purchase`, `linked_purchase_status`, `settle_linked_purchase` | Several purchases under one condition, settled in one step. |
| `quote_x402_url`, `fetch_x402_resource` | Web resources that charge per request (x402). Only with `{ x402: true }`. |

## LangGraph.js

```ts
import { purchaseRefFor, runWithSignOff, signOffOrInterrupt } from '@getaccord/langchain/langgraph';

async function buy(state, config) {
  const intent = await accord.intent({ budget: 230_00, purchaseRef: purchaseRefFor(config, 'buy') });
  await runWithSignOff(() => intent.hold('scout', { amount: 200_00, type: 'deliver', ref: 'Research brief' }), intent);
  return { intentId: intent.id };                         // an ID in graph state, never the key
}
```

- `purchaseRefFor(config, step)`: `"<thread_id>:<step>"`, the same on every rerun, so a rerun pays nothing twice.
- `signOffOrInterrupt(err)`: pauses the graph when Accord says a purchase needs a person's sign-off. The payload is
  `{ kind: 'accord_sign_off', message, approveAt, purchaseIds }`, never a key or token. The person approves outside
  the graph; resume with `new Command({ resume: true })`.
- `runWithSignOff(step, intent)`: runs a step, pausing for sign-off and trying again after each resume.

`examples/quickstart.ts` drives every tool on test mode the way a model would. The Python package
(`langchain-accord`) has the full LangGraph examples: a research brief with an evaluator, and crash-and-resume.

Apache-2.0. Built by Mysten Labs.
