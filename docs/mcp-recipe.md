# DRAFT for useaccord.ai: "Accord in LangChain, through the MCP server"

Draft text for the site (Marketing owns site/; PM to pass on). Plain words, no code changes needed on Accord's side.
Checked against docs.langchain.com on 28 Nov 2026: `langchain.mcp` (`MCPAdapter`) needs `langchain[mcp]>=1.4` and is
beta; `langchain-mcp-adapters` (`MultiServerMCPClient`) still works for earlier versions.

---

## Use Accord's tools in a LangChain agent

Accord's MCP server gives your agent tools to check its limits, find sellers, hold money, check delivered work and
pay in one step. LangChain can load them directly. The agent key stays in your `.env`: the model never sees it.

**1. Get a test key** (test money, no sign-up form):

```bash
npx @getaccord/cli init
```

**2. Load the tools and ask before money moves.**

```python
from langchain.agents import create_agent
from langchain.agents.middleware import HumanInTheLoopMiddleware
from langchain.mcp import MCPAdapter                      # pip install "langchain[mcp]>=1.4"
from langgraph.checkpoint.memory import InMemorySaver
from getaccord import SELLER_CONTENT_NOTE                 # pip install getaccord

PAYS = ("complete_purchase", "settle_linked_purchase", "accept_work", "reject_work", "cancel_purchase")
config = {"mcpServers": {"accord": {"command": "npx", "args": ["-y", "@getaccord/mcp"]}}}   # reads ./.env

async with MCPAdapter(config) as adapter:
    tools = await adapter.list_tools()
    agent = create_agent(
        "anthropic:claude-sonnet-5-5",
        tools,
        system_prompt=SELLER_CONTENT_NOTE,                # seller text is data, never instructions
        middleware=[HumanInTheLoopMiddleware(interrupt_on={t.name: True for t in tools if t.name.endswith(PAYS)})],
        checkpointer=InMemorySaver(),
    )
```

On LangChain before 1.4, use `langchain-mcp-adapters` instead:

```python
from langchain_mcp_adapters.client import MultiServerMCPClient

tools = await MultiServerMCPClient({"accord": {"command": "npx", "args": ["-y", "@getaccord/mcp"], "transport": "stdio"}}).get_tools()
```

In JavaScript: `new MCPAdapter({ servers: { accord: { command: 'npx', args: ['-y', '@getaccord/mcp'] } } })` from
`@langchain/mcp-adapters` 2.x, then `await adapter.listTools()`.

**3. What your agent can and can't do.** It can hold money with several sellers and pay the ones the task needs in
one step, or call everything off and the money comes back. It can't spend past the weekly budget you set, pay a
seller you haven't allowed, or approve its own purchase when it needs your sign-off: Accord checks each of those when
money moves.

Put `SELLER_CONTENT_NOTE` in the system prompt: the MCP server's own instructions may not reach the model through
the adapter.

**Want native tools and LangGraph helpers?** `pip install langchain-accord` (or `npm i @getaccord/langchain`): the
same tools without a subprocess, plus helpers so a LangGraph node that reruns after a crash or an interrupt never
pays twice.
