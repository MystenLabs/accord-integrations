"""Test-mode runs: each run gets its own fresh test key (made by the folder's init key), so repeated runs don't use
up one key's weekly test budget or its sign-off allowance. The key lives in this process's environment only."""

from __future__ import annotations

import os

import pytest
from getaccord import Accord
from getaccord.settings import service_url, setting


@pytest.fixture(scope="session", autouse=True)
def fresh_test_key():
    if not setting("ACCORD_AGENT_KEY") or "api.test.useaccord.ai" not in service_url():
        yield
        return
    k = Accord().test.new_agent_key(name="langchain-accord-it")
    before = os.environ.get("ACCORD_AGENT_KEY")
    os.environ["ACCORD_AGENT_KEY"] = k["key"]
    try:
        yield
    finally:
        if before is None:
            os.environ.pop("ACCORD_AGENT_KEY", None)
        else:
            os.environ["ACCORD_AGENT_KEY"] = before
