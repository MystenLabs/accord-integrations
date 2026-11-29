"""What the tools say to the model: the same words as Accord's MCP server (packages/mcp/src/server.ts).

Seller-written text (delivered work, seller descriptions and offers, x402 responses) always goes through
``seller_content()`` and is followed by ``SELLER_CONTENT_NOTE``.
"""

from __future__ import annotations

import re
from typing import Any, Dict, Optional

from getaccord import SELLER_CONTENT_NOTE, member_label, seller_content
from getaccord.money import usd

PRODUCT_NAME = "Accord"

#: Control and escape characters from service or seller text are dropped from every answer.
CONTROL = re.compile("[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]")


#: Secrets that must never reach a model, a trace or graph state, should any text ever carry one: agent keys and
#: owner, seller and connect tokens.
SECRET = re.compile(r"suiprivkey1[0-9a-z]+|\b(?:own|stk|ctk)_[A-Za-z0-9_-]+")


def clean(text: str) -> str:
    return SECRET.sub("[hidden]", CONTROL.sub("", text))


def one_line(v: Any) -> str:
    return re.sub(r"[\r\n]+", " ", CONTROL.sub(" ", str(v if v is not None else "")))


def money(cents: Any, m: Any = None) -> str:
    """Exact dollars: micros when the service sent them, else cents."""
    return usd(int(m) if m is not None else int(cents or 0) * 10_000)


def coin_label(c: Dict[str, Any]) -> str:
    """A coin as people read it: the service's display name, else the symbol (the Sui Dollar for its symbols)."""
    if c.get("name"):
        return str(c["name"])
    return "Sui Dollar" if str(c.get("symbol", "")).lower() in ("usdsui", "testusd") else str(c.get("symbol"))


def _budget_gone(s: Dict[str, Any]) -> bool:
    """A finished purchase's budget reads 0 on chain (the contract clears it): saying "of a $0.00 budget" says nothing."""
    return s.get("status") != "open" and int(s.get("budgetMicros") or int(s.get("budget") or 0) * 10_000) == 0


def describe(s: Dict[str, Any]) -> str:
    lines = []
    for h in s.get("holds") or []:
        line = f"  #{h.get('index')} {h.get('seller')}: {money(h.get('amount'), h.get('amountMicros'))} ({h.get('type')}) — {h.get('state')}"
        if h.get("result"):
            line += f"\n     delivered:\n{seller_content(str(h.get('seller')), str(h['result'])[:400])}"
        lines.append(line)
    coin = f" in {coin_label(s['coin'])}" if isinstance(s.get("coin"), dict) else ""
    budget = "" if _budget_gone(s) else f" of a {money(s.get('budget'), s.get('budgetMicros'))} budget"
    mode = "all sellers or none" if s.get("mode") == "all" else "each ready seller"
    out = [f"Status: {s.get('status')}. Paid {money(s.get('paid'), s.get('paidMicros'))}{budget}{coin} ({mode}).", *lines]
    if any(h.get("result") for h in s.get("holds") or []):
        out.append(SELLER_CONTENT_NOTE)
    out.append(f"Public record: {s.get('proofUrl')}")
    return "\n".join(out)


def link_text(s: Dict[str, Any]) -> str:
    members = []
    for m in s["members"]:
        line = f"  {m['name']} (purchase {m['intent_id']}): {member_label(m)}"
        if m["to_decide"]:
            holds = ", ".join(f"#{h['index']}" for h in m["to_decide"])
            line += f" — work to check: {holds} (get_delivered_work, then accept_work or reject_work with this purchase id)"
        members.append(line)
    ev = s["evaluation"]
    if ev["state"] == "met":
        verdict = f"The condition can be met now: settle_linked_purchase pays {' and '.join(ev['pay'])} and calls off the rest, in one step."
    elif ev["state"] == "impossible":
        verdict = "The condition can't be met any more: settle_linked_purchase calls everything off (nobody is paid)."
    else:
        verdict = "Not decided yet: wait, check delivered work, or call everything off now with settle_linked_purchase and cancel: true."
    return "\n".join([f"Linked purchase {s['id']}: {s['condition']}", *members, verdict])


