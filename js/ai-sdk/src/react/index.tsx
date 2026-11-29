'use client';
// @getaccord/ai-sdk/react: the chat cards for Accord's tools, in the shadcn / AI Elements style (Tailwind classes on
// shadcn's theme tokens: bg-card, text-muted-foreground, bg-primary …, so they follow your theme, light and dark).
//
//   {message.parts.map((part) =>
//     isAccordPurchasePart(part)
//       ? <PurchaseCard key={part.toolCallId} part={part} onDecide={addToolApprovalResponse} onApprovedInAccord={() => sendMessage({ text: "I've approved it in Accord." })} />
//       : …)}
//
// Seller text (delivered work) is rendered as plain text, never as HTML.
import { useState, type ReactNode } from 'react';
import { dollars, isPurchaseView, type ItemView, type PurchaseState, type PurchaseView } from '../view.ts';

export { isPurchaseView, type ItemView, type PurchaseState, type PurchaseView } from '../view.ts';

/** The parts of a UI message tool part these cards read (AI SDK 6 and 7). */
export type ToolPartLike = {
  type: string;
  toolCallId: string;
  state: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  preliminary?: boolean;
  approval?: { id: string; approved?: boolean; reason?: string; requestReason?: string };
};

export type ApprovalDecision = { id: string; approved: boolean; reason?: string };

/** The tools whose calls move money: buyTogether, linkedPurchase, reviewWork, purchaseStatus and callOff. */
export const ACCORD_PURCHASE_TOOLS = ['buyTogether', 'linkedPurchase', 'reviewWork', 'purchaseStatus', 'callOff'] as const;

/** True for a tool part PurchaseCard draws. */
export function isAccordPurchasePart(part: { type: string }): part is ToolPartLike {
  return ACCORD_PURCHASE_TOOLS.some((t) => part.type === `tool-${t}`);
}

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

// --- Pieces ---

const TONE: Record<string, string> = {
  wait: 'bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200',
  good: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-400/15 dark:text-emerald-200',
  back: 'bg-muted text-muted-foreground',
  bad: 'bg-red-100 text-red-900 dark:bg-red-400/15 dark:text-red-200',
  info: 'bg-sky-100 text-sky-900 dark:bg-sky-400/15 dark:text-sky-200',
};

const STATE: Record<PurchaseState, { label: string; tone: keyof typeof TONE }> = {
  holding: { label: 'Holding…', tone: 'wait' },
  held: { label: 'Held', tone: 'wait' },
  review: { label: 'Check the work', tone: 'info' },
  awaiting_approval: { label: 'Waiting for approval', tone: 'wait' },
  paid: { label: 'Paid', tone: 'good' },
  came_back: { label: 'Came back', tone: 'back' },
  refused: { label: 'Refused', tone: 'bad' },
};

const ITEM: Record<string, { label: string; tone: keyof typeof TONE }> = {
  planned: { label: 'Not held yet', tone: 'back' },
  placed: { label: 'Held', tone: 'wait' },
  ready: { label: 'Confirmed', tone: 'wait' },
  submitted: { label: 'Work delivered', tone: 'info' },
  declined: { label: 'Declined', tone: 'bad' },
  rejected: { label: 'Rejected', tone: 'back' },
  paid: { label: 'Paid', tone: 'good' },
  released: { label: 'Came back', tone: 'back' },
};

const HEADLINE: Record<PurchaseState, string> = {
  holding: 'Holding money with the sellers',
  held: 'Money held, nothing paid yet',
  review: 'Sellers delivered work to check',
  awaiting_approval: 'Waiting for your approval in Accord',
  paid: 'Paid in one step',
  came_back: 'Not paid: the money came back',
  refused: 'Refused, nothing was paid',
};

