"""Flow C: kill a LangGraph run mid-purchase, resume it, and the seller is paid once.

LangGraph reruns a node that didn't finish when the graph resumes. This graph's purchase_ref comes from the thread ID
(purchase_ref_for), so the rerun finds the purchase the first run opened: its hold is matched, not placed again, and
a purchase already paid is never paid again. The checkpointer is SQLite, with durability="sync".

    npx @getaccord/cli init                    # a test key in ./.env (test money)
    pip install langchain-accord langgraph langgraph-checkpoint-sqlite
    python crash_resume.py --demo              # crashes after the hold, resumes, crashes after paying, resumes: paid once

Or by hand:
    python crash_resume.py --crash after-hold  # the process dies right after the hold (exit code 3)
    python crash_resume.py                     # resumes the same thread: the hold is matched, then paid once
    python crash_resume.py --crash after-pay   # (new thread) dies right after paying, before the checkpoint
    python crash_resume.py                     # resumes: already paid, nothing is paid again

The agent key never enters graph state or checkpoints: the Accord SDK reads it from ./.env.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import uuid
from typing import Optional, TypedDict

from getaccord import Accord
from getaccord.money import usd
from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph

from langchain_accord import USER_AGENT
from langchain_accord.langgraph import purchase_ref_for, run_with_sign_off

accord = Accord(user_agent=USER_AGENT)
DB = "accord-flow-c.sqlite"
LAST_THREAD = ".accord-flow-c-thread"
CRASH = os.environ.get("ACCORD_DEMO_CRASH")  # "after-hold" or "after-pay": set by --crash for this process only


class Order(TypedDict, total=False):
    task: str
    intent_id: str
    accepted: bool
    status: str


def crash_here(point: str) -> None:
    if CRASH == point:
        print(f"[crash]     the process dies here ({point}), before LangGraph records this step.", flush=True)
        os._exit(3)


def buy(state: Order, config) -> Order:
    ref = purchase_ref_for(config, "buy")  # "<thread_id>:buy": the same on every rerun of this node
    intent = accord.intent(budget=230_00, purchase_ref=ref, reason="Cheapest seller that delivers today")
    # Matched, not placed twice, when this node reruns; pauses for a person's sign-off if the key needs it.
    run_with_sign_off(lambda: intent.hold("scout", 200_00, type="deliver", ref="Research brief"))
    print(f"[buy]       purchase {intent.id[:10]}… purchase_ref {ref!r}: {'found the one already opened, hold matched' if intent.reused else 'opened, $200.00 held'}.")
    crash_here("after-hold")
    return {"intent_id": intent.id}


def check(state: Order, config) -> Order:
    intent = accord.resume(state["intent_id"])
    for h in intent.results(wait="90s"):  # only undecided work: a rerun doesn't decide twice
        work = json.loads(h.get("result") or "{}")
        ok = (work.get("sources") or 0) > 0 and bool(work.get("findings"))
        (intent.accept if ok else intent.reject)(h["index"])
        print(f"[check]     {h['seller']} delivered {len(work.get('findings') or [])} findings → {'accept' if ok else 'reject'}")
    return {"accepted": True}


def pay(state: Order, config) -> Order:
    intent = accord.resume(state["intent_id"])
    r = intent.commit()  # a purchase already paid answers with its result; nothing is sent again
    print(f"[pay]       {r.status}: paid {usd(r.paid_micros)}{f' (digest {r.digest[:10]}…)' if r.digest else ' (already paid: nothing sent)'}.")
    crash_here("after-pay")
    return {"status": r.status}


def build(checkpointer):
    g = StateGraph(Order)
    g.add_node("buy", buy)
    g.add_node("check", check)
    g.add_node("pay", pay)
    g.add_edge(START, "buy")
    g.add_edge("buy", "check")
    g.add_edge("check", "pay")
    g.add_edge("pay", END)
    return g.compile(checkpointer=checkpointer)


def run(thread: str, fresh: bool) -> int:
    config = {"configurable": {"thread_id": thread}}
    with SqliteSaver.from_conn_string(DB) as saver:
        graph = build(saver)
        resuming = not fresh and graph.get_state(config).next
        print(f"[graph]     thread {thread}: {'resuming at ' + ', '.join(graph.get_state(config).next) if resuming else 'starting'}.")
        out = graph.invoke(None if resuming else {"task": "research brief"}, config, durability="sync")
    s = accord.get(out["intent_id"])  # the public record of the purchase
    paid = [h for h in s["holds"] if h.get("state") == "paid"]
    print(f"[result]    {s['status']}; {len(paid)} payment: {', '.join(h['seller'] + ' ' + usd(int(h.get('amountMicros') or 0)) for h in paid) or 'none'}. Proof: {s.get('proofUrl')}")
    return 0 if s["status"] == "committed" and len(paid) == 1 else 1


def main(argv: Optional[list] = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--crash", choices=["after-hold", "after-pay"], help="start a new thread and die at this point")
    p.add_argument("--thread", help="thread_id (default: resume the last one, or start a new one with --crash or --new)")
    p.add_argument("--new", action="store_true", help="start a new thread")
    p.add_argument("--demo", action="store_true", help="crash and resume at both points, as separate processes")
    args = p.parse_args(argv)

    if args.demo:
        me = [sys.executable, os.path.abspath(__file__)]
        steps = [["--crash", "after-hold"], [], ["--crash", "after-pay"], []]
        codes = []
        for step in steps:
            print(f"\n$ python crash_resume.py {' '.join(step)}".rstrip(), flush=True)
            codes.append(subprocess.run(me + step).returncode)
        ok = codes == [3, 0, 3, 0]
        print(f"\n{'Paid once each time, across two crashes.' if ok else f'Unexpected exit codes {codes}.'}")
        return 0 if ok else 1

    fresh = bool(args.crash or args.new)
    thread = args.thread
    if thread is None:
        if not fresh and os.path.exists(LAST_THREAD):
            thread = open(LAST_THREAD).read().strip()
        else:
            thread, fresh = f"order-{uuid.uuid4().hex[:8]}", True
    with open(LAST_THREAD, "w") as f:
        f.write(thread)
    if args.crash:
        os.environ["ACCORD_DEMO_CRASH"] = args.crash
        global CRASH
        CRASH = args.crash
    return run(thread, fresh)


if __name__ == "__main__":
    sys.exit(main())