_RULES: Dict[str, str] = {
    "limit_exceeded": "Refused by this agent key's weekly spending limit. Nothing was paid.",
    "seller_not_allowed": "Refused: this agent key isn't allowed to pay that seller. Nothing was paid.",
    "awaiting_approval": "Waiting for a person's sign-off. No money was drawn.",
    "old_version": "This agent key was made for an earlier version of the service and no longer works.",
    "results_pending": "Delivered work needs an accept or reject decision before completing.",
    "key_revoked": "Refused: this agent key has been revoked. Nothing was paid.",
    "key_expired": "Refused: this agent key has expired. Nothing was paid.",
    "over_budget": "Refused: the holds would exceed this purchase's budget. Nothing was paid.",
    "insufficient_balance": "Refused: the account behind this key doesn't have enough money. Nothing was paid.",
    "unknown_seller": "Refused: there is no seller by that name. Nothing was paid.",
    "seller_inactive": "Refused: that seller has stopped accepting payments. Nothing was paid.",
    "unknown_agent": "This agent key is not registered with the service.",
    "unknown_purchase": "There is no purchase by that id in this session.",
    "x402_no_accord_option": f"Not paid: that seller doesn't accept {PRODUCT_NAME} payments.",
    "no_holds": "Nothing to complete: this purchase has no holds (place_holds first, or it was refused).",
    "network_error": "Couldn't reach the payment service. This is not a spending rule.",
    "invalid_key": "This agent key isn't valid. This is not a spending rule.",
    "missing_key": "No agent key is set up here. This is not a spending rule.",
    "awaiting_owner": "This agent key is waiting for its owner to add it to their account.",
    "coin_not_allowed": "Refused: this agent key can't pay in that coin. Nothing was paid.",
    "invalid_amount": "Not started: that amount is not valid. Nothing was paid.",
    "invalid_expiry": "Not started: that expiry is not valid. Nothing was paid.",
    "invalid_purchase_ref": "Not started: that purchase_ref is not valid. Nothing was held or paid.",
    "tx_mismatch": (
        "Refused before confirming: the payment service's transaction didn't match what you asked for. Nothing was confirmed "
        "or paid; money already held stays held until the purchase is cancelled or expires."
    ),
    "intent_mismatch": "The step ran, but the payment service named a different purchase from the one on chain. Check the purchase before going on.",
    "bad_condition": "Not started: that condition or member list is not valid. Nothing was held or paid.",
    "condition_unmet": (
        "Not settled: the condition is not decided yet. Nothing was paid; wait, check delivered work, or call everything off "
        "with settle_linked_purchase and cancel: true."
    ),
    "unknown_link": "There is no linked purchase by that id.",
    "already_linked": "Not started: those purchases already belong to another linked purchase. Nothing new was held or paid.",
    "busy_prepare_again": "The payment service was busy and nothing was changed or paid. Try again in a moment.",
    "seller_cap_exceeded": "Refused by the owner's limit for that seller (how much it may be paid in a day, week or 30 days). Nothing was paid.",
    "seller_too_often": "Refused by the owner's limit for that seller (how often it may be paid). Nothing was paid; don't retry it.",
    "not_as_approved": "Refused: the owner approved a different item for this purchase. Nothing was paid.",
    "work_under_review": "Not settled: delivered work in a member being called off is still under review. Nothing was changed.",
}
_NOT_POLICY = {
    "unknown_purchase", "no_holds", "results_pending", "network_error", "invalid_key", "missing_key", "awaiting_owner",
    "invalid_amount", "invalid_expiry", "invalid_purchase_ref", "unknown_link", "already_linked", "work_under_review",
}
_INTENT_ID_IN_TEXT = re.compile(r"\bintent 0x[0-9a-f]{16,}\b", re.IGNORECASE)


def refused(e: BaseException) -> str:
    """A refusal or failure as the model reads it: what happened, the rule, and (for a spending rule) that the agent
    must not work around it. Never a crash; never a key or token."""
    code: Optional[str] = getattr(e, "code", None)
    detail = getattr(e, "detail", None) or re.sub(r"^\w+: ", "", str(e))
    if code in _RULES:
        lead = _RULES[code]
    else:
        lead = f"Refused ({code})." if code else "Something went wrong; this is not a spending rule."
    if code == "awaiting_approval":
        rule = re.split(r" (?:Place holds again|The key's owner approves it)", detail)[0]
        rule = _INTENT_ID_IN_TEXT.sub("this purchase", rule) + " Ask the user to approve it; splitting the purchase won't avoid this."
    elif code == "results_pending":
        rule = (
            detail.split(" delivered work")[0]
            + " delivered work: read it with get_delivered_work, then accept_work or reject_work for each, then complete_purchase."
        )
    elif code == "network_error":
        rule = "Nothing new was paid. Try again in a minute; if it keeps failing, tell the user."
    elif code == "old_version":
        rule = "Ask the user to make a new test key (npx @getaccord/cli init --force)."
    elif code == "missing_key":
        rule = "Ask the user to run npx @getaccord/cli init in this folder (it writes the key to .env), or to set ACCORD_AGENT_KEY."
    else:
        rule = _INTENT_ID_IN_TEXT.sub("this purchase", detail)
    policy = code in _RULES and code not in _NOT_POLICY
    text = f"{lead}\nRule: {rule}"
    if policy:
        text += f"\nThese limits are enforced by {PRODUCT_NAME}, not by you; don't try to work around them. Tell the user what was refused and why."
    return clean(text)