function Badge({ tone, children, live }: { tone: keyof typeof TONE; children: ReactNode; live?: boolean }) {
  return (
    <span className={cx('inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium', TONE[tone])}>
      {live && <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-current" />}
      {children}
    </span>
  );
}

const buttonBase =
  'inline-flex h-9 items-center justify-center gap-2 whitespace-nowrap rounded-md px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50';
const primary = `${buttonBase} bg-primary text-primary-foreground hover:bg-primary/90`;
const outline = `${buttonBase} border border-input bg-background hover:bg-accent hover:text-accent-foreground`;

function Card({ children, label }: { children: ReactNode; label: string }) {
  return (
    <section aria-label={label} className="not-prose w-full max-w-xl overflow-hidden rounded-xl border bg-card text-card-foreground shadow-sm">
      {children}
    </section>
  );
}

function Header({ title, badge, sub }: { title: string; badge?: ReactNode; sub?: ReactNode }) {
  return (
    <header className="flex items-start justify-between gap-3 px-4 pt-4">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold leading-tight">{title}</h3>
        {sub && <p className="mt-1 text-xs text-muted-foreground">{sub}</p>}
      </div>
      {badge}
    </header>
  );
}

function Items({ items }: { items: ItemView[] }) {
  if (!items.length) return null;
  const members = [...new Set(items.map((i) => i.member).filter(Boolean))];
  return (
    <ul className="mt-3 divide-y border-t">
      {items.map((i, n) => {
        const s = ITEM[i.state] ?? { label: i.state, tone: 'back' as const };
        return (
          <li key={`${i.member ?? ''}-${i.hold ?? n}-${i.seller}`} className="px-4 py-2.5">
            <div className="flex items-center justify-between gap-3 text-sm">
              <div className="min-w-0">
                <span className="font-medium">{i.name ?? i.seller}</span>
                {members.length > 0 && i.member && i.member !== i.seller && <span className="text-muted-foreground"> · {i.member}</span>}
                {i.note && <span className="block truncate text-xs text-muted-foreground">{i.note}</span>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="tabular-nums">{i.amount}</span>
                <Badge tone={s.tone}>{s.label}</Badge>
              </div>
            </div>
            {i.work !== undefined && (
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer text-muted-foreground">Delivered work (written by {i.name ?? i.seller})</summary>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-mono text-[11px] leading-relaxed">{i.work}</pre>
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Footer({ children }: { children: ReactNode }) {
  return <footer className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/40 px-4 py-3 text-sm">{children}</footer>;
}

function ProofLink({ href }: { href?: string }) {
  if (!href || !/^https:\/\//.test(href)) return null;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="font-medium text-primary underline-offset-4 hover:underline">
      Public record ↗
    </a>
  );
}

// --- ApprovalCard ---

export type ApprovalCardProps = {
  /**
   * "chat": the person approves here, before any money is held (the AI SDK's tool approval).
   * "accord": Accord asks the key's owner (the purchase is over the key's sign-off line); approve in the dashboard.
   */
  kind: 'chat' | 'accord';
  /** "Pay $1,145.00 to skyfare, stayco and ridenow". */
  title?: string;
  items: ItemView[];
  total: string;
  /** chat: the approval request's ID, passed back to onDecide. */
  approvalId?: string;
  onDecide?: (d: ApprovalDecision) => void | PromiseLike<void>;
  /** accord: where the owner approves. */
  approveUrl?: string;
  /** accord: why Accord asks ("This purchase would take unapproved spending past $1,500.00 in 24 hours."). */
  reason?: string;
  /** accord: called when the person says they've approved it (e.g. send "I've approved it" so the agent continues). */
  onApprovedInAccord?: () => void;
};

export function ApprovalCard(p: ApprovalCardProps) {
  const [busy, setBusy] = useState<'approve' | 'decline' | 'done' | undefined>();
  const decide = async (approved: boolean) => {
    if (!p.approvalId || !p.onDecide || busy) return;
    setBusy(approved ? 'approve' : 'decline');
    try {
      await p.onDecide({ id: p.approvalId, approved, ...(approved ? {} : { reason: 'Declined by the person in the chat.' }) });
    } finally {
      setBusy(undefined);
    }
  };
  const accord = p.kind === 'accord';
  return (
    <Card label="Approve this purchase">
      <Header
        title={accord ? 'Approve in Accord' : (p.title ?? 'Approve this purchase?')}
        badge={<Badge tone="wait">{accord ? 'Waiting for approval' : 'Needs your OK'}</Badge>}
        sub={
          accord
            ? (p.reason ?? "This purchase is over the agent's approval line, so it waits for you.") + ' No money is held until you approve.'
            : `${p.total} in all. Nothing is held or paid until you approve.`
        }
      />
      <Items items={p.items} />
      <Footer>
        {accord ? (
          <>
            <span className="text-xs text-muted-foreground">Accord checks the items you approve when money moves.</span>
            <div className="flex w-full gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
              {p.onApprovedInAccord && (
                <button type="button" className={outline} disabled={busy === 'done'} onClick={() => { setBusy('done'); p.onApprovedInAccord?.(); }}>
                  I've approved it
                </button>
              )}
              {p.approveUrl && /^https:\/\//.test(p.approveUrl) && (
                <a className={primary} href={p.approveUrl} target="_blank" rel="noreferrer noopener">
                  Approve in Accord ↗
                </a>
              )}
            </div>
          </>
        ) : (
          <>
            <span className="text-xs text-muted-foreground">Your agent's limits still apply when money moves.</span>
            <div className="flex w-full gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
              <button type="button" className={outline} disabled={!!busy} onClick={() => decide(false)}>
                Decline
              </button>
              <button type="button" className={primary} disabled={!!busy} onClick={() => decide(true)}>
                {busy === 'approve' ? 'Approving…' : 'Approve'}
              </button>
            </div>
          </>
        )}
      </Footer>
    </Card>
  );
}

// --- PurchaseCard ---

export type PurchaseCardProps = {
  part: ToolPartLike;
  /** The chat's addToolApprovalResponse (AI SDK 6+): answers the in-chat approval. */
  onDecide?: (d: ApprovalDecision) => void | PromiseLike<void>;
  /** When Accord asks the key's owner: called when the person says they've approved it in Accord. */
  onApprovedInAccord?: () => void;
  /**
   * Sellers' own names by seller ("skyfare" → "SkyFare"), for items Accord hasn't answered for yet (the in-chat
   * approval). Accord's answers carry names by themselves.
   */
  sellerNames?: Record<string, string>;
};

/** What the model asked to buy, before Accord has answered. */
function planned(input: unknown, names: Record<string, string> = {}): { items: ItemView[]; total: string } {
  const i = (input ?? {}) as { items?: { seller?: string; amountUsd?: number; note?: string; type?: string }[]; members?: { name?: string; items?: { seller?: string; amountUsd?: number; note?: string; type?: string }[] }[] };
  const rows = [...(i.items ?? []).map((x) => ({ ...x, member: undefined as string | undefined })), ...(i.members ?? []).flatMap((m) => (m.items ?? []).map((x) => ({ ...x, member: m.name })))];
  let total = 0n;
  const items = rows
    .filter((x) => typeof x?.seller === 'string')
    .map((x) => {
      const m = Number.isFinite(x.amountUsd) && (x.amountUsd as number) > 0 ? BigInt(Math.round((x.amountUsd as number) * 1_000_000)) : 0n;
      total += m;
      return { seller: x.seller as string, ...(names[x.seller as string] ? { name: names[x.seller as string] } : {}), amount: dollars(m), amountMicros: m.toString(), ...(x.note ? { note: String(x.note) } : {}), type: x.type === 'deliver' ? ('deliver' as const) : ('reserve' as const), state: 'planned', ...(x.member ? { member: x.member } : {}) };
    });
  return { items, total: dollars(total) };
}

export function PurchaseCard({ part, onDecide, onApprovedInAccord, sellerNames }: PurchaseCardProps) {
  const plan = planned(part.input, sellerNames);
  const named = (items: ItemView[]) => (sellerNames ? items.map((i) => (i.name || !sellerNames[i.seller] ? i : { ...i, name: sellerNames[i.seller] })) : items);

  if (part.state === 'approval-requested' && part.approval) {
    return <ApprovalCard kind="chat" title={part.approval.requestReason} items={plan.items} total={plan.total} approvalId={part.approval.id} onDecide={onDecide} />;
  }

  if (part.state === 'output-denied' || (part.state === 'approval-responded' && part.approval?.approved === false)) {
    return (
      <Card label="Purchase declined">
        <Header title="Declined in the chat" badge={<Badge tone="back">Not bought</Badge>} sub="Nothing was held or paid." />
        <Items items={plan.items} />
      </Card>
    );
  }

  if (part.state === 'output-error') {
    return (
      <Card label="Purchase failed">
        <Header title="Something went wrong" badge={<Badge tone="bad">Error</Badge>} sub={part.errorText ?? 'The tool failed.'} />
        <Items items={plan.items} />
      </Card>
    );
  }

  const out = part.state === 'output-available' && isPurchaseView(part.output) ? part.output : undefined;
  if (!out) {
    return (
      <Card label="Purchase">
        <Header title={part.state === 'approval-responded' ? 'Approved. Holding money…' : 'Getting the purchase ready…'} badge={<Badge tone="wait" live>Working</Badge>} sub="Nothing is paid yet." />
        <Items items={plan.items} />
      </Card>
    );
  }

  if (out.state === 'awaiting_approval') {
    return <ApprovalCard kind="accord" items={named(out.items.length ? out.items : plan.items)} total={out.total} approveUrl={out.approveUrl} reason={out.reason} onApprovedInAccord={onApprovedInAccord} />;
  }

  const s = STATE[out.state];
  const live = !!part.preliminary;
  const sub =
    out.state === 'paid'
      ? `${out.paid ?? out.total} paid${out.items.length > 1 ? `, ${new Set(out.items.filter((i) => i.state === 'paid').map((i) => i.seller)).size} sellers together` : ''}.`
      : out.state === 'came_back'
        ? (out.reason ?? 'Every hold came back.') + (out.paid && out.paid !== '$0.00' ? ` Accepted work was paid (${out.paid}).` : ' Nobody was paid.')
        : out.state === 'refused'
          ? out.reason
          : out.state === 'review'
            ? 'Your agent checks each piece of work. Only accepted work is paid.'
            : out.kind === 'linked' && out.condition
              ? `Condition: ${out.condition}`
              : 'Nothing is paid yet.';
  return (
    <Card label="Purchase">
      <Header title={HEADLINE[out.state]} badge={<Badge tone={s.tone} live={live}>{s.label}</Badge>} sub={sub} />
      <Items items={named(out.items.length ? out.items : plan.items)} />
      {(out.proofUrl || out.purchaseRef) && (
        <Footer>
          {(out.purchaseRef ?? out.linkId) && (
            <span className="min-w-0 truncate text-[11px] text-muted-foreground" title="This purchase's reference: the same reference is the same purchase, never paid twice.">
              Reference: <span className="font-mono">{out.purchaseRef ?? out.linkId}</span>
            </span>
          )}
          <ProofLink href={out.proofUrl} />
        </Footer>
      )}
    </Card>
  );
}
