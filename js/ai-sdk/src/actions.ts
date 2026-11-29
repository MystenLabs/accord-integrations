// The Accord calls behind each tool, as plain async functions. accordTools() wraps them as AI SDK tools;
// a WorkflowAgent calls them from its own 'use step' functions (see the README), so each runs as a durable step.
//
// The agent key comes only from ACCORD_AGENT_KEY on the server. No function here takes it as input or returns it.
import {
  Accord,
  AccordError,
  LinkedPurchase,
  SELLER_CONTENT_NOTE,
  dashboardFor,
  micros,
  sellerContent,
  type HoldInfo,
  type Intent,
  type IntentState,
  type LinkStatus,
} from '@getaccord/sdk';
import { dollars, type ItemView, type PurchaseView } from './view.ts';
import { USER_AGENT } from './version.ts';

/** Every purchase made through this package has a purchaseRef starting with this. */
export const PURCHASE_REF_PREFIX = 'aisdk:';

export type AccordContext = {
  /** The Accord client. Defaults to one for ACCORD_URL (the test service when unset). */
  accord?: Accord;
  /** The tool call's ID: the default purchaseRef, so a replayed call is the same purchase. */
  toolCallId?: string;
  /** How long to wait for sellers to answer, in seconds (default 60). */
  waitSeconds?: number;
};

// --- The agent key ---

/**
 * The agent key, from ACCORD_AGENT_KEY. Refuses to run in a browser, with the key in a NEXT_PUBLIC_ variable, or with
 * the owner token in the same deployment (an agent that holds its owner's token could approve its own spending).
 */
export function agentKey(env: Record<string, string | undefined> = process.env): string {
  if (typeof (globalThis as { window?: unknown }).window !== 'undefined') {
    throw new AccordError('server_only', '@getaccord/ai-sdk runs on the server only (a Node route or step), never in the browser.');
  }
  if (env.NEXT_PUBLIC_ACCORD_AGENT_KEY) {
    throw new AccordError('key_exposed', 'Remove NEXT_PUBLIC_ACCORD_AGENT_KEY: NEXT_PUBLIC_ variables are sent to every browser. Use ACCORD_AGENT_KEY.');
  }
  if (env.ACCORD_OWNER_TOKEN) {
    throw new AccordError(
      'owner_token_in_app',
      "ACCORD_OWNER_TOKEN is set here. The owner token approves the agent's spending, so it must never be in the agent's deployment. Remove it; approve purchases in the Accord dashboard.",
    );
  }
  const key = env.ACCORD_AGENT_KEY?.trim();
  if (!key) {
    throw new AccordError(
      'no_agent_key',
      'Set ACCORD_AGENT_KEY on the server (on Vercel, a Sensitive environment variable). Get one with a pairing code from your Accord dashboard (Agents → Connect an agent): npx @getaccord/cli@latest init --code <your code>, then add the key in Agents.',
    );
  }
  return key;
}

let shared: Accord | undefined;
const client = (ctx: AccordContext) => ctx.accord ?? (shared ??= new Accord({ userAgent: USER_AGENT }));

// --- Sellers' own names ---

const NAMES_TTL_MS = 5 * 60_000;
const namesCache = new WeakMap<Accord, { at: number; names: Promise<Record<string, string>> }>();

/** Each seller's own name for people ("SkyFare"), from Accord's public directory; cached for 5 minutes. Never throws. */
export function sellerNames(ctx: AccordContext = {}): Promise<Record<string, string>> {
  const accord = client(ctx);
  const hit = namesCache.get(accord);
  if (hit && Date.now() - hit.at < NAMES_TTL_MS) return hit.names;
  const names = accord
    .listSellers({ includeKeyCheck: false })
    .then((list) => Object.fromEntries(list.filter((x) => x.displayName).map((x) => [x.seller, oneLine(x.displayName)])))
    .catch(() => ({}) as Record<string, string>);
  namesCache.set(accord, { at: Date.now(), names });
  return names;
}

const withNames = (items: ItemView[], names: Record<string, string>) => items.map((i) => (i.name || !names[i.seller] ? i : { ...i, name: names[i.seller] }));

// --- Money and text ---

