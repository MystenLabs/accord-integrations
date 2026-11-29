"""Against Accord's test service (test money), with the key `npx @getaccord/cli init` wrote to ./.env.

    cd <a folder where you ran npx @getaccord/cli init>
    pytest <path>/tests/integration_tests

Skipped when no test key is set up. Each purchase holds test money only.
"""

from __future__ import annotations

import os
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any, Dict, Type

import pytest
from getaccord.settings import service_url, setting
from langchain_core.messages import ToolCall
from langchain_core.tools import BaseTool
from langchain_tests.integration_tests import ToolsIntegrationTests

from langchain_accord import AccordSession, AccordToolkit, FindSellers, GetSpendingLimits

HAS_KEY = bool(setting("ACCORD_AGENT_KEY")) and "api.test.useaccord.ai" in service_url()
pytestmark = [pytest.mark.skipif(not HAS_KEY, reason="needs a test key: run npx @getaccord/cli init here"), pytest.mark.enable_socket]
EXAMPLES = Path(__file__).resolve().parents[2] / "examples"


class TestGetSpendingLimitsOnTestMode(ToolsIntegrationTests):
    @property
    def tool_constructor(self) -> Type[BaseTool]:
        return GetSpendingLimits

    @property
    def tool_invoke_params_example(self) -> Dict[str, Any]:
        return {}


class TestFindSellersOnTestMode(ToolsIntegrationTests):
    @property
    def tool_constructor(self) -> Type[BaseTool]:
        return FindSellers

    @property
    def tool_invoke_params_example(self) -> Dict[str, Any]:
        return {"search": "research"}


def call(tools, name, **args):
    msg = tools[name].invoke(ToolCall(name=name, args=args, id="1", type="tool_call"))
    assert "suiprivkey" not in str(msg.content)
    return msg


def test_a_purchase_through_the_tools_pays_only_accepted_work_once():
    tools = {t.name: t for t in AccordToolkit(session=AccordSession()).get_tools()}
    ref = f"lc-it-{uuid.uuid4().hex[:8]}"
    assert call(tools, "start_purchase", budget_usd=230, purchase_ref=ref, reason="Integration test").content.startswith("Started purchase_1")
    held = call(tools, "place_holds", purchase_id="purchase_1", holds=[{"seller": "scout", "amount_usd": 200, "type": "deliver", "note": "Research brief"}])
    assert held.content.startswith("Held $200.00 with scout (#0)."), held.content
    work = call(tools, "get_delivered_work", purchase_id="purchase_1").content
    assert '<seller-content seller="scout">' in work
    assert call(tools, "accept_work", purchase_id="purchase_1", hold_number=0).content == "Accepted #0."
    done = call(tools, "complete_purchase", purchase_id="purchase_1").content
    assert done.startswith("Completed: paid $200.00 in one step."), done
    # The same purchase_ref again: the same purchase, nothing new paid.
    again = call(tools, "start_purchase", budget_usd=230, purchase_ref=ref).content
    assert "was used before" in again and "committed, $200.00 paid" in again


def test_a_linked_purchase_through_the_tools():
    tools = {t.name: t for t in AccordToolkit(session=AccordSession()).get_tools()}
    ref = f"lc-it-{uuid.uuid4().hex[:8]}"
    members = [
        {"name": "scout", "holds": [{"seller": "scout", "amount_usd": 200, "type": "deliver", "note": "Research brief"}]},
        {"name": "marketpulse", "holds": [{"seller": "marketpulse", "amount_usd": 30, "note": "EUR/USD prices"}]},
        {"name": "quantfeed", "holds": [{"seller": "quantfeed", "amount_usd": 30, "note": "EUR/USD prices"}]},
    ]
    out = call(tools, "start_linked_purchase", condition="scout and (marketpulse or quantfeed)", members=members, purchase_ref=ref).content
    link_id = out.split()[2].rstrip(":")
    again = call(tools, "start_linked_purchase", condition="scout and (marketpulse or quantfeed)", members=members, purchase_ref=ref).content
    assert again.split()[2].rstrip(":") == link_id  # the same link, nothing held twice
    status = call(tools, "linked_purchase_status", link_id=link_id, wait_seconds=90).content
    scout_purchase = next(line.split("(purchase ")[1].split(")")[0] for line in status.splitlines() if line.strip().startswith("scout"))
    call(tools, "get_delivered_work", purchase_id=scout_purchase)
    assert call(tools, "accept_work", purchase_id=scout_purchase, hold_number=0).content == "Accepted #0."
    call(tools, "linked_purchase_status", link_id=link_id, wait_seconds=60)
    settled = call(tools, "settle_linked_purchase", link_id=link_id).content
    assert settled == "Settled in one step: paid scout and marketpulse; called off quantfeed.", settled


@pytest.mark.parametrize("args", [[], ["--fail", "marketpulse"], ["--sign-off"]])
def test_flow_b_research_brief(args):
    env = {**os.environ}
    if args == ["--sign-off"]:
        # --sign-off makes its own test key, which only the folder's init key may do (./.env): not this run's key.
        env.pop("ACCORD_AGENT_KEY", None)
    r = subprocess.run([sys.executable, str(EXAMPLES / "research_brief.py"), *args], capture_output=True, text=True, timeout=300, env=env)
    assert r.returncode == 0, r.stdout + r.stderr
    assert ("paid scout and quantfeed" if args[:1] == ["--fail"] else "paid scout and marketpulse") in r.stdout


def test_flow_c_crash_and_resume_pays_once(tmp_path):
    env = {**os.environ, "ACCORD_URL": service_url()}
    r = subprocess.run([sys.executable, str(EXAMPLES / "crash_resume.py"), "--demo"], capture_output=True, text=True, timeout=300, env=env, cwd=tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    assert r.stdout.count("1 payment: scout $200.00") == 2 and "already paid: nothing sent" in r.stdout
