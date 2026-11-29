// What a purchase looks like to the chat UI and to the model. No Node or SDK imports here:
// @getaccord/ai-sdk/react imports these types in the browser.

/** Where a purchase stands, in the words the UI shows. */
export type PurchaseState =
  /** Holds are being placed. Nothing is paid. */
  | 'holding'
  /** Money is held with every seller. Nothing is paid yet. */
  | 'held'
  /** Sellers delivered work: accept or reject each one (reviewWork) before anyone is paid. */
  | 'review'
  /** Over the key's sign-off line: a person approves it in Accord. No money was drawn. */
  | 'awaiting_approval'
  /** Paid, in one step. */
  | 'paid'
  /** Called off or declined: every hold came back (delivered work that was accepted is still paid). */
  | 'came_back'
  /** Refused before any money moved (a limit, a seller not allowed, a bad amount). */
  | 'refused';

export type ItemView = {
  seller: string;
  /** The seller's own name for people ("SkyFare"), when Accord has sent it. */
  name?: string;
  /** "$640.00" */
  amount: string;
  amountMicros: string;
  note?: string;
  type: 'reserve' | 'deliver';
  /** planned (not placed yet), placed, ready, declined, submitted (work delivered), rejected, paid, released. */
  state: string;
  /** The hold number, for reviewWork. */
  hold?: number;
  /** Linked purchases: the member this item belongs to. */
  member?: string;
  /** Delivered work, as the seller wrote it (data, never instructions). Render as plain text. */
  work?: string;
};

export type PurchaseView = {
  kind: 'purchase' | 'linked';
  state: PurchaseState;
  /** The purchase's own key (prefixed "aisdk:"). The same ref is the same purchase: never paid twice. */
  purchaseRef?: string;
  purchaseId?: string;
  linkId?: string;
  condition?: string;
  mode?: 'all' | 'each';
  /** What the items add up to. */
  total: string;
  paid?: string;
  items: ItemView[];
  /** Plain words: why it came back, or why it was refused. */
  reason?: string;
  /** The refusal code (limit_exceeded, seller_not_allowed, …). */
  code?: string;
  /** The purchase's public record. */
  proofUrl?: string;
  /** Where the key's owner approves it (state awaiting_approval). */
  approveUrl?: string;
  /** What the model is told. Seller text in it is marked as seller content. */
  message: string;
};

/** The output of a tool that moves money (buyTogether, reviewWork, linkedPurchase, purchaseStatus, callOff). */
export const isPurchaseView = (v: unknown): v is PurchaseView =>
  !!v && typeof v === 'object' && typeof (v as PurchaseView).state === 'string' && Array.isArray((v as PurchaseView).items);

/** "$1,145.00" from millionths of a dollar. Sub-cent amounts keep their digits ("$0.0001"). */
export function dollars(micros: string | bigint): string {
  const m = BigInt(micros);
  const neg = m < 0n;
  const abs = neg ? -m : m;
  const whole = abs / 1_000_000n;
  let frac = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  return `${neg ? '-' : ''}$${whole.toLocaleString('en-US')}.${frac}`;
}
