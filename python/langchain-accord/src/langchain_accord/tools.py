"""Accord's tools for LangChain: the same names, arguments and words as Accord's MCP server (@getaccord/mcp).

Each tool reads the agent key from ACCORD_AGENT_KEY or ./.env (as written by ``npx @getaccord/cli init``) when it
needs it. No tool takes the key as an argument or returns it. Every limit on the key (weekly budget, allowed
sellers, sign-off, expiry) is enforced by Accord when money moves, so a model calling these tools can never do more
than the key allows. A refusal comes back to the model as the tool's answer (``handle_tool_error``), quoting the rule.
"""

from __future__ import annotations

from typing import Any, ClassVar, List, Literal, Optional, Type

from getaccord import SELLER_CONTENT_NOTE, AccordError, seller_content
from langchain_core.callbacks import CallbackManagerForToolRun
from langchain_core.tools import BaseTool, ToolException
from pydantic import BaseModel, ConfigDict, Field

from ._session import MIN_MICROS, AccordSession, dollars, exact
from ._text import PRODUCT_NAME, clean, coin_label, describe, link_text, money, one_line, refused

# --- Argument schemas (mirroring the MCP server's zod schemas) ---


class _NoArgs(BaseModel):
    """No arguments."""


class FindSellersInput(BaseModel):
    search: Optional[str] = Field(default=None, max_length=80, description='Keep only sellers whose name, description or offers mention this, e.g. "price data".')


class Alternative(BaseModel):
    name: str = Field(max_length=80)
    price_usd: Optional[float] = Field(default=None, ge=0)


class StartPurchaseInput(BaseModel):
    budget_usd: float = Field(gt=0, description="The most this purchase may cost in total, in US dollars (down to 0.0001).")
    coin: Optional[str] = Field(default=None, description='Pay in this dollar coin, e.g. "USDC". Leave out for the usual one.')
    mode: Literal["all", "each"] = Field(default="all", description='"all": every seller or none. "each": pay whoever delivers.')
    expires_in_minutes: int = Field(default=15, ge=1, le=60, description="Unanswered holds are released after this.")
    purchase_ref: Optional[str] = Field(
        default=None,
        min_length=1,
        max_length=200,
        description=(
            "This purchase's own ID, e.g. the order or task it's for (not a hold's note). Starting a purchase with a purchase_ref "
            "used before returns that same purchase instead of a new one, so the same thing is never paid twice. Use one for every "
            "purchase, and when retrying (a seller says a payment failed, say) use the task's same purchase_ref, never a new one."
        ),
    )
    reason: Optional[str] = Field(
        default=None,
        max_length=280,
        description=(
            "Why you chose this seller, in plain words (up to 280 characters). Your user sees it on the approval, quoted as your words. "
            "Required when the seller declares that it pays agents a fee (or you set fee_declared). Links are hidden from your user."
        ),
    )
    alternatives: Optional[List[Alternative]] = Field(
        default=None, max_length=5, description="Up to 5 other options you looked at, with their prices if you know them. Shown to your user as your telling."
    )
    fee_declared: Optional[bool] = Field(
        default=None, description="True if you, or whoever made you, may earn a fee or commission from this purchase. Your user then confirms it before it is paid."
    )


class HoldInput(BaseModel):
    seller: str = Field(description="The seller to pay, by name.")
    amount_usd: float = Field(gt=0, description="Amount in US dollars (down to 0.0001).")
    type: Literal["reserve", "deliver"] = "reserve"
    note: str = Field(default="", max_length=200, description="What is being bought, in a few words.")


class PlaceHoldsInput(BaseModel):
    purchase_id: str = Field(description="From start_purchase.")
    holds: List[HoldInput] = Field(min_length=1)


class PurchaseInput(BaseModel):
    purchase_id: str


class DecideInput(BaseModel):
    purchase_id: str
    hold_number: int = Field(ge=0, description="The # shown by get_delivered_work.")


class LinkedHoldInput(BaseModel):
    seller: str
    amount_usd: float = Field(gt=0)
    type: Literal["reserve", "deliver"] = "reserve"
    note: str = Field(default="", max_length=200)


class LinkedMemberInput(BaseModel):
    name: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,31}$", description="The member's name in the condition (lowercase).")
    holds: List[LinkedHoldInput] = Field(min_length=1)