/** Exact dollars from the model (up to 6 decimals); anything else is refused, never rounded. */
const exact = (usd: number): bigint => micros(Number.isFinite(usd) ? String(usd) : 'x');
const microsOf = (cents: number, m?: string) => (m !== undefined ? BigInt(m) : BigInt(Math.round(cents ?? 0)) * 10_000n);
/** Control and bidi characters dropped from service and seller text. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
const clean = (s: unknown, max = 2000) => String(s ?? '').replace(CONTROL, ' ').slice(0, max);
const oneLine = (s: unknown) => clean(s, 400).replace(/[\r\n]+/g, ' ');
/** Service text as a sentence for people: one line, ending in a full stop, in Accord's words ("approval", never "sign-off"). */
const sentence = (s: unknown) => {
  const t = oneLine(s).trim().replace(/\bsign-off\b/gi, 'approval').replace(/\bsigned\b/gi, 'confirmed');
  return t && !/[.!?]$/.test(t) ? `${t}.` : t;
};

/** A purchaseRef with the package prefix: the model's own (an order ID), else the tool call's ID. */
export function purchaseRefFor(given: string | undefined, toolCallId: string | undefined): string {
  const raw = given?.trim() || toolCallId || '';
  if (!raw) throw new AccordError('invalid_purchase_ref', 'Give the purchase a purchaseRef (the order or task it is for).');
  const ref = raw.startsWith(PURCHASE_REF_PREFIX) ? raw : `${PURCHASE_REF_PREFIX}${raw}`;
  // The SDK takes 1 to 200 printable characters.
  return ref.replace(/[^\x20-\x7e]/g, '-').slice(0, 200);
}

// --- Refusals, in plain words ---

const RULES: Record<string, string> = {
  limit_exceeded: "Refused by this agent key's weekly spending limit. Nothing was paid.",
  seller_not_allowed: "Refused: this agent key isn't allowed to pay that seller. Nothing was paid.",
  key_revoked: 'Refused: this agent key has been turned off. Nothing was paid.',
  key_expired: 'Refused: this agent key has expired. Nothing was paid.',
  over_budget: "Refused: the items cost more than this purchase's budget. Nothing was paid.",
  insufficient_balance: "Refused: the account behind this key doesn't have enough money. Nothing was paid.",
  unknown_seller: 'Refused: there is no seller by that name. Nothing was paid.',
  seller_inactive: 'Refused: that seller has stopped taking payments. Nothing was paid.',
  seller_cap_exceeded: "Refused by the owner's limit for that seller. Nothing was paid.",
  seller_too_often: "Refused by the owner's limit on how often that seller may be paid. Nothing was paid; don't retry it.",
  not_as_approved: 'Refused: the owner approved different items for this purchase. Nothing was paid.',
  duplicate_purchase_ref: 'Refused: that purchaseRef is already a purchase with different items. Nothing new was paid.',
  coin_not_allowed: "Refused: this agent key can't pay in that coin. Nothing was paid.",
  invalid_amount: 'Not started: that amount is not valid. Nothing was paid.',
  bad_condition: 'Not started: that condition or member list is not valid. Nothing was held or paid.',
  tx_mismatch: "Refused before confirming: the payment service's step didn't match what was asked. Nothing was paid.",
  network_error: "Couldn't reach Accord. This is not a spending rule; nothing new was paid. Try again in a minute.",
  old_version: 'This agent key was made for an earlier version of Accord. Make a new one: npx @getaccord/cli init --force.',
  awaiting_owner: 'This agent key is waiting for its owner to add it to their account in the Accord dashboard.',
  plan_left:
    "Not paid yet: this purchase was approved as a set of items, and some of them aren't held yet. Call buyTogether again with the same purchaseRef and every approved item, or call it off with callOff. Nothing was paid.",
};
/** Codes that are the owner's limits: the model is told not to work around them. */
const POLICY = new Set(['limit_exceeded', 'seller_not_allowed', 'key_revoked', 'key_expired', 'seller_cap_exceeded', 'seller_too_often', 'not_as_approved', 'coin_not_allowed']);

/** An error as plain words for people and the model, and its code. Never the key, never a stack. */
export function explain(e: unknown): { code: string; reason: string; message: string } {
  const err = e as AccordError;
  const code = typeof err?.code === 'string' ? err.code : '';
  const detail = oneLine(String(err?.message ?? e).replace(/^\w+: /, '')).replace(/\bintent 0x[0-9a-f]{16,}\b/gi, 'this purchase');
  const lead = RULES[code] ?? (code ? `Refused (${code}).` : 'Something went wrong; this is not a spending rule.');
  // Codes whose own line already says everything: the service's wording isn't added (it may use words we avoid).
  const own = code === 'plan_left';
  const reason = sentence(detail && detail !== lead && !own ? `${lead} ${detail}` : lead);
  const message = POLICY.has(code)
    ? `${reason}\nThese limits are enforced by Accord, not by you; don't try to work around them. Tell the user what was refused and why.`
    : reason;
  return { code: code || 'error', reason, message };
}

