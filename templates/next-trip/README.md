# Trip booker: Accord + Vercel AI SDK

A chat agent that books a flight, a hotel and a car. All three are paid together in one step, or nobody is. Built with Next.js (App Router), the [Vercel AI SDK](https://ai-sdk.dev) and [`@getaccord/ai-sdk`](../../js/ai-sdk).

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FMystenLabs%2Faccord-integrations%2Ftree%2Fmain%2Ftemplates%2Fnext-trip&env=ACCORD_AGENT_KEY&envDescription=Your%20Accord%20agent%20key%20%28test%20mode%29.%20In%20the%20Accord%20dashboard%20open%20Agents%2C%20Connect%20an%20agent%2C%20run%20npx%20%40getaccord%2Fcli%40latest%20init%20--code%20%3Cyour%20code%3E%2C%20then%20add%20the%20key%20in%20Agents.&envLink=https%3A%2F%2Fuseaccord.ai%2Fdocs%2Fvercel-ai-sdk%23get-a-test-key&project-name=accord-trip-booker&repository-name=accord-trip-booker)

- **Chat** (`/`): the agent holds all three, then pays them in one step. Over $500 it asks you in the chat first. If one seller declines, every hold comes back and nobody is paid.
- **Durable** (`/durable`): the same agent as a [`WorkflowAgent`](https://ai-sdk.dev/docs/agents/workflow-agent). It keeps going through restarts and deploys, and never pays twice. If a trip needs your approval in Accord, the workflow waits for you without using compute.
- Every purchase gets a public record anyone can check.

Everything runs in Accord's test mode, with test money.

## Run it in 5 minutes

You need Node 22.12 or newer and an Accord test account ([app.test.useaccord.ai](https://app.test.useaccord.ai), sign in with Google).

```bash
npx create-next-app@latest my-trip-booker --example https://github.com/MystenLabs/accord-integrations/tree/main/templates/next-trip
```

```bash
cd my-trip-booker
```

```bash
npx @getaccord/cli@latest init --code <your code> --name vercel-template
```

Use your own pairing code: in [app.test.useaccord.ai](https://app.test.useaccord.ai), open **Agents → Connect an agent** and copy the code, like K7RM-Q2XP (it works once, for 15 minutes or 24 hours). That makes an agent key on your machine, writes it to `.env` as `ACCORD_AGENT_KEY`, and asks to join your account. In Agents, check the key ID and click **Add this key**, choosing its limits. (`init --owner <account>` works only if your account has turned on requests without a pairing code in Settings.) Then:

```bash
npm run dev
```

Open http://localhost:3000 and click **Book my NYC trip**.

No model key? The app uses a scripted demo model, so you can try Accord right away. For a real model, set `AI_GATEWAY_API_KEY` (or run `vercel env pull` in a linked project). Accord is real either way: test money, real limits, real records.

## Who can use your deployed app

**Anyone who can open the app's link can chat with its agent, and so spend up to the agent key's limits.** The in-chat **Approve** is clicked by whoever is chatting: it's a convenience, not a control. What controls spending is the key's limits in Accord.

- **Test mode** (test money): the app runs open and says so at the top of every page. Set `ACCESS_PASSWORD` to lock it.
- **Live** (real money, `ACCORD_NETWORK=mainnet` or Accord Live's address): nothing that touches Accord runs until `ACCESS_PASSWORD` is set (12 characters or more): no spending, and no reading the key's limits, purchases or sellers. Every API route answers 503 except the page's health check (`/api/status`). Visitors see "This app isn't set up yet" and the reason is in your server log. `npm test` checks every route. Then visitors unlock it once per browser (for 30 days).
- Also set `ACCESS_SECRET` (`openssl rand -hex 32`): it signs the unlock cookie, so a copied cookie can't be used to guess the password. Without it the key is derived from the password (slowly, with scrypt). Changing either one signs everyone out.
- Wrong passwords are limited per visitor: 10 in any 15 minutes (a sliding window, by the visitor's address: Vercel's `x-real-ip`, else the last `x-forwarded-for` hop; self-hosted, run it behind a proxy that sets one of them). Someone guessing slows only themselves; everyone else can still unlock. A short burst limit (30 wrong passwords in 10 seconds, from anywhere) pauses guessing for a few seconds during a flood. Limits are per server instance, so add a [Vercel Firewall](https://vercel.com/docs/vercel-firewall) rate limit on `/api/unlock` for a public deployment.
- Also turn on [Vercel Deployment Protection](https://vercel.com/docs/deployment-protection) for previews and production if you can.

### Using it on Live

1. In your Accord dashboard (app.useaccord.ai), give the agent key an **approval line** low enough that real purchases wait for you: then you approve them in Accord, not in a chat a visitor controls. Keep its weekly budget and allowed sellers tight.
2. Set `ACCORD_NETWORK=mainnet` and a Live agent key, and `ACCESS_PASSWORD` (12+ characters, Sensitive).
3. Share the password only with people you'd let spend within those limits.

## Deploy

Click **Deploy** above. Vercel asks for one thing: `ACCORD_AGENT_KEY`. Mark it **Sensitive**. On Vercel the AI Gateway signs in by itself, so no model key is needed. Add `ACCESS_PASSWORD` too unless you're happy for anyone with the link to spend the test key's limits.

- Use one agent key per environment, and keep preview deployments' limits tight.
- Never put the owner token (`own_…`) in the deployment: an agent holding it could approve its own spending. The app refuses to start its tools if `ACCORD_OWNER_TOKEN` is set.
- Accord needs the Node runtime (the routes set `runtime = 'nodejs'`); not Edge.

## What to try

| Try | What happens |
| --- | --- |
| **Book my NYC trip** | The chat asks you first ($1,145 is over $500). Approve: Holding → Paid, three sellers in one step, with a public record. |
| Turn on **RideNow declines**, then book | RideNow says no: every hold comes back, nobody is paid. |
| Book a second trip on the same key | Refused by the key's $2,000 weekly budget. Nothing is paid; the agent says why. |
| Book on a key whose approval line is below $1,145 | **Approve in Accord**: the owner approves in the dashboard, then **I've approved it**. The chat doesn't ask again. |
| **Durable**, book, approve in Accord | The workflow waits, checks again every 15 seconds (`APPROVAL_CHECK_SECONDS`), and pays once you approve. |
| **Durable**, with `ACCORD_DEMO_CRASH_ONCE=1` | The server stops right after the money is held, before anyone is paid. Run `npm run dev` again: the page reconnects by itself, the workflow picks up where it stopped, and the trip is paid once. |

## How it fits together

| File | |
| --- | --- |
| `app/api/chat/route.ts` | Flow A: `streamText` with `accordTools()` and `accordToolApproval()`. |
| `components/chat.tsx` | `useChat`, `PurchaseCard` for purchases, approvals in the chat. |
| `workflows/procure.ts` | Flow C: the `WorkflowAgent`. `buyTogether` runs at workflow level so it can `sleep()` while waiting for approval. |
| `workflows/steps.ts` | Each Accord call as a `'use step'` function. The tool call's ID is the purchase's `purchaseRef`, the same on every retry, so a retried step gets the same purchase back. |
| `instrumentation.ts` | On Live without a proper `ACCESS_PASSWORD`, says why in the server log and starts nothing that can spend; otherwise starts the workflow runtime, so a run a stopped server left mid-way carries on. |
| `lib/access.ts` | The access password: every route that can spend checks it (`/api/chat`, `/api/durable`, its reconnect, `/api/test-mode`, `/api/sellers`). Unlocking sets a cookie that expires after 30 days, also on the server; wrong guesses are limited per visitor, plus a short global burst limit. |
| `lib/scripted-model.ts` | The demo model used when there's no AI Gateway key. |

## Settings

| Variable | Default | |
| --- | --- | --- |
| `ACCORD_AGENT_KEY` | required | Server only. |
| `ACCESS_PASSWORD` | | Locks the app: visitors enter it once per browser. Required (12+ characters) on Live. |
| `ACCESS_SECRET` | | 32+ random characters that sign the unlock cookie (`openssl rand -hex 32`). Recommended with `ACCESS_PASSWORD`. |
| `ACCORD_NETWORK` | test | `mainnet` for Live (real money). |
| `AI_GATEWAY_API_KEY` | | A real model locally. On Vercel it isn't needed. |
| `MODEL` | `anthropic/claude-sonnet-5.5` | Any AI Gateway model, or `scripted`. |
| `APPROVE_ABOVE_CENTS` | `50000` | Chat purchases above this ask in the chat. |
| `APPROVAL_CHECK_SECONDS` | `15` | How often a durable purchase waiting for approval is checked. |
| `APPROVAL_MAX_CHECKS` | `480` | How many times (2 hours at 15 seconds). |

Apache-2.0.