class StartLinkedPurchaseInput(BaseModel):
    condition: str = Field(max_length=500, description='Member names with "and", "or" and parentheses, e.g. "scout and (marketpulse or quantfeed)". Each member once.')
    members: List[LinkedMemberInput] = Field(min_length=2, max_length=10)
    expires_in: Optional[str] = Field(default=None, description='How long the members may wait, e.g. "15m" (default) or "2h", at most "24h".')
    purchase_ref: Optional[str] = Field(
        default=None,
        min_length=1,
        max_length=160,
        description=(
            "This linked purchase's own ID, e.g. the task it's for. Starting again with the same purchase_ref returns the same "
            "linked purchase (each member is matched, not held again), so nothing is held or paid twice."
        ),
    )


class LinkStatusInput(BaseModel):
    link_id: str = Field(description="From start_linked_purchase.")
    wait_seconds: int = Field(default=0, ge=0, le=120, description="Wait up to this long for something to change.")


class SettleInput(BaseModel):
    link_id: str
    cancel: bool = False
    reject_undecided: bool = False


class QuoteInput(BaseModel):
    url: str = Field(pattern=r"^https?://\S+$", description="The paid URL.")


class FetchInput(BaseModel):
    purchase_id: str
    url: str = Field(pattern=r"^https?://\S+$")


# --- Tools ---


