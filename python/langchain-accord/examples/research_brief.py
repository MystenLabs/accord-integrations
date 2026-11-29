"""Flow B: a LangGraph research brief that pays only for work that passes the evaluator.

The brief needs scout's research AND price data from marketpulse OR quantfeed (marketpulse if both are ready), never
both. One linked purchase holds money with all three; an evaluator (its own model call, no tools) checks scout's
work; the graph pauses if Accord says a person must sign off; then one step pays the chosen sellers and calls off
the rest. If the brief can't be completed, everything is called off and the held money goes back.

    npx @getaccord/cli init                          # a test key in ./.env (test money)
    pip install langchain-accord langgraph
    python research_brief.py                         # scout and marketpulse are paid
    python research_brief.py --fail marketpulse      # marketpulse declines: quantfeed is paid instead
    python research_brief.py --sign-off              # a key that needs sign-off: the graph pauses until a person approves
    python research_brief.py --approve               # if it pauses for sign-off, approve as the key's owner (~/.accord)

The evaluator is plain code unless ACCORD_EVAL_MODEL names a chat model (e.g. "anthropic:claude-sonnet-5-5", with
`pip install langchain langchain-anthropic`): then it is a separate model call with no tools and structured output.
Either way, accepting or rejecting is decided here in code, from its verdict.

The agent key never enters graph state, interrupt payloads or traces: the Accord SDK reads it from ./.env.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import uuid
from typing import Any, Dict, List, Optional, TypedDict

from getaccord import Accord, AccordError, member_label, seller_content
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command

from langchain_accord import USER_AGENT
from langchain_accord.langgraph import purchase_ref_for, seller_content_note, sign_off_or_interrupt

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _owner import approve, owner_token  # noqa: E402  (the person's side: approving, outside the graph)

accord = Accord(user_agent=USER_AGENT)

CONDITION = "scout and (marketpulse or quantfeed)"
MEMBERS = {
    "scout": {"holds": [{"seller": "scout", "amount": 200_00, "type": "deliver", "ref": "Research brief: agent payments"}]},
    "marketpulse": {"holds": [{"seller": "marketpulse", "amount": 30_00, "ref": "EUR/USD prices, last 24h"}]},
    "quantfeed": {"holds": [{"seller": "quantfeed", "amount": 30_00, "ref": "EUR/USD prices, last 24h"}]},
}


class Brief(TypedDict, total=False):
    topic: str
    link_id: str
    verdicts: List[Dict[str, Any]]
    result: Dict[str, Any]


def the_link(config):
    """The linked purchase for this thread. Its purchase_ref is the thread's, so calling this again (any node, any
    rerun) finds the members and the link already made: holds are matched, never placed twice. A member that was
    waiting for sign-off gets its holds placed once it is approved."""
    return accord.link(CONDITION, MEMBERS, expires_in="15m", purchase_ref=purchase_ref_for(config, "brief"))


def hold(state: Brief, config) -> Brief:
    lp = the_link(config)  # every hold placed; nothing is paid
    print(f"[hold]      linked purchase {lp.id}: {lp.condition}. Money held, not paid.")
    return {"link_id": lp.id}


def sign_off(state: Brief, config) -> Brief:
    # Code before interrupt() runs again when the graph resumes: the_link() is safe to repeat.
    status = the_link(config).status()
    while any(m["status"] == "awaiting_approval" for m in status["members"]):
        print("[sign_off]  Accord says a person must sign off; pausing the graph.")
        sign_off_or_interrupt(status)  # pauses; returns once resumed
        status = the_link(config).status()
    return {}


class Verdict(TypedDict):
    passes: bool
    why: str


def judge(seller: str, work: str) -> Verdict:
    """The evaluator. Seller text is marked as data (seller_content) and the model is told so (seller_content_note)."""
    model_name = os.environ.get("ACCORD_EVAL_MODEL")
    if model_name:
        from langchain.chat_models import init_chat_model  # a separate model call: no tools bound

        model = init_chat_model(model_name).with_structured_output(Verdict)
        return model.invoke(
            [
                ("system", "You check delivered research before it is paid for. Pass it only if it has sources and concrete findings. " + seller_content_note()),
                ("user", seller_content(seller, work)),
            ]
        )
    try:
        brief = json.loads(work)
    except ValueError:
        return {"passes": False, "why": "not the JSON brief that was asked for"}
    n = len(brief.get("findings") or [])
    ok = (brief.get("sources") or 0) > 0 and n > 0
    return {"passes": ok, "why": f"{n} findings from {brief.get('sources') or 0} sources"}


def evaluate(state: Brief, config) -> Brief:
    lp = the_link(config)
    status = lp.wait(timeout="90s")
    verdicts = list(state.get("verdicts") or [])
    for m in status["members"]:
        for h in m["to_decide"]:  # only undecided work: a rerun doesn't decide twice
            v = judge(m["name"], h.get("result") or "")
            (lp.accept if v["passes"] else lp.reject)(m["name"], h["index"])
            print(f"[evaluate]  {m['name']}: {v['why']} → {'accept' if v['passes'] else 'reject'}")
            verdicts.append({"member": m["name"], "passes": v["passes"], "why": v["why"]})
    status = lp.wait(timeout="60s")
    for m in status["members"]:
        print(f"            {m['name']:<11} {member_label(m)}")
    return {"verdicts": verdicts}


def settle(state: Brief, config) -> Brief:
    lp = the_link(config)
    r = lp.settle()  # one step: pays the chosen members, calls off the rest (or calls everything off)
    proofs = {m["name"]: m["proof_url"] for m in lp.status()["members"]}
    if r["status"] == "paid":
        print(f"[settle]    paid {' and '.join(r['paid'])} in one step; called off {', '.join(r['cancelled']) or 'nothing'}.")
    else:
        print(f"[settle]    called off, nobody paid: {r.get('reason')}")
    for name in r["paid"]:
        print(f"            proof: {proofs.get(name)}")
    return {"result": {"status": r["status"], "paid": r["paid"], "cancelled": r["cancelled"], "proofs": proofs}}


def build(checkpointer=None):
    g = StateGraph(Brief)
    for name, fn in (("hold", hold), ("sign_off", sign_off), ("evaluate", evaluate), ("settle", settle)):
        g.add_node(name, fn)
    g.add_edge(START, "hold")
    g.add_edge("hold", "sign_off")
    g.add_edge("sign_off", "evaluate")
    g.add_edge("evaluate", "settle")
    g.add_edge("settle", END)
    return g.compile(checkpointer=checkpointer or InMemorySaver())


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--fail", help="make this demo seller decline (test mode)")
    p.add_argument("--sign-off", action="store_true", help="use a fresh test key that needs a person's sign-off above $100")
    p.add_argument("--approve", action="store_true", help="when the graph pauses for sign-off, approve as the key's owner (test mode)")
    p.add_argument("--thread", default=None, help="thread_id (default: a new one)")
    args = p.parse_args(argv)

    token = None
    if args.sign_off:
        # The person's side, outside the graph: a fresh test key whose purchases over $100 need sign-off. Its owner
        # token stays in this runner (the person), never in graph state or anything the agent sees.
        k = accord.test.new_agent_key(name="brief-sign-off", approval_above=100_00)
        os.environ["ACCORD_AGENT_KEY"] = k["key"]  # the agent's key, read by the SDK like ./.env
        token = k["owner_token"]
        print(f"Using a fresh test key {k['id'][:10]}… that needs sign-off above $100.")
    if args.fail:
        accord.test.fail_seller(args.fail, True)

    graph = build()
    config = {"configurable": {"thread_id": args.thread or f"brief-{uuid.uuid4().hex[:8]}"}}
    try:
        out = graph.invoke({"topic": "agent payments"}, config, durability="sync")
        if token is None and args.approve:
            token = owner_token()
        while "__interrupt__" in out:
            if not approve(accord, out["__interrupt__"][0].value, token):  # the person, outside the graph
                return 2
            out = graph.invoke(Command(resume=True), config, durability="sync")
        return 0 if out.get("result", {}).get("status") == "paid" else 1
    except AccordError as e:
        print(f"Refused ({e.code}): {e.detail}")
        return 1
    finally:
        if args.fail:
            accord.test.fail_seller(args.fail, False)


if __name__ == "__main__":
    sys.exit(main())
