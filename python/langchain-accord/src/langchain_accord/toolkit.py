"""AccordToolkit: Accord's tools for a LangChain agent, sharing one session."""

from __future__ import annotations

from typing import List, Optional

from langchain_core.tools import BaseTool, BaseToolkit
from pydantic import ConfigDict, Field

from ._session import AccordSession
from .tools import CORE_TOOLS, X402_TOOLS


class AccordToolkit(BaseToolkit):
    """Accord's tools, with the same names, arguments and words as Accord's MCP server.

        from langchain_accord import AccordToolkit

        tools = AccordToolkit().get_tools()          # reads ACCORD_AGENT_KEY from the environment or ./.env

    The agent key is never an argument or a result of any tool; Accord enforces its limits when money moves.

    ``x402``: also the tools for web resources that charge per request (quote_x402_url, fetch_x402_resource).
    Off by default. ``include``: only these tools, by name. ``session``: share one with other toolkits or code (it
    holds the Accord client and the purchases started in it, never the key)."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    session: AccordSession = Field(default_factory=AccordSession)
    x402: bool = False
    include: Optional[List[str]] = None

    def get_tools(self) -> List[BaseTool]:
        classes = list(CORE_TOOLS) + (list(X402_TOOLS) if self.x402 else [])
        tools: List[BaseTool] = [c(session=self.session) for c in classes]
        if self.include is not None:
            known = {t.name for t in tools}
            unknown = [n for n in self.include if n not in known]
            if unknown:
                raise ValueError(f"Not Accord tools{'' if self.x402 else ' (x402 tools need x402=True)'}: {', '.join(unknown)}.")
            tools = [t for t in tools if t.name in self.include]
        return tools

    def money_moving_tools(self) -> List[str]:
        """The names of the tools that can pay, call off or decide on work: for a human-in-the-loop interrupt list, e.g.
        ``HumanInTheLoopMiddleware(interrupt_on={n: True for n in toolkit.money_moving_tools()})``."""
        return [t.name for t in self.get_tools() if getattr(type(t), "moves_money", False)]
