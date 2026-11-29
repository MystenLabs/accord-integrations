"""LangChain's standard tool tests, for every Accord tool (unit tests, and invoke tests against a stand-in Accord)."""

from __future__ import annotations

from typing import Any, Dict, Type

from langchain_core.tools import BaseTool
from langchain_tests.integration_tests import ToolsIntegrationTests
from langchain_tests.unit_tests import ToolsUnitTests

from fakes import FakeAccord
from langchain_accord import (
    AcceptWork,
    AccordSession,
    CancelPurchase,
    CompletePurchase,
    FetchX402Resource,
    FindSellers,
    GetDeliveredWork,
    GetSpendingLimits,
    LinkedPurchaseStatus,
    PlaceHolds,
    QuoteX402Url,
    RejectWork,
    SettleLinkedPurchase,
    StartLinkedPurchase,
    StartPurchase,
)


def session() -> AccordSession:
    """A session with one purchase holding delivered work (purchase_1) and one linked purchase (lnk_fake00001)."""
    accord = FakeAccord()
    s = AccordSession(accord=accord)  # type: ignore[arg-type]
    i = accord.intent(budget_micros=300_000_000, purchase_ref="order-1")
    i.holds([{"seller": "scout", "amount_micros": 200_000_000, "type": "deliver", "ref": "brief"}])
    s.add_purchase(i)
    lp = accord.link("a and b", {"a": {"holds": [{"seller": "scout", "amount_micros": 1_000_000}]}, "b": {"holds": [{"seller": "quantfeed", "amount_micros": 1_000_000}]}})
    s.links[lp.id] = lp
    return s


LINK_MEMBERS = [
    {"name": "scout", "holds": [{"seller": "scout", "amount_usd": 200, "type": "deliver", "note": "Research brief"}]},
    {"name": "marketpulse", "holds": [{"seller": "marketpulse", "amount_usd": 30}]},
    {"name": "quantfeed", "holds": [{"seller": "quantfeed", "amount_usd": 30}]},
]

EXAMPLES: Dict[Type[BaseTool], Dict[str, Any]] = {
    GetSpendingLimits: {},
    FindSellers: {"search": "scout"},
    StartPurchase: {"budget_usd": 230, "mode": "all", "purchase_ref": "thread-1:buy", "reason": "Cheapest seller that delivers today"},
    PlaceHolds: {"purchase_id": "purchase_1", "holds": [{"seller": "scout", "amount_usd": 20.5, "type": "reserve", "note": "Extra"}]},
    GetDeliveredWork: {"purchase_id": "purchase_1"},
    AcceptWork: {"purchase_id": "purchase_1", "hold_number": 0},
    RejectWork: {"purchase_id": "purchase_1", "hold_number": 0},
    CompletePurchase: {"purchase_id": "purchase_1"},
    CancelPurchase: {"purchase_id": "purchase_1"},
    StartLinkedPurchase: {"condition": "scout and (marketpulse or quantfeed)", "members": LINK_MEMBERS, "purchase_ref": "thread-1:brief"},
    LinkedPurchaseStatus: {"link_id": "lnk_fake00001", "wait_seconds": 0},
    SettleLinkedPurchase: {"link_id": "lnk_fake00001"},
    QuoteX402Url: {"url": "https://example.com/paid"},
    FetchX402Resource: {"purchase_id": "purchase_1", "url": "https://example.com/paid"},
}


def _standard(tool: Type[BaseTool], example: Dict[str, Any], base: type) -> type:
    class T(base):  # type: ignore[misc, valid-type]
        @property
        def tool_constructor(self) -> Type[BaseTool]:
            return tool

        @property
        def tool_constructor_params(self) -> Dict[str, Any]:
            return {"session": session()}

        @property
        def tool_invoke_params_example(self) -> Dict[str, Any]:
            return example

    return T


for _tool, _example in EXAMPLES.items():
    globals()[f"Test{_tool.__name__}Unit"] = _standard(_tool, _example, ToolsUnitTests)
    # Invoked against the stand-in Accord (and, for x402, a URL that can't be reached: a tool answer, never a crash).
    globals()[f"Test{_tool.__name__}Invoke"] = _standard(_tool, _example, ToolsIntegrationTests)