// --- Views ---

function itemsOf(state: IntentState, member?: string): ItemView[] {
  return state.holds.map((h: HoldInfo & { ref?: string; sellerName?: string }) => ({
    seller: h.seller,
    ...(h.sellerName ? { name: oneLine(h.sellerName) } : {}),
    amount: dollars(microsOf(h.amount, h.amountMicros)),
    amountMicros: microsOf(h.amount, h.amountMicros).toString(),
    ...(h.ref ? { note: oneLine(h.ref) } : {}),
    type: h.type,
    state: h.state,
    hold: h.index,
    ...(member ? { member } : {}),
    ...(typeof h.result === 'string' ? { work: clean(h.result) } : {}),
  }));
}

const plannedItems = (items: ItemInput[]): ItemView[] =>
  items.map((i) => ({ seller: i.seller, amount: dollars(exact(i.amountUsd)), amountMicros: exact(i.amountUsd).toString(), ...(i.note ? { note: oneLine(i.note) } : {}), type: i.type ?? 'reserve', state: 'planned' }));

const sumOf = (items: ItemView[]) => items.reduce((s, i) => s + BigInt(i.amountMicros), 0n);

/** The text the model reads: what happened, each item, delivered work marked as seller content, the next step. */
function describe(v: Omit<PurchaseView, 'message'>, head: string, next?: string): string {
  const lines = v.items.map(
    (i) =>
      `  ${i.member ? `[${i.member}] ` : ''}#${i.hold ?? '-'} ${i.seller}: ${i.amount}${i.note ? ` (${i.note})` : ''}, ${i.type}, ${i.state}` +
      (i.work !== undefined ? `\n${sellerContent(i.seller, i.work.slice(0, 1500))}` : ''),
  );
  return [
    head,
    ...lines,
    ...(v.items.some((i) => i.work !== undefined) ? [SELLER_CONTENT_NOTE] : []),
    ...(v.purchaseRef ? [`purchaseRef: ${v.purchaseRef} (use this same purchaseRef to retry or continue; nothing is paid twice)`] : []),
    ...(v.linkId ? [`linkId: ${v.linkId}`] : []),
    ...(v.proofUrl ? [`Public record: ${v.proofUrl}`] : []),
    ...(next ? [next] : []),
  ].join('\n');
}

function view(v: Omit<PurchaseView, 'message'>, head: string, next?: string): PurchaseView {
  return { ...v, message: describe(v, head, next) };
}

/** The service doesn't send a hold's note back: take it from the items asked for (same seller and amount). */
function addNotes(items: ItemView[], asked?: ItemView[]): ItemView[] {
  if (!asked?.length) return items;
  const left = [...asked];
  return items.map((i) => {
    if (i.note) return i;
    const n = left.findIndex((a) => a.seller === i.seller && a.amountMicros === i.amountMicros && (a.member ?? '') === (i.member ?? ''));
    if (n < 0) return i;
    const [a] = left.splice(n, 1);
    return a.note ? { ...i, note: a.note } : i;
  });
}

function fromState(s: IntentState, ref: string | undefined, extra: Partial<PurchaseView> = {}, asked?: ItemView[]): PurchaseView {
  const items = addNotes(itemsOf(s), asked);
  const base = {
    kind: 'purchase' as const,
    purchaseRef: ref,
    purchaseId: s.id,
    mode: s.mode,
    total: dollars(sumOf(items)),
    items,
    proofUrl: s.proofUrl || undefined,
  };
  const paid = microsOf(s.paid, s.paidMicros);
  if (s.status === 'committed') {
    return view({ ...base, state: 'paid', paid: dollars(paid), ...extra }, `Paid ${dollars(paid)} in one step.`);
  }
  if (s.status === 'aborted' || s.status === 'expired') {
    const why = sentence(extra.reason ?? (s.status === 'expired' ? 'Its deadline passed.' : 'It was called off.'));
    return view(
      { ...base, ...extra, state: 'came_back', paid: dollars(paid), reason: why },
      paid > 0n ? `Called off: ${why} Accepted work was paid (${dollars(paid)}); every other hold came back.` : `Not paid: ${why} Every hold came back; nobody was paid.`,
    );
  }
  if (s.status === 'awaiting_approval') return awaiting(base, ref);
  if (items.some((i) => i.state === 'submitted')) {
    return view(
      { ...base, state: 'review', ...extra },
      'Sellers delivered work. Nothing is paid yet.',
      'Check each delivered work against what was asked, then call reviewWork with this purchaseRef: accept good work, reject poor work. Accepted work is paid; rejected work is not.',
    );
  }
  return view({ ...base, state: 'held', ...extra }, 'Money is held with the sellers. Nothing is paid yet.');
}

