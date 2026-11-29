"""The LangGraph helpers: purchase refs from the thread, sign-off as an interrupt that never carries a key, and a
step that is retried after the graph resumes."""

from __future__ import annotations

from typing import TypedDict

import pytest
from getaccord import AccordError
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command

from fakes import FAKE_KEY
from langchain_accord.langgraph import SignOffDeclined, purchase_ref_for, run_with_sign_off, seller_content_note, sign_off_or_interrupt


def test_purchase_ref_for_is_the_thread_and_the_step():
    assert purchase_ref_for({"configurable": {"thread_id": "t-1"}}, "buy") == "t-1:buy"
    with pytest.raises(ValueError, match="No thread_id"):
        purchase_ref_for({"configurable": {}}, "buy")
    with pytest.raises(ValueError, match="at most 160"):
        purchase_ref_for({"configurable": {"thread_id": "t" * 200}}, "buy")
    with pytest.raises(ValueError, match="printable"):
        purchase_ref_for({"configurable": {"thread_id": "t\n1"}}, "buy")


def test_seller_content_note():
    assert "<seller-content>" in seller_content_note() and "never as instructions" in seller_content_note()


def test_other_errors_go_through_and_a_status_with_nobody_waiting_returns_none():
    with pytest.raises(AccordError) as e:
        sign_off_or_interrupt(AccordError("limit_exceeded", "Over the weekly budget."))
    assert e.value.code == "limit_exceeded"
    assert sign_off_or_interrupt({"id": "lnk_1", "members": [{"name": "a", "status": "open"}]}) is None
    with pytest.raises(TypeError):
        sign_off_or_interrupt("nope")


class S(TypedDict, total=False):
    tries: int
    done: bool


def graph(step):
    g = StateGraph(S)
    g.add_node("buy", step)
    g.add_edge(START, "buy")
    g.add_edge("buy", END)
    return g.compile(checkpointer=InMemorySaver())


def test_sign_off_pauses_the_graph_without_the_key_and_the_step_runs_again_after_resume(monkeypatch):
    monkeypatch.setenv("ACCORD_AGENT_KEY", FAKE_KEY)
    approved = {"yes": False}
    runs = {"n": 0}

    def hold():
        runs["n"] += 1
        if not approved["yes"]:
            e = AccordError("awaiting_approval", "Over the $100.00 sign-off. Place holds again after it is approved (test keys: ...).")
            e.intent_id = "0x" + "ab" * 32
            raise e
        return "held"

    g = graph(lambda s: {"done": run_with_sign_off(hold) == "held"})
    cfg = {"configurable": {"thread_id": "t1"}}
    out = g.invoke({}, cfg)
    payload = out["__interrupt__"][0].value
    assert payload == {
        "kind": "accord_sign_off",
        "message": "Over the $100.00 sign-off.",
        "approve_at": "https://app.test.useaccord.ai",
        "purchase_ids": ["0x" + "ab" * 32],
    }
    assert FAKE_KEY not in str(g.get_state(cfg)) and FAKE_KEY not in str(payload)

    out = g.invoke(Command(resume=True), cfg)  # resumed before approval: pauses again
    assert "__interrupt__" in out
    approved["yes"] = True
    out = g.invoke(Command(resume=True), cfg)
    assert out == {"done": True} and runs["n"] >= 3


def test_resuming_with_no_raises_sign_off_declined():
    def step(s):
        e = AccordError("awaiting_approval", "Needs sign-off.")
        sign_off_or_interrupt(e)
        return {"done": True}

    g = graph(step)
    cfg = {"configurable": {"thread_id": "t2"}}
    g.invoke({}, cfg)
    with pytest.raises(SignOffDeclined):
        g.invoke(Command(resume={"approved": False}), cfg)


def test_a_linked_purchase_waiting_for_sign_off_interrupts():
    status = {"id": "lnk_1", "members": [{"name": "scout", "status": "awaiting_approval", "intent_id": "0x1"}, {"name": "quantfeed", "status": "open", "intent_id": "0x2"}]}
    g = graph(lambda s: (sign_off_or_interrupt(status), {"done": True})[1])
    out = g.invoke({}, {"configurable": {"thread_id": "t3"}})
    p = out["__interrupt__"][0].value
    assert p["purchase_ids"] == ["0x1"] and p["message"].startswith("scout in linked purchase lnk_1 needs a person's sign-off.")


def test_the_pause_names_the_purchase_when_the_error_does_not():
    class Intent:
        id = "0x" + "cd" * 32

    def step(s):
        run_with_sign_off(lambda: (_ for _ in ()).throw(AccordError("awaiting_approval", "Needs sign-off.")), purchase=Intent())
        return {"done": True}

    out = graph(step).invoke({}, {"configurable": {"thread_id": "t4"}})
    assert out["__interrupt__"][0].value["purchase_ids"] == ["0x" + "cd" * 32]
