// Accord for LangChain.js: the MCP server's tools (same names, zod schemas and words, from @getaccord/mcp/tools) as
// LangChain tools.
//
//   import { accordTools } from '@getaccord/langchain';
//   const tools = accordTools();              // reads ACCORD_AGENT_KEY from the environment or ./.env
//
// The agent key is never a tool argument or result: the Accord SDK reads it when it signs. Every limit on the key
// (weekly budget, allowed sellers, sign-off, expiry) is enforced by Accord when money moves.
import { tool, type StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { Accord, AccordError, memberLabel, micros, SELLER_CONTENT_NOTE, sellerContent, usd as exactUsd, type Intent, type IntentState, type LinkedPurchase, type LinkStatus } from '@getaccord/sdk';
import { MONEY_MOVING_TOOLS, TOOLS, X402_TOOLS, type ToolName } from '@getaccord/mcp/tools';

export { SELLER_CONTENT_NOTE, sellerContent } from '@getaccord/sdk';
export { MONEY_MOVING_TOOLS, TOOLS, X402_TOOLS, type ToolName } from '@getaccord/mcp/tools';

export const VERSION = '0.1.0';
/** Added to the Accord SDK's user-agent, so purchases made through this package can be counted. */
export const USER_AGENT = `langchain-accord-js/${VERSION}`;
const PRODUCT_NAME = 'Accord';

/** What a model should be told about seller-written text (put it in the system prompt and an evaluator's prompt). */
export const sellerContentNote = () => SELLER_CONTENT_NOTE;

/**
 * What the tools share: one Accord client and the purchases, linked purchases and x402 offers started through them.
 * Never the agent key.
 */
export class AccordSession {
  readonly purchases = new Map<string, Intent>();
  readonly links = new Map<string, LinkedPurchase>();
  readonly offers = new Map<string, any>();
  readonly commits = new Map<string, string>();
  readonly usedHolds = new Map<string, Set<number>>();
  private counter = 0;
  private client?: Accord;

  private opts: { accord?: Accord; url?: string };

  /** `accord`: a client to use (tests pass a stand-in); by default one that adds USER_AGENT to its user-agent. */
  constructor(opts: { accord?: Accord; url?: string } = {}) {
    this.opts = opts;
  }

  get accord(): Accord {
    return (this.client ??= this.opts.accord ?? new Accord({ url: this.opts.url, userAgent: USER_AGENT }));
  }

  addPurchase(intent: Intent): string {
    const id = `purchase_${++this.counter}`;
    this.purchases.set(id, intent);
    return id;
  }

  /** By the handle start_purchase gave, or by the purchase's Accord ID (0x…), which works after a restart. */
  async purchase(id: string): Promise<Intent> {
    const p = this.purchases.get(id);
    if (p) return p;
    if (/^0x[0-9a-fA-F]{1,64}$/.test(id)) {
      const i = await this.accord.resume(id);
      this.purchases.set(id, i);
      return i;
    }
    throw new AccordError('unknown_purchase', `No purchase "${id}" in this session. Start one with start_purchase.`);
  }

  /** By its ID (lnk_…): from this session, or picked up from Accord after a restart. */
  async link(id: string): Promise<LinkedPurchase> {
    const l = this.links.get(id);
    if (l) return l;
    if (/^lnk_[A-Za-z0-9_-]{8,40}$/.test(id)) {
      const lp = await this.accord.resumeLink(id);
      this.links.set(id, lp);
      for (const i of Object.values(lp.members)) if (i.id && !this.purchases.has(i.id)) this.purchases.set(i.id, i);
      return lp;
    }
    throw new AccordError('unknown_link', `No linked purchase "${id}" in this session. Start one with start_linked_purchase.`);
  }
}

// --- Words (the MCP server's) ---

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
/** Agent keys and owner, seller or connect tokens: hidden should any text ever carry one. */
const SECRET = /suiprivkey1[0-9a-z]+|\b(?:own|stk|ctk)_[A-Za-z0-9_-]+/g;
const clean = (t: string) => t.replace(CONTROL, '').replace(SECRET, '[hidden]');
const oneLine = (v: unknown) => String(v ?? '').replace(CONTROL, ' ').replace(/[\r\n]+/g, ' ');
const exact = (dollars: number): bigint => micros(Number.isFinite(dollars) ? String(dollars) : 'x');
const usd = (cents: number | undefined, m?: string | bigint) => exactUsd(m ?? BigInt(cents ?? 0) * 10_000n);
const MIN_MICROS = 100n;
const coinLabel = (c: { symbol?: string; name?: string }) => c.name ?? (['usdsui', 'testusd'].includes(String(c.symbol).toLowerCase()) ? 'Sui Dollar' : String(c.symbol));
const budgetGone = (s: IntentState) => s.status !== 'open' && BigInt(s.budgetMicros ?? BigInt(s.budget ?? 0) * 10_000n) === 0n;

function describe(s: IntentState): string {
  const lines = s.holds.map(
    (h) => `  #${h.index} ${h.seller}: ${usd(h.amount, h.amountMicros)} (${h.type}) — ${h.state}${h.result ? `\n     delivered:\n${sellerContent(h.seller, h.result.slice(0, 400))}` : ''}`,
  );
  return [
    `Status: ${s.status}. Paid ${usd(s.paid, s.paidMicros)}${budgetGone(s) ? '' : ` of a ${usd(s.budget, s.budgetMicros)} budget`}${s.coin ? ` in ${coinLabel(s.coin)}` : ''} (${s.mode === 'all' ? 'all sellers or none' : 'each ready seller'}).`,
    ...lines,
    ...(s.holds.some((h) => h.result) ? [SELLER_CONTENT_NOTE] : []),
    `Public record: ${s.proofUrl}`,
  ].join('\n');
}

const linkText = (s: LinkStatus) =>
  [
    `Linked purchase ${s.id}: ${s.condition}`,
    ...s.members.map((m) => `  ${m.name} (purchase ${m.intentId}): ${memberLabel(m)}${m.toDecide.length ? ` — work to check: ${m.toDecide.map((h) => `#${h.index}`).join(', ')} (get_delivered_work, then accept_work or reject_work with this purchase id)` : ''}`),
    s.evaluation.state === 'met'
      ? `The condition can be met now: settle_linked_purchase pays ${s.evaluation.pay.join(' and ')} and calls off the rest, in one step.`
      : s.evaluation.state === 'impossible'
        ? "The condition can't be met any more: settle_linked_purchase calls everything off (nobody is paid)."
        : 'Not decided yet: wait, check delivered work, or call everything off now with settle_linked_purchase and cancel: true.',
  ].join('\n');

const RULES: Record<string, string> = {
  limit_exceeded: "Refused by this agent key's weekly spending limit. Nothing was paid.",
  seller_not_allowed: "Refused: this agent key isn't allowed to pay that seller. Nothing was paid.",
  awaiting_approval: "Waiting for a person's sign-off. No money was drawn.",
  old_version: 'This agent key was made for an earlier version of the service and no longer works.',
  results_pending: 'Delivered work needs an accept or reject decision before completing.',
  key_revoked: 'Refused: this agent key has been revoked. Nothing was paid.',
  key_expired: 'Refused: this agent key has expired. Nothing was paid.',
  over_budget: "Refused: the holds would exceed this purchase's budget. Nothing was paid.",
  insufficient_balance: "Refused: the account behind this key doesn't have enough money. Nothing was paid.",
  unknown_seller: 'Refused: there is no seller by that name. Nothing was paid.',
  seller_inactive: 'Refused: that seller has stopped accepting payments. Nothing was paid.',
  unknown_agent: 'This agent key is not registered with the service.',
  unknown_purchase: 'There is no purchase by that id in this session.',
  x402_no_accord_option: `Not paid: that seller doesn't accept ${PRODUCT_NAME} payments.`,
  no_holds: 'Nothing to complete: this purchase has no holds (place_holds first, or it was refused).',
  network_error: "Couldn't reach the payment service. This is not a spending rule.",
  invalid_key: "This agent key isn't valid. This is not a spending rule.",
  missing_key: 'No agent key is set up here. This is not a spending rule.',
  awaiting_owner: 'This agent key is waiting for its owner to add it to their account.',
  coin_not_allowed: "Refused: this agent key can't pay in that coin. Nothing was paid.",
  invalid_amount: 'Not started: that amount is not valid. Nothing was paid.',
  invalid_expiry: 'Not started: that expiry is not valid. Nothing was paid.',
  invalid_purchase_ref: 'Not started: that purchase_ref is not valid. Nothing was held or paid.',
  tx_mismatch: "Refused before confirming: the payment service's transaction didn't match what you asked for. Nothing was confirmed or paid; money already held stays held until the purchase is cancelled or expires.",
  intent_mismatch: 'The step ran, but the payment service named a different purchase from the one recorded. Check the purchase before going on.',
  bad_condition: 'Not started: that condition or member list is not valid. Nothing was held or paid.',
  condition_unmet: 'Not settled: the condition is not decided yet. Nothing was paid; wait, check delivered work, or call everything off with settle_linked_purchase and cancel: true.',
  unknown_link: 'There is no linked purchase by that id.',
  already_linked: 'Not started: those purchases already belong to another linked purchase. Nothing new was held or paid.',
  busy_prepare_again: 'The payment service was busy and nothing was changed or paid. Try again in a moment.',
  seller_cap_exceeded: "Refused by the owner's limit for that seller (how much it may be paid in a day, week or 30 days). Nothing was paid.",
  seller_too_often: "Refused by the owner's limit for that seller (how often it may be paid). Nothing was paid; don't retry it.",
  not_as_approved: 'Refused: the owner approved a different item for this purchase. Nothing was paid.',
  work_under_review: 'Not settled: delivered work in a member being called off is still under review. Nothing was changed.',
};
const NOT_POLICY = new Set(['unknown_purchase', 'no_holds', 'results_pending', 'network_error', 'invalid_key', 'missing_key', 'awaiting_owner', 'invalid_amount', 'invalid_expiry', 'invalid_purchase_ref', 'unknown_link', 'already_linked', 'work_under_review']);
const INTENT_IN_TEXT = /\bintent 0x[0-9a-f]{16,}\b/gi;

/** A refusal or failure as the model reads it: what happened and the rule. Never a crash, never a key or token. */
export function refused(e: unknown): string {
  const code = (e as AccordError)?.code ?? '';
  const detail = String((e as Error)?.message ?? e).replace(/^\w+: /, '');
  const lead = RULES[code] ?? (code ? `Refused (${code}).` : 'Something went wrong; this is not a spending rule.');
  const rule =
    code === 'awaiting_approval'
      ? `${detail.split(/ (?:Place holds again|The key's owner approves it)/)[0].replace(INTENT_IN_TEXT, 'this purchase')} Ask the user to approve it; splitting the purchase won't avoid this.`
      : code === 'results_pending'
        ? `${detail.split(' delivered work')[0]} delivered work: read it with get_delivered_work, then accept_work or reject_work for each, then complete_purchase.`
        : code === 'network_error'
          ? 'Nothing new was paid. Try again in a minute; if it keeps failing, tell the user.'
          : code === 'old_version'
            ? 'Ask the user to make a new test key (npx @getaccord/cli init --force).'
            : code === 'missing_key'
              ? 'Ask the user to run npx @getaccord/cli init in this folder (it writes the key to .env), or to set ACCORD_AGENT_KEY.'
              : detail.replace(INTENT_IN_TEXT, 'this purchase');
  const policy = code in RULES && !NOT_POLICY.has(code);
  return clean(`${lead}\nRule: ${rule}` + (policy ? `\nThese limits are enforced by ${PRODUCT_NAME}, not by you; don't try to work around them. Tell the user what was refused and why.` : ''));
}

const fail = (code: string, message: string) => new AccordError(code, message);

// --- Handlers: the MCP server's, over a session ---

type Handlers = { [K in ToolName]: (s: AccordSession, args: any) => Promise<string> };

const weekLeft = (w: any) =>
  BigInt(w.budgetMicros ?? BigInt(w.budget) * 10_000n) - BigInt(w.spentMicros ?? BigInt(w.spent) * 10_000n) - BigInt(w.heldMicros ?? BigInt(w.held) * 10_000n);

const HANDLERS: Handlers = {
  async get_spending_limits(s) {
    const b = await s.accord.balance();
    const w = b.weekly;
    const left = weekLeft(w);
    return [
      `Available: ${usd(b.available, b.availableMicros)}`,
      ...(b.coins && b.coins.length > 1 ? [`By coin: ${b.coins.map((c) => `${coinLabel(c)} ${usd(c.available, c.availableMicros)}`).join(', ')}`] : []),
      `Weekly budget: ${usd(w.budget, w.budgetMicros)} — paid ${usd(w.spent, w.spentMicros)}, held ${usd(w.held, w.heldMicros)}, left ${usd(0, left > 0n ? left : 0n)}`,
      ...(b.signOff
        ? [
            `Without a person's sign-off: ${usd(b.signOff.unapprovedLast24h, b.signOff.unapprovedLast24hMicros)} of ${usd(b.signOff.limit, b.signOff.limitMicros)} used in the last 24 hours (${usd(b.signOff.left, b.signOff.leftMicros)} left). ` +
              'A purchase that would go past it waits for approval.',
          ]
        : []),
      b.revoked ? 'This key is REVOKED: no new payments.' : 'Key is active.',
      `May pay: ${(b.allowedSellers ?? []).length ? b.allowedSellers!.map((x) => `${x.active ? x.name : `${x.name} (paused)`}${x.rule ? ` (${x.rule.description}; ${usd(x.rule.used, x.rule.usedMicros)} and ${x.rule.usedCount} used)` : ''}`).join(', ') : 'no sellers yet'}.`,
      'Sellers outside that list are refused. find_sellers shows what each seller sells.',
    ].join('\n');
  },

  async find_sellers(s, { search }) {
    const list = await s.accord.listSellers({ query: search });
    if (!list.length) return search ? `No seller mentions "${search}".` : 'No sellers listed.';
    const price = (o: any) => (o.price !== undefined ? usd(o.price, o.priceMicros) : o.priceFrom !== undefined ? `${usd(o.priceFrom, o.priceFromMicros)}–${usd(o.priceTo, o.priceToMicros)}` : 'price on request');
    return (
      list
        .map((x) =>
          [
            `${oneLine(x.seller)}${x.active ? '' : ' (paused: not taking payments)'} — ${x.allowed ? 'this key may pay it' : `not allowed: ${oneLine(x.howToAllow)}`}`,
            sellerContent(x.seller, [...(x.description ? [oneLine(x.description)] : []), ...x.offers.map((o) => `- ${oneLine(o.name)}: ${price(o)}, paid ${o.paidOn === 'delivery' ? 'on delivery (accept the work first)' : 'on confirm'}`)].join('\n')),
          ].join('\n'),
        )
        .join('\n') + `\n${SELLER_CONTENT_NOTE}`
    );
  },

  async start_linked_purchase(s, { condition, members, expires_in, purchase_ref }) {
    const link = await s.accord.link({
      condition,
      ...(expires_in ? { expiresIn: expires_in } : {}),
      ...(purchase_ref ? { purchaseRef: purchase_ref } : {}),
      members: Object.fromEntries(members.map((m: any) => [m.name, { holds: m.holds.map((h: any) => ({ seller: h.seller, amountMicros: exact(h.amount_usd), type: h.type, ref: h.note })) }])),
    });
    s.links.set(link.id, link);
    for (const i of Object.values(link.members)) if (i.id) s.purchases.set(i.id, i);
    return linkText(await link.status());
  },

  async linked_purchase_status(s, { link_id, wait_seconds }) {
    const l = await s.link(link_id);
    return linkText(wait_seconds ? await l.wait({ timeout: `${wait_seconds}s` }) : await l.status());
  },

  async settle_linked_purchase(s, { link_id, cancel, reject_undecided }) {
    const l = await s.link(link_id);
    const r = cancel ? await l.cancel({ rejectUndecided: reject_undecided }) : await l.settle({ rejectUndecided: reject_undecided });
    return r.status === 'paid'
      ? `Settled in one step: paid ${r.paid.join(' and ')}; called off ${r.cancelled.join(', ') || 'nothing'}.`
      : `Called off: ${String(r.reason ?? 'nobody was paid').replace(/^condition_impossible: /, '').replace(/[.\s]*$/, '.')} Held money goes back to the owner.`;
  },

  async start_purchase(s, { budget_usd, coin, mode, expires_in_minutes, purchase_ref: ref, reason, alternatives, fee_declared }) {
    const budget = exact(budget_usd);
    if (budget < MIN_MICROS) throw fail('invalid_amount', 'The smallest purchase is $0.0001.');
    const b = await s.accord.balance();
    if (coin) {
      const want = String(coin).toUpperCase();
      if (!b.coins?.find((x) => x.symbol.toUpperCase() === want || x.type === coin)) {
        throw fail('coin_not_allowed', `This agent key can pay in ${(b.coins ?? []).map((x) => x.symbol).join(', ') || 'the usual dollar coin'}, not ${coin}. Leave coin out to use the usual one.`);
      }
    }
    const left = weekLeft(b.weekly);
    if (budget > left) throw fail('limit_exceeded', `${usd(0, budget)} is more than the ${usd(0, left > 0n ? left : 0n)} left of this key's weekly budget.`);
    const intent = await s.accord.intent({
      budgetMicros: budget,
      coin,
      mode,
      expiresIn: `${expires_in_minutes}m`,
      ...(ref ? { purchaseRef: ref } : {}),
      ...(reason ? { reason } : {}),
      ...(alternatives?.length ? { alternatives: alternatives.map((a: any) => ({ name: a.name, ...(a.price_usd !== undefined ? { priceMicros: exact(a.price_usd) } : {}) })) } : {}),
      ...(fee_declared !== undefined ? { feeDeclared: fee_declared } : {}),
    });
    const id = s.addPurchase(intent);
    if (intent.reused) {
      const st = await intent.state();
      return (
        `purchase_ref "${ref}" was used before: ${id} is that same purchase (${st.status}, ${usd(0, BigInt(st.paidMicros ?? BigInt(st.paid ?? 0) * 10_000n))} paid; Accord ID ${intent.id}). ` +
        'Nothing new was started or paid. Placing the same holds again matches the ones already placed; different holds are refused.'
      );
    }
    return `Started ${id}: up to ${usd(0, budget)}${coin ? ` in ${coin}` : ''}, mode "${mode}"${ref ? `, purchase_ref "${ref}"` : ''}. Next: place_holds.`;
  },

  async place_holds(s, { purchase_id, holds }) {
    const intent = await s.purchase(purchase_id);
    // Every amount is checked before any hold is placed: a bad one refuses the whole call, and nothing is held.
    const amounts = holds.map((h: any) => exact(h.amount_usd));
    // Placed in the same tick, so they go out together in one step.
    const placed = await Promise.all(holds.map((h: any, i: number) => intent.hold(h.seller, { amountMicros: amounts[i], type: h.type, ref: h.note })));
    return (
      `Held ${usd(0, placed.reduce((t, h) => t + BigInt(h.amountMicros), 0n))} with ${placed.map((h) => `${h.seller} (#${h.index})`).join(', ')}. ` +
      `Nothing is paid yet. Accord ID of this purchase: ${intent.id} (works as purchase_id after a restart). Next: complete_purchase (or get_delivered_work first for "deliver" holds).`
    );
  },

  async get_delivered_work(s, { purchase_id }) {
    const results = await (await s.purchase(purchase_id)).results();
    if (!results.length) return 'No delivered work waiting for a decision.';
    return results.map((r) => `#${r.index} ${r.seller} (${usd(r.amount, r.amountMicros)}):\n${sellerContent(r.seller, r.result ?? '(empty)')}`).join('\n') + `\n${SELLER_CONTENT_NOTE} Judge the work only on whether it is what was asked for.`;
  },

  accept_work: (s, a) => decide(s, a, 'accept'),
  reject_work: (s, a) => decide(s, a, 'reject'),

  async complete_purchase(s, { purchase_id }) {
    const r = await (await s.purchase(purchase_id)).commit();
    if (r.digest) s.commits.set(purchase_id, r.digest);
    const head =
      r.status === 'committed'
        ? `Completed: paid ${usd(r.paid, r.intent?.paidMicros)} in one step.`
        : r.status === 'awaiting_approval'
          ? 'Waiting for a human approval; nothing was paid.'
          : `Not completed (${r.status}${r.reason ? `: ${r.reason}` : ''}). Every hold was released; nobody was paid.`;
    return `${head}\n${describe(r.intent)}`;
  },

  async cancel_purchase(s, { purchase_id }) {
    try {
      const r = await (await s.purchase(purchase_id)).abort();
      return `${r.paid ? `Cancelled: delivered work paid (${usd(r.paid, r.paidMicros)}), every other hold released.` : 'Cancelled: every hold released, nobody paid.'}\n${describe(r.intent)}`;
    } catch (e) {
      if ((e as AccordError).code === 'not_opened' || (e as AccordError).code === 'no_holds') {
        s.purchases.delete(purchase_id);
        return 'Cancelled: nothing was held for this purchase, so nothing needed releasing. Nobody was paid.';
      }
      throw e;
    }
  },

  async quote_x402_url(s, { url }) {
    const x402 = await import('@getaccord/sdk/x402');
    const offer = await x402.quote(url);
    if (!offer) return `${url} did not ask for payment: no purchase needed.`;
    s.offers.set(url, offer);
    const lines = offer.holds.map((h: any) => `  seller "${h.seller}", amount_usd ${exactUsd(h.micros).slice(1).replace(/,/g, '')}`);
    return [`${url} costs ${usd(0, offer.micros)}. To buy it, start_purchase${offer.coin ? ` (coin "${offer.coin}")` : ''}, then place_holds with:`, ...lines, 'then complete_purchase, then fetch_x402_resource.'].join('\n');
  },

  async fetch_x402_resource(s, { purchase_id, url }) {
    const x402 = await import('@getaccord/sdk/x402');
    const offer = s.offers.get(url);
    if (!offer) return `Price ${url} with quote_x402_url first.`;
    const intent = await s.purchase(purchase_id);
    const digest = s.commits.get(purchase_id);
    if (!digest) return 'That purchase has not been completed and paid yet.';
    const state = await intent.state();
    // Each paid hold pays for one resource: a hold already used for another URL is never offered again.
    const used = s.usedHolds.get(purchase_id) ?? new Set<number>();
    const picked = new Set<number>();
    const indexes = offer.holds.map((h: any) => {
      const hold = state.holds.find((x) => x.seller === h.seller && x.state === 'paid' && BigInt(x.amountMicros ?? 0) === h.micros && !used.has(x.index) && !picked.has(x.index));
      if (hold) picked.add(hold.index);
      return hold?.index;
    });
    if (indexes.some((i: number | undefined) => i === undefined)) throw fail('no_paid_hold', `That purchase has no unused paid hold for ${url}'s seller at its price. Nothing more was paid.`);
    for (const i of picked) used.add(i);
    s.usedHolds.set(purchase_id, used);
    const res = await x402.fetchPaid(offer, intent.id!, digest, indexes as number[]);
    if (!res.ok) for (const i of picked) used.delete(i);
    const text = sellerContent(offer.holds[0]?.seller ?? 'x402', (await res.text()).slice(0, 4000));
    if (res.ok) return `HTTP ${res.status}\n${text}\n${SELLER_CONTENT_NOTE}`;
    throw fail('seller_refused_proof', `The seller refused the proof (HTTP ${res.status}). Nothing more was paid.\n${text}\n${SELLER_CONTENT_NOTE}`);
  },
};

async function decide(s: AccordSession, { purchase_id, hold_number }: { purchase_id: string; hold_number: number }, verb: 'accept' | 'reject') {
  const intent = await s.purchase(purchase_id);
  // Checked first, so a wrong number gets a plain answer rather than a failed transaction.
  const waiting = (await intent.state()).holds.find((h) => h.index === hold_number);
  if (!waiting || waiting.state !== 'submitted') throw fail('nothing_to_decide', `Hold #${hold_number} has no delivered work waiting for a decision. Use get_delivered_work to see which do.`);
  await (verb === 'accept' ? intent.accept(hold_number) : intent.reject(hold_number));
  return verb === 'accept' ? `Accepted #${hold_number}.` : `Rejected #${hold_number}; its money is back.`;
}

export type AccordToolsOptions = {
  /** Also the tools for web resources that charge per request (quote_x402_url, fetch_x402_resource). Off by default. */
  x402?: boolean;
  /** Only these tools, by name. */
  include?: ToolName[];
  /** Share one session between tool sets or with your code. */
  session?: AccordSession;
};

/**
 * Accord's tools for a LangChain.js agent: the same names, zod schemas and words as Accord's MCP server. A refusal
 * comes back as the tool's answer, quoting the rule (the tool never throws for it).
 */
export function accordTools(opts: AccordToolsOptions = {}): StructuredToolInterface[] {
  const session = opts.session ?? new AccordSession();
  let names = (Object.keys(TOOLS) as ToolName[]).filter((n) => opts.x402 || !X402_TOOLS.includes(n));
  if (opts.include) {
    const unknown = opts.include.filter((n) => !names.includes(n));
    if (unknown.length) throw new Error(`Not Accord tools${opts.x402 ? '' : ' (x402 tools need x402: true)'}: ${unknown.join(', ')}.`);
    names = names.filter((n) => opts.include!.includes(n));
  }
  return names.map((name) => {
    const spec = TOOLS[name] as { description: string; inputSchema?: z.ZodRawShape; annotations?: object };
    return tool(
      async (args: unknown) => {
        try {
          return clean(await HANDLERS[name](session, args ?? {}));
        } catch (e) {
          return refused(e);
        }
      },
      {
        name,
        description: spec.description,
        schema: z.object(spec.inputSchema ?? {}),
        metadata: { ...(spec.annotations ?? {}), movesMoney: MONEY_MOVING_TOOLS.includes(name) },
      },
    ) as unknown as StructuredToolInterface;
  });
}