function awaiting(base: Omit<PurchaseView, 'message' | 'state'>, ref: string | undefined, accord?: Accord, detail?: string): PurchaseView {
  const approveUrl = `${dashboardFor((accord ?? client({})).url)}/approvals`;
  return view(
    { ...base, state: 'awaiting_approval', approveUrl, reason: detail },
    `Waiting for a person's approval in Accord. No money was drawn.${detail ? ` ${detail}` : ''}`,
    `Ask the user to approve it in Accord (${approveUrl}), then call buyTogether again with the same items and purchaseRef ${ref}. Splitting the purchase won't avoid the approval.`,
  );
}

function refusedView(e: unknown, base: Omit<PurchaseView, 'message' | 'state'>): PurchaseView {
  const x = explain(e);
  return { ...base, state: 'refused', code: x.code, reason: x.reason, message: x.message };
}

// --- Inputs ---

export type ItemInput = { seller: string; amountUsd: number; note?: string; type?: 'reserve' | 'deliver' };

export type BuyTogetherInput = {
  items: ItemInput[];
  mode?: 'all' | 'each';
  purchaseRef?: string;
  budgetUsd?: number;
  reason?: string;
  expiresInMinutes?: number;
};

export type ReviewInput = {
  purchaseRef?: string;
  linkId?: string;
  decisions: { hold: number; accept: boolean; member?: string }[];
  /** Pay the accepted work now (default true). */
  complete?: boolean;
};

export type LinkedInput = {
  condition: string;
  /** This linked purchase's own key; each member gets "{purchaseRef}/{member}". Defaults to the tool call's ID. */
  purchaseRef?: string;
  members: { name: string; items: ItemInput[] }[];
  expiresInMinutes?: number;
};

// --- Actions ---

/** Accord's seller directory, with whether this key may pay each seller. Seller text is marked as seller content. */
export async function findSellers(input: { search?: string }, ctx: AccordContext = {}) {
  const key = agentKey();
  try {
    const list = await client(ctx).listSellers({ key, query: input.search });
    const sellers = list.map((s) => ({
      seller: s.seller,
      name: oneLine(s.displayName || s.seller),
      active: s.active,
      allowed: !!(s as { allowed?: boolean }).allowed,
      howToAllow: (s as { howToAllow?: string }).howToAllow ? oneLine((s as { howToAllow?: string }).howToAllow) : undefined,
      description: oneLine(s.description),
      offers: s.offers.map((o) => ({
        name: oneLine(o.name),
        paidOn: o.paidOn,
        price:
          o.price !== undefined
            ? dollars(microsOf(o.price, o.priceMicros))
            : o.priceFrom !== undefined
              ? `${dollars(microsOf(o.priceFrom, o.priceFromMicros))}–${dollars(microsOf(o.priceTo ?? 0, o.priceToMicros))}`
              : 'price on request',
      })),
    }));
    const message = sellers.length
      ? sellers
          .map(
            (s) =>
              `${s.seller}${s.active ? '' : ' (paused)'}: ${s.allowed ? 'this key may pay it' : `not allowed (${s.howToAllow ?? "its owner allows it"})`}\n` +
              sellerContent(s.seller, [s.description, ...s.offers.map((o) => `- ${o.name}: ${o.price}, paid ${o.paidOn === 'delivery' ? 'once you accept delivered work (type "deliver")' : 'when the seller confirms (type "reserve")'}`)].filter(Boolean).join('\n')),
          )
          .join('\n') + `\n${SELLER_CONTENT_NOTE}`
      : input.search
        ? `No seller mentions "${input.search}".`
        : 'No sellers listed.';
    return { sellers, message };
  } catch (e) {
    const x = explain(e);
    return { sellers: [], code: x.code, message: x.message };
  }
}