class AccordTool(BaseTool):
    """Shared by Accord's tools: the session (one Accord client) and refusals answered as the tool's result."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    session: AccordSession = Field(default_factory=AccordSession, exclude=True)
    """Shared by the tools of one toolkit. Never holds the agent key."""
    handle_tool_error: bool = True
    #: True for tools that can move money or change a purchase (for a human-in-the-loop interrupt list).
    moves_money: ClassVar[bool] = False

    def _run(self, *args: Any, run_manager: Optional[CallbackManagerForToolRun] = None, **kwargs: Any) -> str:
        try:
            return clean(self._call(**kwargs))
        except ToolException:
            raise
        except AccordError as e:
            raise ToolException(refused(e)) from None
        except Exception as e:  # noqa: BLE001 - a failure is an answer for the model, never a crash; not a spending rule
            raise ToolException(refused(e)) from None

    def _call(self, **kwargs: Any) -> str:  # pragma: no cover - each tool has its own
        raise NotImplementedError


class GetSpendingLimits(AccordTool):
    name: str = "get_spending_limits"
    description: str = (
        f"What this agent key may still spend through {PRODUCT_NAME}: the money available, the weekly budget, how much of it is "
        "already paid or held, and whether the key is revoked. Check this before planning a purchase. Amounts are in US dollars."
    )
    args_schema: Type[BaseModel] = _NoArgs

    def _call(self) -> str:
        b = self.session.accord.balance()
        w = b["weekly"]
        m = lambda cents, mic: int(mic) if mic is not None else int(cents) * 10_000  # noqa: E731
        left = m(w["budget"], w.get("budgetMicros")) - m(w["spent"], w.get("spentMicros")) - m(w["held"], w.get("heldMicros"))
        lines = [f"Available: {money(b['available'], b.get('availableMicros'))}"]
        coins = b.get("coins") or []
        if len(coins) > 1:
            lines.append("By coin: " + ", ".join(f"{coin_label(c)} {money(c.get('available'), c.get('availableMicros'))}" for c in coins))
        lines.append(
            f"Weekly budget: {money(w['budget'], w.get('budgetMicros'))} — paid {money(w['spent'], w.get('spentMicros'))}, "
            f"held {money(w['held'], w.get('heldMicros'))}, left {dollars(max(left, 0))}"
        )
        so = b.get("signOff")
        if so:
            lines.append(
                f"Without a person's sign-off: {money(so.get('unapprovedLast24h'), so.get('unapprovedLast24hMicros'))} of "
                f"{money(so.get('limit'), so.get('limitMicros'))} used in the last 24 hours ({money(so.get('left'), so.get('leftMicros'))} left). "
                "A purchase that would go past it waits for approval."
            )
        lines.append("This key is REVOKED: no new payments." if b.get("revoked") else "Key is active.")
        allowed = b.get("allowedSellers") or []

        def seller(s: dict) -> str:
            out = s["name"] if s.get("active", True) else f"{s['name']} (paused)"
            r = s.get("rule")
            if r:
                out += f" ({r.get('description')}; {money(r.get('used'), r.get('usedMicros'))} and {r.get('usedCount')} used)"
            return out

        lines.append(f"May pay: {', '.join(seller(s) for s in allowed) if allowed else 'no sellers yet'}.")
        lines.append("Sellers outside that list are refused. find_sellers shows what each seller sells.")
        return "\n".join(lines)


class FindSellers(AccordTool):
    name: str = "find_sellers"
    description: str = (
        f"{PRODUCT_NAME}'s seller directory: who sells what (each offer's price or price range, and whether it is paid when "
        "the seller confirms or once you accept delivered work), and whether this agent key may pay each one. A seller this "
        "key may not pay needs its owner to allow it first; the answer says how. Use it to choose sellers before start_purchase."
    )
    args_schema: Type[BaseModel] = FindSellersInput

    def _call(self, search: Optional[str] = None) -> str:
        sellers = self.session.accord.list_sellers(query=search)
        if not sellers:
            return f'No seller mentions "{search}".' if search else "No sellers listed."

        def price(o: dict) -> str:
            if o.get("price") is not None:
                return money(o["price"], o.get("priceMicros"))
            if o.get("priceFrom") is not None:
                return f"{money(o['priceFrom'], o.get('priceFromMicros'))}–{money(o.get('priceTo'), o.get('priceToMicros'))}"
            return "price on request"

        out = []
        for s in sellers:
            allowed = "this key may pay it" if s.get("allowed") else f"not allowed: {one_line(s.get('howToAllow'))}"
            paused = "" if s.get("active", True) else " (paused: not taking payments)"
            # The seller's own words (not checked by Accord): its description and offers, marked as seller content.
            own = ([one_line(s["description"])] if s.get("description") else []) + [
                f"- {one_line(o.get('name'))}: {price(o)}, paid {'on delivery (accept the work first)' if o.get('paidOn') == 'delivery' else 'on confirm'}"
                for o in s.get("offers") or []
            ]
            out.append(f"{one_line(s['seller'])}{paused} — {allowed}\n{seller_content(s['seller'], chr(10).join(own))}")
        return "\n".join(out) + f"\n{SELLER_CONTENT_NOTE}"


class StartPurchase(AccordTool):
    name: str = "start_purchase"
    description: str = (
        "Start a purchase that may involve several sellers. Nothing is paid yet. Choose the most it may cost in "
        'total (budget_usd). mode "all" pays every seller or none (use it when the parts only make sense together, like a '
        'flight, hotel and car); mode "each" pays each seller that delivers and releases the rest. Give it a purchase_ref (the order '
        "or task it's for) and reuse that same purchase_ref on any retry: one used before returns the same purchase, so nothing is paid twice. "
        "If a seller says a payment failed, check the purchase's status before paying again. Returns a purchase_id for the other tools."
    )
    args_schema: Type[BaseModel] = StartPurchaseInput

    def _call(
        self,
        budget_usd: float,
        coin: Optional[str] = None,
        mode: str = "all",
        expires_in_minutes: int = 15,
        purchase_ref: Optional[str] = None,
        reason: Optional[str] = None,
        alternatives: Optional[List[Any]] = None,
        fee_declared: Optional[bool] = None,
    ) -> str:
        budget = exact(budget_usd)
        if budget < MIN_MICROS:
            raise AccordError("invalid_amount", "The smallest purchase is $0.0001.")
        accord = self.session.accord
        b = accord.balance()
        if coin:
            want = coin.upper()
            if not any(str(c.get("symbol", "")).upper() == want or c.get("type") == coin for c in b.get("coins") or []):
                can = ", ".join(str(c.get("symbol")) for c in b.get("coins") or []) or "the usual dollar coin"
                raise AccordError("coin_not_allowed", f"This agent key can pay in {can}, not {coin}. Leave coin out to use the usual one.")
        w = b["weekly"]
        m = lambda cents, mic: int(mic) if mic is not None else int(cents) * 10_000  # noqa: E731
        left = m(w["budget"], w.get("budgetMicros")) - m(w["spent"], w.get("spentMicros")) - m(w["held"], w.get("heldMicros"))
        if budget > left:
            raise AccordError("limit_exceeded", f"{dollars(budget)} is more than the {dollars(max(left, 0))} left of this key's weekly budget.")
        alts = None
        if alternatives:
            alts = []
            for a in alternatives:
                a = a if isinstance(a, dict) else a.model_dump()
                alts.append({"name": a["name"], **({"price_micros": exact(a["price_usd"])} if a.get("price_usd") is not None else {})})
        intent = accord.intent(
            budget_micros=budget,
            coin=coin,
            mode=mode,
            expires_in=f"{expires_in_minutes}m",
            purchase_ref=purchase_ref,
            reason=reason,
            alternatives=alts,
            fee_declared=fee_declared,
        )
        handle = self.session.add_purchase(intent)
        if intent.reused:
            s = intent.state()
            paid = int(s.get("paidMicros") or int(s.get("paid") or 0) * 10_000)
            return (
                f'purchase_ref "{purchase_ref}" was used before: {handle} is that same purchase ({s["status"]}, {dollars(paid)} paid; '
                f"Accord ID {intent.id}). Nothing new was started or paid. Placing the same holds again matches the ones already "
                "placed; different holds are refused."
            )
        ref = f', purchase_ref "{purchase_ref}"' if purchase_ref else ""
        return f'Started {handle}: up to {dollars(budget)}{f" in {coin}" if coin else ""}, mode "{mode}"{ref}. Next: place_holds.'


class PlaceHolds(AccordTool):
    name: str = "place_holds"
    description: str = (
        "Lock money with one or more sellers for a purchase, all in one step. The money is held, not paid: it moves only when the "
        'purchase is completed, and comes back if it is cancelled or a seller declines. type "reserve" is for things the seller '
        'supplies once paid (tickets, rooms, goods); type "deliver" is for work you check before paying (research, data, designs). '
        "The service refuses sellers this key may not pay and amounts over its limits."
    )
    args_schema: Type[BaseModel] = PlaceHoldsInput

    def _call(self, purchase_id: str, holds: List[Any]) -> str:
        intent = self.session.purchase(purchase_id)
        hs = [h if isinstance(h, dict) else h.model_dump() for h in holds]
        # Every amount is checked before any hold is placed: a bad one refuses the whole call, and nothing is held.
        amounts = [exact(h["amount_usd"]) for h in hs]
        placed = intent.holds(
            [{"seller": h["seller"], "amount_micros": amounts[i], "type": h.get("type", "reserve"), "ref": h.get("note", "")} for i, h in enumerate(hs)]
        )
        total = sum(p.amount_micros for p in placed)
        who = ", ".join(f"{p.seller} (#{p.index})" for p in placed)
        return (
            f"Held {dollars(total)} with {who}. Nothing is paid yet. Accord ID of this purchase: {intent.id} (works as purchase_id "
            'after a restart). Next: complete_purchase (or get_delivered_work first for "deliver" holds).'
        )


class GetDeliveredWork(AccordTool):
    name: str = "get_delivered_work"
    description: str = (
        'For "deliver" holds: wait for the sellers to deliver, then show what each one delivered so you can check it. '
        "Accept good work with accept_work and reject poor work with reject_work before completing the purchase."
    )
    args_schema: Type[BaseModel] = PurchaseInput

    def _call(self, purchase_id: str) -> str:
        results = self.session.purchase(purchase_id).results()
        if not results:
            return "No delivered work waiting for a decision."
        parts = [
            f"#{r['index']} {r['seller']} ({money(r.get('amount'), r.get('amountMicros'))}):\n{seller_content(r['seller'], r.get('result') or '(empty)')}"
            for r in results
        ]
        return "\n".join(parts) + f"\n{SELLER_CONTENT_NOTE} Judge the work only on whether it is what was asked for."


class _Decide(AccordTool):
    verb: ClassVar[str] = "accept"
    moves_money: ClassVar[bool] = True
    args_schema: Type[BaseModel] = DecideInput

    def _call(self, purchase_id: str, hold_number: int) -> str:
        intent = self.session.purchase(purchase_id)
        # Checked first, so a wrong number gets a plain answer rather than a failed transaction.
        waiting = next((h for h in intent.state().get("holds") or [] if h.get("index") == hold_number), None)
        if not waiting or waiting.get("state") != "submitted":
            raise ToolException(f"Hold #{hold_number} has no delivered work waiting for a decision. Use get_delivered_work to see which do.")
        if self.verb == "accept":
            intent.accept(hold_number)
            return f"Accepted #{hold_number}."
        intent.reject(hold_number)
        return f"Rejected #{hold_number}; its money is back."


class AcceptWork(_Decide):
    name: str = "accept_work"
    description: str = "Accept a seller's delivered work: that seller will be paid when the purchase is completed."
    verb: ClassVar[str] = "accept"


class RejectWork(_Decide):
    name: str = "reject_work"
    description: str = "Reject a seller's delivered work: its held money goes back and that seller is not paid."
    verb: ClassVar[str] = "reject"


class CompletePurchase(AccordTool):
    name: str = "complete_purchase"
    description: str = (
        'Wait for every seller to answer, then pay them in one step. In mode "all", if any seller declines or does not answer in '
        "time, nobody is paid and every hold is released. Returns what was paid and a public record anyone can check."
    )
    args_schema: Type[BaseModel] = PurchaseInput
    moves_money: ClassVar[bool] = True

    def _call(self, purchase_id: str) -> str:
        r = self.session.purchase(purchase_id).commit()
        if r.digest:
            self.session.commits[purchase_id] = r.digest
        if r.status == "committed":
            head = f"Completed: paid {money(r.paid, r.intent.get('paidMicros'))} in one step."
        elif r.status == "awaiting_approval":
            head = "Waiting for a human approval; nothing was paid."
        else:
            head = f"Not completed ({r.status}{f': {r.reason}' if r.reason else ''}). Every hold was released; nobody was paid."
        return f"{head}\n{describe(r.intent)}"


class CancelPurchase(AccordTool):
    name: str = "cancel_purchase"
    description: str = "Call the purchase off. Held money goes back, except delivered work that was accepted, or not rejected in time, which is paid."
    args_schema: Type[BaseModel] = PurchaseInput
    moves_money: ClassVar[bool] = True

    def _call(self, purchase_id: str) -> str:
        try:
            r = self.session.purchase(purchase_id).abort()
        except AccordError as e:
            # Nothing was ever held (e.g. the holds were refused): nothing to release.
            if e.code in ("not_opened", "no_holds"):
                self.session.purchases.pop(purchase_id, None)
                return "Cancelled: nothing was held for this purchase, so nothing needed releasing. Nobody was paid."
            raise
        head = (
            f"Cancelled: delivered work paid ({money(r.paid, r.paid_micros)}), every other hold released."
            if r.paid or r.paid_micros
            else "Cancelled: every hold released, nobody paid."
        )
        return f"{head}\n{describe(r.intent)}"


class StartLinkedPurchase(AccordTool):
    name: str = "start_linked_purchase"
    description: str = (
        f"Several purchases settled together under one condition, through {PRODUCT_NAME}. Example: research from scout and price "
        'data from marketpulse or quantfeed, never both: condition "scout and (marketpulse or quantfeed)", one member each. "or" is '
        "a preference order (the first listed that is ready is paid). Each member holds money now; nothing is paid until "
        "settle_linked_purchase, which pays the chosen members and calls off the rest in one step, or calls everything off when "
        "the condition can no longer be met. Give it a purchase_ref and reuse it on any retry, so nothing is held twice. Amounts in US dollars."
    )
    args_schema: Type[BaseModel] = StartLinkedPurchaseInput

    def _call(self, condition: str, members: List[Any], expires_in: Optional[str] = None, purchase_ref: Optional[str] = None) -> str:
        ms = [m if isinstance(m, dict) else m.model_dump() for m in members]
        spec = {
            m["name"]: {
                "holds": [
                    {"seller": h["seller"], "amount_micros": exact(h["amount_usd"]), "type": h.get("type", "reserve"), "ref": h.get("note", "")}
                    for h in m["holds"]
                ]
            }
            for m in ms
        }
        if len(spec) != len(ms):
            raise AccordError("bad_condition", "Each member needs its own name.")
        lp = self.session.accord.link(condition, spec, expires_in=expires_in, purchase_ref=purchase_ref)
        self.session.links[lp.id] = lp
        for i in lp.members.values():
            if i.id:
                self.session.purchases[i.id] = i
        return link_text(lp.status())


class LinkedPurchaseStatus(AccordTool):
    name: str = "linked_purchase_status"
    description: str = "Each member's state (ready, pending or failed), delivered work waiting for your decision, and whether the condition can be met now."
    args_schema: Type[BaseModel] = LinkStatusInput

    def _call(self, link_id: str, wait_seconds: int = 0) -> str:
        lp = self.session.link(link_id)
        return link_text(lp.wait(timeout=f"{wait_seconds}s") if wait_seconds else lp.status())


class SettleLinkedPurchase(AccordTool):
    name: str = "settle_linked_purchase"
    description: str = (
        "One step. If the condition can be met: pays the chosen members and calls off the others. If it can no longer be met: calls "
        "everything off and nobody is paid. If it isn't decided yet, nothing happens (condition_unmet). cancel: true calls everything off now. "
        "Delivered work still under review in a member being called off blocks this (work_under_review) unless reject_undecided: true, which rejects it first."
    )
    args_schema: Type[BaseModel] = SettleInput
    moves_money: ClassVar[bool] = True

    def _call(self, link_id: str, cancel: bool = False, reject_undecided: bool = False) -> str:
        lp = self.session.link(link_id)
        r = lp.cancel(reject_undecided=reject_undecided) if cancel else lp.settle(reject_undecided=reject_undecided)
        if r["status"] == "paid":
            return f"Settled in one step: paid {' and '.join(r['paid'])}; called off {', '.join(r['cancelled']) or 'nothing'}."
        reason = str(r.get("reason") or "nobody was paid")
        if reason.startswith("condition_impossible: "):
            reason = reason[len("condition_impossible: ") :]
        return f"Called off: {reason.rstrip('. ')}. Held money goes back to the owner."


# --- x402 sellers: web resources that ask for payment (HTTP 402). Opt-in: AccordToolkit(x402=True). ---


class QuoteX402Url(AccordTool):
    name: str = "quote_x402_url"
    description: str = (
        f"Asks a URL that charges per request (x402) what it costs, without paying. If it accepts {PRODUCT_NAME} payments, returns "
        "the seller name and price to use with place_holds, so it can be bought in one step together with other sellers. "
        f"If it does not accept {PRODUCT_NAME} payments, nothing is paid and you should tell the user."
    )
    args_schema: Type[BaseModel] = QuoteInput

    def _call(self, url: str) -> str:
        from getaccord import x402

        offer = x402.quote(url)
        if offer is None:
            return f"{url} did not ask for payment: no purchase needed."
        self.session.offers[url] = offer
        lines = [f'  seller "{h.seller}", amount_usd {dollars(h.micros)[1:].replace(",", "")}' for h in offer.holds]
        coin = f' (coin "{offer.coin}")' if getattr(offer, "coin", None) else ""
        return "\n".join(
            [f"{url} costs {dollars(offer.micros)}. To buy it, start_purchase{coin}, then place_holds with:", *lines, "then complete_purchase, then fetch_x402_resource."]
        )


class FetchX402Resource(AccordTool):
    name: str = "fetch_x402_resource"
    description: str = "After complete_purchase paid for a URL priced with quote_x402_url, fetches it with the proof of payment and returns what it sent back."
    args_schema: Type[BaseModel] = FetchInput
    moves_money: ClassVar[bool] = True

    def _call(self, purchase_id: str, url: str) -> str:
        from getaccord import x402

        offer = self.session.offers.get(url)
        if offer is None:
            return f"Price {url} with quote_x402_url first."
        intent = self.session.purchase(purchase_id)
        digest = self.session.commits.get(purchase_id)
        if not digest:
            return "That purchase has not been completed and paid yet."
        state = intent.state()
        # Each paid hold pays for one resource: a hold already used for another URL is never offered again.
        used = self.session.used_holds.setdefault(purchase_id, set())
        picked: List[int] = []
        for h in offer.holds:
            hold = next(
                (
                    x
                    for x in state.get("holds") or []
                    if x.get("seller") == h.seller and x.get("state") == "paid" and int(x.get("amountMicros") or 0) == h.micros and x["index"] not in used and x["index"] not in picked
                ),
                None,
            )
            if hold is None:
                raise ToolException(f"That purchase has no unused paid hold for {url}'s seller at its price. Nothing more was paid.")
            picked.append(hold["index"])
        used.update(picked)
        res = x402.fetch_paid(offer, str(intent.id), digest, picked)
        if not (200 <= res.status < 300):
            used.difference_update(picked)  # the seller refused the proof: the holds weren't used up
        text = seller_content(offer.holds[0].seller if offer.holds else "x402", res.text[:4000])
        if 200 <= res.status < 300:
            return f"HTTP {res.status}\n{text}\n{SELLER_CONTENT_NOTE}"
        raise ToolException(clean(f"The seller refused the proof (HTTP {res.status}). Nothing more was paid.\n{text}\n{SELLER_CONTENT_NOTE}"))


#: The tools, in the MCP server's order.
CORE_TOOLS = (
    GetSpendingLimits,
    FindSellers,
    StartLinkedPurchase,
    LinkedPurchaseStatus,
    SettleLinkedPurchase,
    StartPurchase,
    PlaceHolds,
    GetDeliveredWork,
    AcceptWork,
    RejectWork,
    CompletePurchase,
    CancelPurchase,
)
X402_TOOLS = (QuoteX402Url, FetchX402Resource)