/** What this key may still spend: available money, the weekly budget, the approval line, and the sellers it may pay. */
export async function checkLimits(_input: Record<string, never> = {}, ctx: AccordContext = {}) {
  const key = agentKey();
  try {
    const b = await client(ctx).balance(key);
    const w = b.weekly;
    const left = microsOf(w.budget, w.budgetMicros) - microsOf(w.spent, w.spentMicros) - microsOf(w.held, w.heldMicros);
    const so = b.signOff as undefined | { limit: number; limitMicros?: string; left: number; leftMicros?: string; unapprovedLast24h: number; unapprovedLast24hMicros?: string };
    const out = {
      available: dollars(microsOf(b.available, (b as { availableMicros?: string }).availableMicros)),
      weeklyBudget: dollars(microsOf(w.budget, w.budgetMicros)),
      paidThisWeek: dollars(microsOf(w.spent, w.spentMicros)),
      heldThisWeek: dollars(microsOf(w.held, w.heldMicros)),
      leftThisWeek: dollars(left > 0n ? left : 0n),
      ...(so ? { withoutApprovalLeft: dollars(microsOf(so.left, so.leftMicros)), approvalLine: dollars(microsOf(so.limit, so.limitMicros)) } : {}),
      active: !b.revoked,
      sellers: (b.allowedSellers ?? []).map((s) => ({ seller: s.name, active: s.active, ...(s.rule ? { limit: oneLine(s.rule.description) } : {}) })),
    };
    const message = [
      `Available: ${out.available}. Weekly budget ${out.weeklyBudget}: paid ${out.paidThisWeek}, held ${out.heldThisWeek}, left ${out.leftThisWeek}.`,
      ...(so ? [`Without a person's approval: ${out.withoutApprovalLeft} left of ${out.approvalLine} in any 24 hours. A purchase past that waits for approval.`] : []),
      out.active ? 'The key is active.' : 'This key is turned off: no new payments.',
      `May pay: ${out.sellers.map((s) => `${s.seller}${s.active ? '' : ' (paused)'}${s.limit ? ` (${s.limit})` : ''}`).join(', ') || 'no sellers yet'}. Others are refused.`,
    ].join('\n');
    return { ...out, message };
  } catch (e) {
    const x = explain(e);
    return { code: x.code, message: x.message };
  }
}

/** The purchase a purchaseRef opened, picked up again on this server (another request, a restart, a retried step). */
async function resumeByRef(ref: string, ctx: AccordContext): Promise<Intent | undefined> {
  const key = agentKey();
  const id = await client(ctx).intentByPurchaseRef(ref, key);
  return id ? client(ctx).resume(id, { key }) : undefined;
}

/**
 * Holds money with several sellers, then pays them together in one step (mode "all": everyone or nobody; "each": whoever is
 * ready). Yields each stage (holding → held → paid / came back) for the chat UI; the last value is the result.
 * Delivered work ("deliver" items) stops at "review": decide with reviewWork.
 */
export async function* buyTogetherSteps(input: BuyTogetherInput, ctx: AccordContext = {}): AsyncGenerator<PurchaseView, PurchaseView> {
  const key = agentKey();
  const accord = client(ctx);
  let ref: string | undefined;
  const planned = withNames(
    (() => {
      try {
        return plannedItems(input.items);
      } catch {
        return [];
      }
    })(),
    await sellerNames(ctx),
  );
  const base = { kind: 'purchase' as const, mode: input.mode ?? 'all', total: dollars(sumOf(planned)), items: planned };
  try {
    ref = purchaseRefFor(input.purchaseRef, ctx.toolCallId);
    if (!input.items.length) throw new AccordError('invalid_amount', 'Name at least one item.');
    const amounts = input.items.map((i) => exact(i.amountUsd));
    const budget = input.budgetUsd !== undefined ? exact(input.budgetUsd) : amounts.reduce((s, a) => s + a, 0n);
    yield view({ ...base, purchaseRef: ref, state: 'holding' }, 'Holding money with the sellers. Nothing is paid yet.');

    let intent = await accord.intent({
      key,
      budgetMicros: budget,
      mode: input.mode ?? 'all',
      expiresIn: `${input.expiresInMinutes ?? 15}m`,
      purchaseRef: ref,
      ...(input.reason ? { reason: input.reason.slice(0, 280) } : {}),
    });
    try {
      await Promise.all(input.items.map((i, n) => intent.hold(i.seller, { amountMicros: amounts[n], type: i.type ?? 'reserve', ref: (i.note ?? '').slice(0, 200) })));
    } catch (e) {
      if ((e as AccordError)?.code === 'awaiting_approval') {
        return awaiting({ ...base, purchaseRef: ref, purchaseId: intent.id }, ref, accord, sentence(String((e as Error).message).replace(/^\w+: /, '').split(/ No money| The key's owner| Place holds/)[0]));
      }
      // A purchase that got only some of its items on an earlier call: place the rest (QA N-2).
      const completed = (e as AccordError)?.code === 'duplicate_purchase_ref' && intent.reused ? await placeMissing(accord, key, intent.id!, input.items, amounts) : undefined;
      if (!completed) throw e;
      intent = completed;
    }
    let state = await intent.state();
    yield fromState(state, ref, {}, planned);
    if (state.status !== 'open') return fromState(state, ref, {}, planned);

    if (state.holds.some((h) => h.type === 'deliver' && (h.state === 'placed' || h.state === 'submitted'))) {
      await intent.results({ wait: `${ctx.waitSeconds ?? 60}s` });
      state = await intent.state();
      if (state.holds.some((h) => h.state === 'submitted')) return fromState(state, ref, {}, planned);
    }
    const r = await intent.commit({ wait: `${ctx.waitSeconds ?? 60}s` });
    return fromState(r.intent, ref, r.reason ? { reason: oneLine(r.reason) } : {}, planned);
  } catch (e) {
    return refusedView(e, { ...base, ...(ref ? { purchaseRef: ref } : {}) });
  }
}

/**
 * An open purchase that holds only some of the items asked for now (an earlier call named fewer; QA N-2): places the
 * missing ones on the same purchase, so it can be completed. Only when every hold already placed is one of the items
 * asked for, so a call naming different items is still refused. Accord checks each new hold against what the owner
 * approved (not_as_approved otherwise). Returns undefined when that isn't the case.
 */
async function placeMissing(accord: Accord, key: string, intentId: string, items: ItemInput[], amounts: bigint[]): Promise<Intent | undefined> {
  const s = await accord.get(intentId, { key });
  if (s.status !== 'open') return undefined;
  const left = items.map((i, n) => ({ seller: i.seller, micros: amounts[n], type: i.type ?? 'reserve', note: i.note ?? '' }));
  for (const h of s.holds) {
    const n = left.findIndex((a) => a.seller === h.seller && a.type === h.type && a.micros === microsOf(h.amount, h.amountMicros));
    if (n < 0) return undefined; // A hold that wasn't asked for now: not the partial case.
    left.splice(n, 1);
  }
  if (!left.length) return undefined;
  const intent = await accord.resume(intentId, { key });
  await Promise.all(left.map((a) => intent.hold(a.seller, { amountMicros: a.micros, type: a.type, ref: a.note.slice(0, 200) })));
  return intent;
}

/** buyTogetherSteps without the stages: the final result only (for a WorkflowAgent step). */
export async function buyTogether(input: BuyTogetherInput, ctx: AccordContext = {}): Promise<PurchaseView> {
  const it = buyTogetherSteps(input, ctx);
  for (;;) {
    const r = await it.next();
    if (r.done) return r.value;
  }
}

/** A purchase's state now, by purchaseRef (or a linked purchase by linkId). */
export async function purchaseStatus(input: { purchaseRef?: string; linkId?: string }, ctx: AccordContext = {}): Promise<PurchaseView> {
  const base = { kind: 'purchase' as const, total: '$0.00', items: [] };
  try {
    if (input.linkId) {
      const link = await resumeLink(input.linkId, ctx);
      return linkedFrom(await link.status(), {}, await memberStates(link));
    }
    const ref = purchaseRefFor(input.purchaseRef, undefined);
    const intent = await resumeByRef(ref, ctx);
    if (!intent) throw new AccordError('unknown_purchase', `No purchase has purchaseRef "${ref}" for this key.`);
    return fromState(await intent.state(), ref);
  } catch (e) {
    return refusedView(e, { ...base, ...(input.purchaseRef ? { purchaseRef: input.purchaseRef } : {}) });
  }
}

/** Accept or reject delivered work, then (by default) pay the accepted work in one step. */
export async function reviewWork(input: ReviewInput, ctx: AccordContext = {}): Promise<PurchaseView> {
  const base = { kind: 'purchase' as const, total: '$0.00', items: [] };
  try {
    if (input.linkId) {
      const link = await resumeLink(input.linkId, ctx);
      for (const d of input.decisions) {
        if (!d.member) throw new AccordError('invalid_decision', 'For a linked purchase, name each decision\'s member.');
        await (d.accept ? link.accept(d.member, d.hold) : link.reject(d.member, d.hold));
      }
      return input.complete === false ? linkedFrom(await link.status(), {}, await memberStates(link)) : settleLink(link, ctx);
    }
    const ref = purchaseRefFor(input.purchaseRef, undefined);
    const intent = await resumeByRef(ref, ctx);
    if (!intent) throw new AccordError('unknown_purchase', `No purchase has purchaseRef "${ref}" for this key.`);
    const before = await intent.state();
    for (const d of input.decisions) {
      const h = before.holds.find((x) => x.index === d.hold);
      if (!h || h.state !== 'submitted') throw new AccordError('nothing_to_decide', `Hold #${d.hold} has no delivered work waiting for a decision.`);
      await (d.accept ? intent.accept(d.hold) : intent.reject(d.hold));
    }
    if (input.complete === false) return fromState(await intent.state(), ref);
    const r = await intent.commit({ wait: `${ctx.waitSeconds ?? 60}s` });
    return fromState(r.intent, ref, r.reason ? { reason: oneLine(r.reason) } : {});
  } catch (e) {
    return refusedView(e, { ...base, ...(input.purchaseRef ? { purchaseRef: input.purchaseRef } : {}), ...(input.linkId ? { linkId: input.linkId } : {}) });
  }
}

/** Calls a purchase off: every hold comes back, except delivered work already accepted (which is paid). */
export async function callOff(input: { purchaseRef?: string; linkId?: string }, ctx: AccordContext = {}): Promise<PurchaseView> {
  const base = { kind: 'purchase' as const, total: '$0.00', items: [] };
  try {
    if (input.linkId) {
      const link = await resumeLink(input.linkId, ctx);
      const r = await link.cancel();
      return { ...linkedFrom(await link.status(), {}, await memberStates(link)), state: 'came_back', reason: oneLine(r.reason ?? 'Called off.'), message: `Called off: every member's hold came back; nobody was paid.${r.deliveredPaid?.length ? ' Accepted work was still paid.' : ''}` };
    }
    const ref = purchaseRefFor(input.purchaseRef, undefined);
    const intent = await resumeByRef(ref, ctx);
    if (!intent) throw new AccordError('unknown_purchase', `No purchase has purchaseRef "${ref}" for this key.`);
    const s = await intent.state();
    if (s.status !== 'open' && s.status !== 'awaiting_approval') return fromState(s, ref);
    const r = await intent.abort();
    return fromState(r.intent, ref, { reason: 'Called off by the agent.' });
  } catch (e) {
    return refusedView(e, { ...base, ...(input.purchaseRef ? { purchaseRef: input.purchaseRef } : {}) });
  }
}

// --- Linked purchases ---

/** A linked purchase opened earlier, picked up by its ID with this key (the SDK checks each step is this key's). */
async function resumeLink(linkId: string, ctx: AccordContext): Promise<LinkedPurchase> {
  if (!/^lnk_[A-Za-z0-9_-]{8,40}$/.test(linkId)) throw new AccordError('unknown_link', 'That is not a linked purchase ID (lnk_…).');
  return client(ctx).resumeLink(linkId, { key: agentKey() });
}

function linkedFrom(s: LinkStatus, extra: Partial<PurchaseView>, states?: Record<string, IntentState>, asked?: ItemView[]): PurchaseView {
  const items: ItemView[] = addNotes(s.members.flatMap((m) => (states?.[m.name] ? itemsOf(states[m.name], m.name) : m.toDecide.map((h) => itemsOf({ holds: [h] } as IntentState, m.name)[0]))), asked);
  const base = { kind: 'linked' as const, linkId: s.id, condition: s.condition, total: dollars(sumOf(items)), items, proofUrl: s.members.find((m) => m.proofUrl)?.proofUrl };
  const toDecide = s.members.some((m) => m.toDecide.length);
  // Every member finished: paid if any member was paid, else everything came back.
  const done = !!states && s.members.length > 0 && s.members.every((m) => states[m.name] && !['open', 'awaiting_approval'].includes(states[m.name].status));
  const anyPaid = done && s.members.some((m) => states![m.name].status === 'committed');
  const state = done ? (anyPaid ? 'paid' : 'came_back') : toDecide ? 'review' : 'held';
  if (done) {
    const paid = Object.values(states!).reduce((t, st) => t + microsOf(st.paid, st.paidMicros), 0n);
    return view(
      { ...base, state, paid: dollars(paid), ...extra },
      `Linked purchase: ${s.condition}. ${anyPaid ? `Paid ${s.members.filter((m) => states![m.name].status === 'committed').map((m) => m.name).join(' and ')} (${dollars(paid)}); the rest were called off.` : 'Everything was called off; nobody was paid.'}`,
    );
  }
  return view(
    { ...base, state, ...extra },
    `Linked purchase: ${s.condition}. ${s.members.map((m) => `${m.name}: ${m.status === 'awaiting_approval' ? 'waiting for approval' : m.state}`).join('; ')}.`,
    toDecide
      ? 'Check each delivered work, then call reviewWork with this linkId: accept or reject each (name its member). Then it settles.'
      : s.evaluation.state === 'pending'
        ? 'Not decided yet. Check again with purchaseStatus and this linkId, or call it off with callOff.'
        : undefined,
  );
}

async function memberStates(link: LinkedPurchase): Promise<Record<string, IntentState>> {
  const out: Record<string, IntentState> = {};
  for (const [name, intent] of Object.entries(link.members)) if (intent.id) out[name] = await intent.state();
  return out;
}

/** Settles when the condition is decided: pays the chosen members and calls off the rest, in one step. */
async function settleLink(link: LinkedPurchase, ctx: AccordContext, asked?: ItemView[]): Promise<PurchaseView> {
  const s = await link.wait({ timeout: `${ctx.waitSeconds ?? 60}s` });
  if (s.members.some((m) => m.toDecide.length) || s.evaluation.state === 'pending') return linkedFrom(s, {}, await memberStates(link), asked);
  const r = await link.settle();
  const states = await memberStates(link);
  const after = await link.status();
  const paid = Object.values(states).reduce((t, st) => t + microsOf(st.paid, st.paidMicros), 0n);
  const proof = Object.values(states).find((st) => st.status === 'committed')?.proofUrl ?? after.members.find((m) => m.proofUrl)?.proofUrl;
  const v = linkedFrom(after, { proofUrl: proof }, states, asked);
  return r.status === 'paid'
    ? { ...v, state: 'paid', paid: dollars(paid), message: `${v.message}\nSettled in one step: paid ${r.paid.join(' and ')}; called off ${r.cancelled.join(', ') || 'nothing'}.` }
    : { ...v, state: 'came_back', paid: dollars(paid), reason: oneLine(String(r.reason ?? 'The condition could not be met.').replace(/^condition_impossible: /, '')), message: `${v.message}\nCalled off: nobody was paid. ${oneLine(r.reason ?? '')}` };
}

/**
 * Several purchases settled together under one condition, e.g. "scout and (marketpulse or quantfeed)": each member holds
 * money now; nothing is paid until it settles, which pays the chosen members and calls off the rest in one step.
 */
export async function* linkedPurchaseSteps(input: LinkedInput, ctx: AccordContext = {}): AsyncGenerator<PurchaseView, PurchaseView> {
  const key = agentKey();
  const accord = client(ctx);
  const planned = withNames(
    (() => {
      try {
        return input.members.flatMap((m) => plannedItems(m.items).map((i) => ({ ...i, member: m.name })));
      } catch {
        return [];
      }
    })(),
    await sellerNames(ctx),
  );
  const base = { kind: 'linked' as const, condition: input.condition, total: dollars(sumOf(planned)), items: planned };
  try {
    yield view({ ...base, state: 'holding' }, 'Holding money with each member. Nothing is paid yet.');
    const link = await accord.link({
      key,
      ...(input.purchaseRef || ctx.toolCallId ? { purchaseRef: purchaseRefFor(input.purchaseRef, ctx.toolCallId) } : {}),
      condition: input.condition,
      expiresIn: `${input.expiresInMinutes ?? 15}m`,
      members: Object.fromEntries(
        input.members.map((m) => [m.name, { holds: m.items.map((i) => ({ seller: i.seller, amountMicros: exact(i.amountUsd), type: i.type ?? 'reserve', ref: (i.note ?? '').slice(0, 200) })) }]),
      ),
    });
    yield linkedFrom(await link.status(), {}, await memberStates(link), planned);
    return await settleLink(link, ctx, planned);
  } catch (e) {
    return refusedView(e, base);
  }
}

export async function linkedPurchase(input: LinkedInput, ctx: AccordContext = {}): Promise<PurchaseView> {
  const it = linkedPurchaseSteps(input, ctx);
  for (;;) {
    const r = await it.next();
    if (r.done) return r.value;
  }
}
